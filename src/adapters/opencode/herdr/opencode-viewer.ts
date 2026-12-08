/**
 * Prepares and locates Herdr viewers for existing OpenCode sessions, validating
 * ownership and launch identity without starting another native agent client.
 */

import { fileURLToPath } from "node:url";
import { isAbsolute } from "node:path";
import { HcTerminalTransport } from "../../../herdr/hc-transport.ts";
import type { AgentSession } from "../../types.ts";
import type { AgentTerminalTransport, TerminalHandle } from "../../../herdr/types.ts";
import { createOpenCodeSessionReader } from "./opencode-reader.ts";
import type { SessionReader } from "../../../herdr/session-reader.ts";
import type { SessionViewer, ViewerLocation, ViewerPlan } from "../../../herdr/viewer-types.ts";
import type { CoordinatorOwner } from "../../../coordinator/ownership.ts";
import { OpenCodeParentContext } from "./parent-context.ts";
import { ViewerParentUnavailableError } from "../../../herdr/parent-context.ts";

const CLI_PATH = fileURLToPath(new URL(
  import.meta.url.endsWith(".js") ? "./opencode-viewer-cli.js" : "./opencode-viewer-cli.ts",
  import.meta.url,
));
const LEGACY_CLI_PATH = fileURLToPath(new URL(
  import.meta.url.endsWith(".js") ? "../../../herdr/opencode-viewer-cli.js" : "../../../herdr/opencode-viewer-cli.ts",
  import.meta.url,
));

/** A read-only session projection, not the native CLI's create-if-missing --session mode. */
export class OpenCodeHerdrViewer implements SessionViewer {
  readonly adapterId = "opencode";
  private readonly transport: AgentTerminalTransport;
  private readonly reader: Pick<SessionReader, "attachSession">;
  private readonly ownerVerifier: ((owner: CoordinatorOwner) => Promise<void>) | undefined;

  constructor(options: {
    transport?: AgentTerminalTransport;
    reader?: Pick<SessionReader, "attachSession">;
    verifyOwner?: (owner: CoordinatorOwner) => Promise<void>;
  } = {}) {
    this.transport = options.transport ?? new HcTerminalTransport();
    this.reader = options.reader ?? createOpenCodeSessionReader();
    this.ownerVerifier = options.verifyOwner;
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

  async verifyOwner(owner: CoordinatorOwner): Promise<void> {
    if (this.ownerVerifier) return this.ownerVerifier(owner);
    if (!owner.id || !owner.presentation) throw new ViewerParentUnavailableError();
    try {
      await this.verifySession(owner.session);
      const current = await new OpenCodeParentContext(this.transport).bind(owner.session, owner.presentation);
      if (JSON.stringify(current) !== JSON.stringify(owner.presentation)) throw new Error("Parent changed.");
    } catch { throw new ViewerParentUnavailableError(); }
  }

  async prepare(session: AgentSession, task: { id: string; title: string; owner?: CoordinatorOwner }, id: string, location: ViewerLocation): Promise<ViewerPlan> {
    this.validate(session);
    if (!/^[a-f0-9-]{36}$/.test(id) || !task.id || /[\x00-\x1f\x7f]/.test(task.id)) {
      throw new Error("Invalid viewer or task identity.");
    }
    const owner = task.owner;
    if (!owner?.presentation) throw new ViewerParentUnavailableError();
    const { parentAddress, spaceId, fingerprint } = owner.presentation;
    if ((location.parentAddress !== undefined && location.parentAddress !== parentAddress)
      || (location.spaceId !== undefined && location.spaceId !== spaceId)) throw new Error("Viewer location conflicts with task ownership.");
    if (owner.session.adapterId === session.adapterId && owner.session.sessionId === session.sessionId
      && owner.session.connectionId === session.connectionId) {
      throw new Error("Viewer owner must not be its own worker.");
    }
    await this.verifyOwner(owner);
    await this.verifySession(session);
    return this.plan(session, task, id, { spaceId, parentAddress }, fingerprint);
  }

  private plan(session: AgentSession, task: { id: string; title: string; owner?: CoordinatorOwner }, id: string, location: ViewerLocation, fingerprint?: string): ViewerPlan {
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
          ...(task.owner ? { "orchestrator.owner": task.owner.id, "orchestrator.parent-session": task.owner.session.sessionId } : {}),
        },
      },
      ...(fingerprint === undefined ? {} : { parentFingerprint: fingerprint }),
      ...(task.owner ? { owner: structuredClone(task.owner) } : {}),
    };
  }

  private validatePlan(plan: ViewerPlan, allowLegacy = false): void {
    this.validate(plan.session);
    if (!/^[a-f0-9-]{36}$/.test(plan.id) || !plan.taskId || /[\x00-\x1f\x7f]/.test(plan.taskId)
      || !/^[a-zA-Z0-9_-]{1,128}$/.test(plan.terminal.spaceId ?? "")
      || (plan.terminal.parentAddress !== undefined && !/^t[a-z0-9]+$/.test(plan.terminal.parentAddress))) {
      throw new Error("Invalid viewer identity or location.");
    }
    const title = plan.terminal.argv[5]?.slice("--title=".length);
    if (!plan.terminal.argv[5]?.startsWith("--title=") || title === undefined) throw new Error("Invalid viewer command.");
    if (plan.owner && (plan.terminal.parentAddress !== plan.owner.presentation?.parentAddress
      || plan.terminal.spaceId !== plan.owner.presentation?.spaceId
      || plan.parentFingerprint !== plan.owner.presentation?.fingerprint)) throw new Error("Viewer owner/location changed.");
    let expected = this.plan(plan.session, { id: plan.taskId, title, ...(plan.owner ? { owner: plan.owner } : {}) }, plan.id, {
      ...(plan.terminal.spaceId === undefined ? {} : { spaceId: plan.terminal.spaceId }),
      ...(plan.terminal.parentAddress === undefined ? {} : { parentAddress: plan.terminal.parentAddress }),
    }, plan.parentFingerprint);
    if (allowLegacy && plan.terminal.argv[1] === LEGACY_CLI_PATH) {
      // Read-only recovery of old saved plans. Never relaunch an obsolete entrypoint.
      expected = { ...expected, terminal: {
        ...expected.terminal, argv: expected.terminal.argv.map((arg, index) => index === 1 ? LEGACY_CLI_PATH : arg),
      } };
    }
    if (JSON.stringify(expected) !== JSON.stringify(plan)) throw new Error("Viewer plan is not the approved read-only command.");
  }

  async open(plan: ViewerPlan): Promise<TerminalHandle> {
    this.validatePlan(plan);
    if (!plan.owner) throw new ViewerParentUnavailableError();
    await this.verifyOwner(plan.owner);
    await this.verifySession(plan.session); // Missing sessions fail closed, never create.
    const existing = await this.find(plan);
    if (existing) return existing;
    await this.verifyOwner(plan.owner); // Recheck after terminal enumeration, immediately before launch.
    return this.transport.openTerminal(plan.terminal);
  }

  async find(plan: ViewerPlan, handle?: TerminalHandle): Promise<TerminalHandle | undefined> {
    this.validatePlan(plan, true);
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
