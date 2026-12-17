/** Herdr ownership and interactive presentation for dummy sessions. */
import { fileURLToPath } from "node:url";
import { DummyAdapter } from "./index.ts";
import type { AgentSession } from "../types.ts";
import type { CoordinatorOwner, HerdrParentBinding } from "../../coordinator/ownership.ts";
import { parentFingerprint, ViewerParentUnavailableError } from "../../herdr/parent-context.ts";
import type { ParentContextResolver } from "../../herdr/parent-context.ts";
import type { AgentTerminalTransport, TerminalHandle, TerminalSnapshot } from "../../herdr/types.ts";
import type { SessionViewer, ViewerLocation, ViewerPlan } from "../../herdr/viewer-types.ts";

const cli = fileURLToPath(new URL(import.meta.url.endsWith(".js") ? "./terminal-cli.js" : "./terminal-cli.ts", import.meta.url));
const coordinatorCli = fileURLToPath(new URL(import.meta.url.endsWith(".js") ? "../../cli/coordinator.js" : "../../cli/coordinator.ts", import.meta.url));
const bin = fileURLToPath(new URL(import.meta.url.endsWith(".js") ? "../../../../../bin/herdr-orchestrator.js" : "../../../bin/herdr-orchestrator.js", import.meta.url));

export class DummyParentContext implements ParentContextResolver {
  private readonly transport: AgentTerminalTransport;
  constructor(transport: AgentTerminalTransport) { this.transport = transport; }
  async bind(session: AgentSession, location: ViewerLocation): Promise<HerdrParentBinding> {
    try {
      if (session.adapterId !== "dummy" || !/^dummy_[a-f0-9]{24}$/.test(session.sessionId)
        || !/^t[a-z0-9]+$/.test(location.parentAddress ?? "")) throw new Error("Invalid parent.");
      const terminal = await this.transport.getTerminal(location.parentAddress!);
      if (!terminal || terminal.state !== "live" || !terminal.foreground || !Number.isFinite(terminal.createdAtMs)
        || terminal.status?.app !== "dummy") throw new Error("Parent not live.");
      const argv = terminal.foreground.argv;
      const main = argv[0] === process.execPath && [bin, coordinatorCli].includes(argv[1] ?? "") && argv.length === 3 && argv[2] === "dummy";
      const viewer = argv[0] === process.execPath && argv[1] === cli && argv[2] === `--session=${session.sessionId}`
        && argv[3] === `--directory=${session.directory}` && argv[4] === `--connection=${session.connectionId}` && argv.length === 5;
      if (!main && !viewer) throw new Error("Wrong parent process.");
      const records = Object.entries(terminal.records ?? {}).filter(([, value]) => value.app === "dummy");
      if (records.length !== 1 || records[0]![0] !== session.sessionId
        || !records[0]![1].title || records[0]![1].title !== terminal.status.title) throw new Error("Ambiguous parent session.");
      const spaceId = terminal.labels["herdr.space"];
      if (!spaceId || !/^[a-zA-Z0-9_-]{1,128}$/.test(spaceId)
        || (location.spaceId !== undefined && location.spaceId !== spaceId)) throw new Error("Wrong space.");
      return { parentAddress: terminal.address, spaceId, fingerprint: parentFingerprint(terminal) };
    } catch { throw new ViewerParentUnavailableError(); }
  }
}

