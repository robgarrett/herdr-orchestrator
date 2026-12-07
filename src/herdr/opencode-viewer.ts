import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isAbsolute } from "node:path";
import { HcTerminalTransport } from "./hc-transport.ts";
import type { AgentSession } from "../adapters/types.ts";
import type { AgentTerminalTransport, TerminalHandle, TerminalSnapshot } from "./types.ts";
import { createOpenCodeSessionReader } from "./opencode-reader.ts";
import type { OpenCodeSessionReader } from "./opencode-reader.ts";
import type { SessionViewer, ViewerLocation, ViewerPlan } from "./viewer-types.ts";

const CLI_PATH = fileURLToPath(new URL(
  import.meta.url.endsWith(".js") ? "./opencode-viewer-cli.js" : "./opencode-viewer-cli.ts",
  import.meta.url,
));

function parentFingerprint(terminal: TerminalSnapshot): string {
  return createHash("sha256").update(JSON.stringify({
    address: terminal.address, argv: terminal.argv, foreground: terminal.foreground,
    space: terminal.labels["herdr.space"],
  })).digest("hex");
}

/** A read-only session projection, not the native CLI's create-if-missing --session mode. */
export class OpenCodeHerdrViewer implements SessionViewer {
  readonly adapterId = "opencode";
  private readonly transport: AgentTerminalTransport;
  private readonly reader: Pick<OpenCodeSessionReader, "attachSession">;

  constructor(options: {
    transport?: AgentTerminalTransport;
    reader?: Pick<OpenCodeSessionReader, "attachSession">;
  } = {}) {
    this.transport = options.transport ?? new HcTerminalTransport();
    this.reader = options.reader ?? createOpenCodeSessionReader();
  }

  private validate(session: AgentSession): void {
    if (session.adapterId !== this.adapterId || !/^ses_[a-zA-Z0-9]+$/.test(session.sessionId)
      || !/^opencode:[a-f0-9]{64}$/.test(session.connectionId ?? "")
      || !isAbsolute(session.directory) || session.directory.includes("\0")) {
      throw new Error("The viewer requires an existing, server-bound OpenCode session.");
    }
  }

  private async verifySession(session: AgentSession): Promise<void> {
    this.validate(session);
    const attached = await this.reader.attachSession(session.sessionId, session.directory);
    if (attached.adapterId !== session.adapterId || attached.sessionId !== session.sessionId
      || attached.directory !== session.directory || attached.connectionId !== session.connectionId) {
      throw new Error("The session viewer found a different server, session, or directory.");
    }
  }

  async prepare(session: AgentSession, task: { id: string; title: string }, id: string, location: ViewerLocation): Promise<ViewerPlan> {
    this.validate(session);
    if (!/^[a-f0-9-]{36}$/.test(id) || !task.id || /[\x00-\x1f\x7f]/.test(task.id)) {
      throw new Error("Invalid viewer or task identity.");
    }
    if (location.parentAddress !== undefined && !/^t[a-z0-9]+$/.test(location.parentAddress)) {
      throw new Error("An explicit local parent terminal address is required.");
    }
    const parent = location.parentAddress ? await this.transport.getTerminal(location.parentAddress) : undefined;
    if (location.parentAddress && parent?.state !== "live") throw new Error("The requested parent terminal is not live.");
    const spaceId = location.spaceId ?? parent?.labels["herdr.space"];
    if (!spaceId || !/^[a-zA-Z0-9_-]{1,128}$/.test(spaceId)) {
      throw new Error("Specify a local Herdr space ID; it cannot be inferred from this parent.");
    }
    if (parent?.labels["herdr.space"] && parent.labels["herdr.space"] !== spaceId) {
      throw new Error("Parent terminal and requested space do not match.");
    }
    await this.verifySession(session);
    return this.plan(session, task, id, { spaceId, ...(location.parentAddress ? { parentAddress: location.parentAddress } : {}) },
      parent ? parentFingerprint(parent) : undefined);
  }

