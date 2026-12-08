/**
 * Builds a coordinator test harness with configurable synthetic agent behavior,
 * recorded calls, approvals, state, and optional viewer support.
 */

import { AdapterRegistry } from "../../src/adapters/registry.ts";
import type { AgentAdapter, AgentSession, AgentStatus, CreateSessionOptions } from "../../src/adapters/types.ts";
import { parseOrchestratorConfig } from "../../src/coordinator/config.ts";
import { SessionPolicy } from "../../src/coordinator/session-policy.ts";
import { CoordinatorEngine } from "../../src/coordinator/engine.ts";
import type { ApprovalGate } from "../../src/coordinator/approval.ts";
import { MemoryStateStore } from "../../src/state/memory-store.ts";
import type { CoordinatorStateStore } from "../../src/state/types.ts";
import type { SessionViewer } from "../../src/herdr/viewer-types.ts";
import { fixtureOwner } from "./viewer.ts";

export const fixedTime = "2026-12-04T12:00:00.000Z";
export const approveAll: ApprovalGate = {
  request: async (action) => ({ approved: true, requestId: action.id }),
};

export function coordinatorHarness(options: {
  store?: CoordinatorStateStore;
  gate?: ApprovalGate;
  limit?: number;
  domain?: string;
  now?: () => string;
  allowOverrides?: boolean;
  viewer?: SessionViewer;
} = {}) {
  const calls: { method: string; session?: AgentSession; options?: CreateSessionOptions; prompt?: string }[] = [];
  const state = {
    status: { state: "idle" } as AgentStatus,
    failCreate: undefined as Error | undefined,
    failSend: undefined as Error | undefined,
    failStatus: false,
    createBarrier: undefined as (() => Promise<void>) | undefined,
    messages: [{ id: "answer", role: "assistant" as const, text: "Fixture answer", createdAt: fixedTime }],
    sequence: 0,
    connection: "fixture-connection",
  };
  const adapter: AgentAdapter = {
    id: "opencode", displayName: "Fixture",
    capabilities: () => ({
      createSession: true, resumeSession: true, sendPrompt: true, getStatus: true,
      getMessages: true, interrupt: true, events: false, renameSession: false,
    }),
    async createSession(input) {
      calls.push({ method: "create", options: input });
      await state.createBarrier?.();
      if (state.failCreate) throw state.failCreate;
      return { adapterId: "opencode", sessionId: `session-${++state.sequence}`, directory: input.directory, connectionId: state.connection };
    },
    async attachSession(sessionId, directory) {
      const session = { adapterId: "opencode", sessionId, directory, connectionId: state.connection };
      calls.push({ method: "attach", session });
      return session;
    },
    async resumeSession(session) { calls.push({ method: "resume", session }); },
    async sendPrompt(session, prompt) {
      calls.push({ method: "send", session, prompt });
      if (state.failSend) throw state.failSend;
    },
    async getStatus(session) {
      calls.push({ method: "status", session });
      if (state.failStatus) throw new Error("private upstream diagnostic");
      return state.status;
    },
    async getMessages(session) {
      calls.push({ method: "messages", session });
      return { messages: state.messages };
    },
    async interrupt(session) { calls.push({ method: "interrupt", session }); },
  };
  const registry = new AdapterRegistry();
  registry.register(adapter);
  const config = parseOrchestratorConfig({
    allowModelOverrides: options.allowOverrides ?? true,
    adapters: { opencode: { model: { modelId: "fixture/default", variant: "high" } } },
    coordinator: { domain: options.domain ?? "default", maxWorkingDelegates: options.limit ?? 2 },
  });
  const store = options.store ?? new MemoryStateStore();
  const engine = new CoordinatorEngine({
    store, policy: new SessionPolicy(config, registry), coordinator: config.coordinator,
    ...(options.gate === undefined ? {} : { approvals: options.gate }),
    now: options.now ?? (() => fixedTime),
    ...(options.viewer === undefined ? {} : { viewer: options.viewer }),
  });
  const submit = async (title = "Fixture task") => {
    const task = await engine.submit({ directory: "/example", title, brief: "Synthetic brief; never launch a model." });
    if (!options.viewer) return task;
    const owned = { ...task, owner: structuredClone(fixtureOwner) };
    await store.saveTask(owned);
    return owned;
  };
  return { engine, store, state, calls, submit, registry, config };
}