export class DummyViewer implements SessionViewer {
  readonly adapterId = "dummy";
  readonly mode = "interactive" as const;
  private readonly adapter = new DummyAdapter();
  private readonly transport: AgentTerminalTransport;
  private readonly ownerVerifier: (owner: CoordinatorOwner) => Promise<void>;
  constructor(transport: AgentTerminalTransport, ownerVerifier: (owner: CoordinatorOwner) => Promise<void>) {
    this.transport = transport;
    this.ownerVerifier = ownerVerifier;
  }
  verifyOwner(owner: CoordinatorOwner): Promise<void> { return this.ownerVerifier(owner); }
  private async verifySession(session: AgentSession): Promise<void> {
    const attached = await this.adapter.attachSession(session.sessionId, session.directory);
    if (attached.adapterId !== session.adapterId || attached.sessionId !== session.sessionId
      || attached.directory !== session.directory || attached.connectionId !== session.connectionId) throw new Error("Dummy viewer session identity changed.");
  }
  private plan(session: AgentSession, taskId: string, id: string, owner: CoordinatorOwner): ViewerPlan {
    if (!/^[a-f0-9-]{36}$/.test(id) || !taskId || /[\x00-\x1f\x7f]/.test(taskId)
      || !owner.presentation || !/^t[a-z0-9]+$/.test(owner.presentation.parentAddress)
      || !/^[a-zA-Z0-9_-]{1,128}$/.test(owner.presentation.spaceId)) throw new Error("Invalid dummy viewer identity or location.");
    return {
      id, taskId, session: { ...session }, mode: "interactive",
      terminal: {
        name: `viewer-${id.replaceAll("-", "").slice(0, 24)}`, directory: session.directory,
        argv: [process.execPath, cli, `--session=${session.sessionId}`, `--directory=${session.directory}`, `--connection=${session.connectionId}`],
        parentAddress: owner.presentation.parentAddress, spaceId: owner.presentation.spaceId,
        labels: { "orchestrator.viewer": id, "orchestrator.task": taskId, "orchestrator.adapter": "dummy",
          "orchestrator.session": session.sessionId, "orchestrator.connection": session.connectionId!,
          "orchestrator.presentation": "interactive", "orchestrator.owner": owner.id,
          "orchestrator.parent-session": owner.session.sessionId },
      },
      parentFingerprint: owner.presentation.fingerprint, owner: structuredClone(owner),
    };
  }
  private validate(plan: ViewerPlan): void {
    if (!plan.owner || JSON.stringify(this.plan(plan.session, plan.taskId, plan.id, plan.owner)) !== JSON.stringify(plan)) {
      throw new Error("Invalid dummy viewer plan.");
    }
  }
  async prepare(session: AgentSession, task: { id: string; title: string; owner?: CoordinatorOwner }, id: string, location: ViewerLocation): Promise<ViewerPlan> {
    const owner = task.owner;
    if (!owner?.presentation) throw new ViewerParentUnavailableError();
    if ((location.parentAddress !== undefined && location.parentAddress !== owner.presentation.parentAddress)
      || (location.spaceId !== undefined && location.spaceId !== owner.presentation.spaceId)) throw new Error("Viewer location conflicts with ownership.");
    if (owner.session.adapterId === session.adapterId && owner.session.sessionId === session.sessionId
      && owner.session.connectionId === session.connectionId) throw new Error("Viewer owner must not be its own worker.");
    await this.verifyOwner(owner);
    await this.verifySession(session);
    return this.plan(session, task.id, id, owner);
  }
  async open(plan: ViewerPlan): Promise<TerminalHandle> {
    this.validate(plan);
    await this.verifyOwner(plan.owner!);
    await this.verifySession(plan.session);
    const existing = await this.find(plan);
    if (existing) return existing;
    await this.verifyOwner(plan.owner!);
    const handle = await this.transport.openTerminal(plan.terminal);
    for (let attempt = 0; attempt < 50; attempt++) {
      const terminal = await this.transport.getTerminal(handle.address);
      if (!terminal || terminal.state !== "live") throw new Error("Dummy viewer exited before readiness.");
      if (terminal.foreground && terminal.status?.app === "dummy" && terminal.records?.[plan.session.sessionId]?.app === "dummy") {
        return this.verifyTerminal(plan, terminal, handle);
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error("Dummy viewer readiness was not verified.");
  }
  async find(plan: ViewerPlan, handle?: TerminalHandle): Promise<TerminalHandle | undefined> {
    this.validate(plan);
    const terminals = handle ? [await this.transport.getTerminal(handle.address)].filter(value => value !== undefined) : await this.transport.listTerminals();
    const matches = terminals.filter(terminal => terminal.state === "live" && terminal.labels["orchestrator.viewer"] === plan.id);
    if (matches.length > 1) throw new Error("Multiple terminals claim this viewer.");
    const terminal = matches[0];
    if (!terminal) return undefined;
    return this.verifyTerminal(plan, terminal, handle);
  }
  private verifyTerminal(plan: ViewerPlan, terminal: TerminalSnapshot, handle?: TerminalHandle): TerminalHandle {
    if (JSON.stringify(terminal.argv) !== JSON.stringify(plan.terminal.argv)
      || JSON.stringify(terminal.foreground?.argv) !== JSON.stringify(plan.terminal.argv)
      || terminal.status?.app !== "dummy" || terminal.records?.[plan.session.sessionId]?.app !== "dummy"
      || terminal.parentAddress !== plan.terminal.parentAddress || terminal.labels["herdr.space"] !== plan.terminal.spaceId
      || Object.entries(plan.terminal.labels ?? {}).some(([key, value]) => terminal.labels[key] !== value)) {
      throw new Error("Dummy viewer terminal identity changed.");
    }
    return { address: terminal.address, ...(handle?.tabId ? { tabId: handle.tabId } : {}) };
  }
}
