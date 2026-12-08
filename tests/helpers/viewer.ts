/**
 * Supplies verified-owner fixtures, a fake terminal transport, and a controllable
 * viewer provider for testing presentation without native lifecycle mutations.
 */

import type { AgentSession } from "../../src/adapters/types.ts";
import type { AgentTerminalTransport, OpenTerminalOptions, TerminalHandle, TerminalSnapshot } from "../../src/herdr/types.ts";
import type { SessionViewer, ViewerPlan } from "../../src/herdr/viewer-types.ts";
import type { CoordinatorOwner } from "../../src/coordinator/ownership.ts";

export const fixtureOwner: CoordinatorOwner = {
  id: "fixture-owner",
  session: { adapterId: "opencode", sessionId: "ses_main", directory: "/example", connectionId: "fixture-connection" },
  presentation: { parentAddress: "tparent", spaceId: "space-1", fingerprint: "fixture-parent" },
};

export class FakeViewerTransport implements AgentTerminalTransport {
  readonly opened: OpenTerminalOptions[] = [];
  readonly terminals: TerminalSnapshot[] = [];
  async openTerminal(options: OpenTerminalOptions): Promise<TerminalHandle> {
    this.opened.push(structuredClone(options));
    const address = `tv${this.opened.length}`;
    this.terminals.push({
      address, state: "live", argv: options.argv,
      labels: { ...options.labels, ...(options.spaceId ? { "herdr.space": options.spaceId } : {}) },
      ...(options.parentAddress ? { parentAddress: options.parentAddress } : {}),
      foreground: { pid: 123, argv: options.argv },
    });
    return { address };
  }
  async listTerminals() { return structuredClone(this.terminals); }
  async getTerminal(address: string) { return structuredClone(this.terminals.find((terminal) => terminal.address === address)); }
  async sendText(): Promise<void> { throw new Error("A viewer must never send text."); }
  async interrupt(): Promise<void> { throw new Error("A viewer must never interrupt execution."); }
}

/** Presentation-only fake; intentionally has no agent lifecycle API. */
export function fakeViewer() {
  const state = {
    opened: 0, prepared: 0, found: undefined as TerminalHandle | undefined,
    failOpen: false, failFind: false,
    failOwner: false,
    barrier: undefined as (() => Promise<void>) | undefined,
  };
  const provider: SessionViewer = {
    adapterId: "opencode",
    async verifyOwner() {
      if (state.failOwner) throw new Error("Parent needs rebinding.");
    },
    async prepare(session: AgentSession, task, id, location) {
      state.prepared++;
      if (!location.spaceId) throw new Error("Space required.");
      return {
        id, taskId: task.id, session, ...(task.owner ? { owner: structuredClone(task.owner) } : {}),
        terminal: {
          name: "fixture-viewer", directory: session.directory,
          argv: ["fixture-viewer", "--existing-session", session.sessionId],
          ...(location.spaceId ? { spaceId: location.spaceId } : {}),
          ...(location.parentAddress ? { parentAddress: location.parentAddress } : {}),
          labels: { "orchestrator.viewer": id },
        },
      };
    },
    async open(_plan: ViewerPlan) {
      state.opened++;
      await state.barrier?.();
      state.found = { address: "tv1" };
      if (state.failOpen) throw new Error("private hc response lost");
      return state.found;
    },
    async find() {
      if (state.failFind) throw new Error("private transport error");
      return state.found;
    },
  };
  return { provider, state };
}