  private plan(session: AgentSession, task: { id: string; title: string }, id: string, location: ViewerLocation, fingerprint?: string): ViewerPlan {
    return {
      id, taskId: task.id, session: { ...session },
      terminal: {
        name: `viewer-${id.replaceAll("-", "").slice(0, 24)}`,
        directory: session.directory,
        argv: [
          process.execPath, CLI_PATH,
          `--session=${session.sessionId}`, `--directory=${session.directory}`,
          `--connection=${session.connectionId}`, `--title=${task.title}`,
        ],
        ...location,
        labels: {
          "orchestrator.viewer": id, "orchestrator.task": task.id,
          "orchestrator.adapter": session.adapterId, "orchestrator.session": session.sessionId,
          "orchestrator.connection": session.connectionId!,
        },
      },
      ...(fingerprint === undefined ? {} : { parentFingerprint: fingerprint }),
    };
  }

  private validatePlan(plan: ViewerPlan): void {
    this.validate(plan.session);
    if (!/^[a-f0-9-]{36}$/.test(plan.id) || !plan.taskId || /[\x00-\x1f\x7f]/.test(plan.taskId)
      || !/^[a-zA-Z0-9_-]{1,128}$/.test(plan.terminal.spaceId ?? "")
      || (plan.terminal.parentAddress !== undefined && !/^t[a-z0-9]+$/.test(plan.terminal.parentAddress))) {
      throw new Error("Invalid viewer identity or location.");
    }
    const title = plan.terminal.argv[5]?.slice("--title=".length);
    if (!plan.terminal.argv[5]?.startsWith("--title=") || title === undefined) throw new Error("Invalid viewer command.");
    const expected = this.plan(plan.session, { id: plan.taskId, title }, plan.id, {
      ...(plan.terminal.spaceId === undefined ? {} : { spaceId: plan.terminal.spaceId }),
      ...(plan.terminal.parentAddress === undefined ? {} : { parentAddress: plan.terminal.parentAddress }),
    }, plan.parentFingerprint);
    if (JSON.stringify(expected) !== JSON.stringify(plan)) throw new Error("Viewer plan is not the approved read-only command.");
  }

  async open(plan: ViewerPlan): Promise<TerminalHandle> {
    this.validatePlan(plan);
    await this.verifySession(plan.session); // Missing sessions fail closed, never create.
    if (plan.terminal.parentAddress) {
      const parent = await this.transport.getTerminal(plan.terminal.parentAddress);
      if (!parent || parent.state !== "live" || parentFingerprint(parent) !== plan.parentFingerprint) {
        throw new Error("Parent terminal identity changed since approval.");
      }
    }
    const existing = await this.find(plan);
    return existing ?? this.transport.openTerminal(plan.terminal);
  }

  async find(plan: ViewerPlan, handle?: TerminalHandle): Promise<TerminalHandle | undefined> {
    this.validatePlan(plan);
    const terminals = handle
      ? [await this.transport.getTerminal(handle.address)].filter((value) => value !== undefined)
      : await this.transport.listTerminals();
    const matches = terminals.filter((terminal) => terminal.labels["orchestrator.viewer"] === plan.id && terminal.state === "live");
    if (matches.length > 1) throw new Error("Multiple terminals claim this viewer; inspect them before proceeding.");
    const terminal = matches[0];
    if (!terminal) return undefined;
    if (JSON.stringify(terminal.argv) !== JSON.stringify(plan.terminal.argv)
      || Object.entries(plan.terminal.labels ?? {}).some(([key, value]) => terminal.labels[key] !== value)
      || terminal.labels["herdr.space"] !== plan.terminal.spaceId
      || terminal.parentAddress !== plan.terminal.parentAddress
      || (terminal.foreground && JSON.stringify(terminal.foreground.argv) !== JSON.stringify(plan.terminal.argv))) {
      throw new Error("Viewer terminal identity changed; no terminal was opened.");
    }
    return { address: terminal.address, ...(handle?.tabId ? { tabId: handle.tabId } : {}) };
  }
}
