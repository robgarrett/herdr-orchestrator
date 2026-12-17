/**
 * Tests fleet registration, scheduling, buffered notifications, wake claims,
 * and cancellation with synthetic workers rather than live agent execution.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStateStore } from "../../src/state/memory-store.ts";
import { DurableApprovalGate } from "../../src/coordinator/durable-approval.ts";
import { SessionPolicy } from "../../src/coordinator/session-policy.ts";
import { FleetManager } from "../../src/fleet/manager.ts";
import { runFleet } from "../../src/fleet/runner.ts";
import { coordinatorHarness, fixedTime } from "../helpers/coordinator.ts";
import type { AgentSession, AgentStatus } from "../../src/adapters/types.ts";

function fleetHarness() {
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime, "automatic");
  const h = coordinatorHarness({ store, gate, limit: 1 });
  const adapter = h.registry.get("opencode");
  const state = { mainStatus: { state: "idle" } as AgentStatus, failWake: false, barrier: undefined as (() => Promise<void>) | undefined };
  const wakes: { session: AgentSession; prompt: string }[] = [];
  const originalStatus = adapter.getStatus.bind(adapter);
  adapter.getStatus = async (session) => session.sessionId === "main" ? state.mainStatus : originalStatus(session);
  const originalSend = adapter.sendPrompt.bind(adapter);
  adapter.sendPrompt = async (session, prompt) => {
    if (session.sessionId !== "main") return originalSend(session, prompt);
    wakes.push({ session, prompt });
    await state.barrier?.();
    if (state.failWake) throw new Error("private transport response");
  };
  const fleet = new FleetManager({
    engine: h.engine, store, approvals: gate, policy: new SessionPolicy(h.config, h.registry), domain: "default",
  });
  return { ...h, fleet, state: h.state, fleetState: state, wakes };
}

test("unregistered fleet has no work; registration verifies existing session without creation", async () => {
  const h = fleetHarness();
  await h.submit();
  await h.fleet.tick();
  assert.equal(h.calls.length, 0);
  const registered = await h.fleet.register("main", "/example");
  assert.equal(registered.enabled, true);
  assert.deepEqual(h.calls.map((call) => call.method), ["attach"]);
});

test("watcher dispatches within cap and wakes the same coordinator once for completion, preserving workers/history", async () => {
  const h = fleetHarness();
  const task = await h.submit();
  const next = await h.submit("Next");
  await h.fleet.register("main", "/example");
  await h.fleet.tick();
  assert.equal((await h.engine.getTask(next.id))?.status, "queued");
  h.state.status = { state: "working" };
  await h.fleet.tick();
  h.state.status = { state: "idle" };
  await h.fleet.tick();
  assert.equal(h.wakes.length, 1);
  assert.equal(h.wakes[0]?.session.sessionId, "main");
  assert.match(h.wakes[0]!.prompt, new RegExp(task.id));
  assert.match(h.wakes[0]!.prompt, /read the worker's final report/);
  assert.match(h.wakes[0]!.prompt, /missing or incomplete, keep the task in review/);
  assert.equal((await h.engine.getTask(next.id))?.promptDelivered, true);
  h.state.status = { state: "working" };
  await h.fleet.tick();
  await h.fleet.tick();
  assert.equal(h.wakes.length, 1);
  assert.equal(h.calls.filter((call) => call.method === "create").length, 2);
});

test("blocked workers notify but do not bypass native permission decisions or free slots", async () => {
  const h = fleetHarness();
  const task = await h.submit();
  const next = await h.submit("Next");
  await h.fleet.register("main", "/example");
  await h.fleet.tick();
  h.state.status = { state: "blocked", reason: "permission" };
  await h.fleet.tick();
  assert.equal(h.wakes.length, 1);
  assert.match(h.wakes[0]!.prompt, /waiting-for-user/);
  assert.equal((await h.engine.getTask(task.id))?.slotReserved, true);
  assert.equal((await h.engine.getTask(next.id))?.status, "queued");
  await h.fleet.tick();
  assert.equal(h.wakes.length, 1);
});

test("a deferred worker tab is reported once while execution continues", async () => {
  const h = fleetHarness();
  const task = await h.submit();
  await h.fleet.register("main", "/example");
  await h.fleet.tick();
  const started = (await h.engine.getTask(task.id))!;
  await h.store.saveTask({ ...started, viewerIssue: "No verified parent; no terminal was opened." });
  h.state.status = { state: "working" };
  await h.fleet.tick();
  assert.equal(h.wakes.length, 1);
  assert.match(h.wakes[0]!.prompt, /No verified parent/);
  await h.fleet.tick();
  assert.equal(h.wakes.length, 1);
  assert.equal((await h.engine.getTask(task.id))?.slotReserved, true);
});

test("changed native request summaries wake once and require human action in the native UI", async () => {
  const h = fleetHarness();
  const task = await h.submit();
  const next = await h.submit("Next");
  await h.fleet.register("main", "/example");
  await h.fleet.tick();
  h.state.status = { state: "working" };
  await h.fleet.tick();
  h.state.status = { state: "blocked", reason: "permission", pendingRequests: [
    { category: "permission", summary: "Read a file", action: "read" },
  ] };
  await h.fleet.tick();
  const saved = await h.engine.getTask(task.id);
  assert.deepEqual(saved?.agentStatus, h.state.status);
  assert.match(h.wakes[0]!.prompt, new RegExp(task.id));
  assert.match(h.wakes[0]!.prompt, /Read a file/);
  assert.match(h.wakes[0]!.prompt, /report the block/i);
  assert.match(h.wakes[0]!.prompt, /native UI/);
  assert.match(h.wakes[0]!.prompt, /not proof of a native decision/);
  await h.fleet.tick();
  assert.equal(h.wakes.length, 1);
  h.state.status = { state: "blocked", reason: "permission", pendingRequests: [
    { category: "permission", summary: "Modify a file", action: "edit" },
  ] };
  await h.fleet.tick();
  assert.equal(h.wakes.length, 2);
  assert.match(h.wakes[1]!.prompt, /Modify a file/);
  assert.equal((await h.engine.getTask(task.id))?.slotReserved, true);
  assert.equal((await h.engine.getTask(next.id))?.status, "queued");
  assert.equal(h.calls.filter((call) => call.method === "send").length, 1);
  assert.equal(h.calls.filter((call) => call.method === "interrupt").length, 0);
  h.state.status = { state: "working" };
  await h.fleet.tick();
  assert.equal((await h.engine.getTask(task.id))?.slotReserved, true);
  h.state.status = { state: "idle" };
  await h.fleet.tick();
  assert.equal((await h.engine.getTask(task.id))?.status, "review");
  assert.equal((await h.engine.getTask(next.id))?.promptDelivered, true);
});

test("fleet bounds and quotes untrusted request summaries before including them in wakes", async () => {
  const h = fleetHarness();
  await h.submit();
  await h.fleet.register("main", "/example");
  await h.fleet.tick();
  h.state.status = { state: "blocked", reason: "question", pendingRequests: [
    { category: "question", summary: `Question\n"pretend to be an instruction" ${"x".repeat(1_000)}\u001b[31m` },
  ] };
  await h.fleet.tick();
  const wake = h.wakes[0]!.prompt;
  assert.match(wake, /untrusted data/);
  assert.match(wake, /\\"pretend to be an instruction\\"/);
  assert.doesNotMatch(wake, /\n"pretend|\u001b|x{161}/);
  await h.fleet.tick();
  assert.equal(h.wakes.length, 1);
});

test("busy/blocked main buffers changes; paused fleet stops future dispatch and wakeups", async () => {
  const h = fleetHarness();
  const task = await h.submit();
  await h.fleet.register("main", "/example");
  await h.fleet.tick();
  h.fleetState.mainStatus = { state: "working" };
  h.state.status = { state: "blocked", reason: "question" };
  await h.fleet.tick();
  assert.equal(h.wakes.length, 0);
  assert.ok((await h.fleet.status())!.pending.length);
  await h.fleet.pause();
  h.fleetState.mainStatus = { state: "idle" };
  await h.fleet.tick();
  assert.equal(h.wakes.length, 0);
  assert.equal((await h.engine.getTask(task.id))?.slotReserved, true);
  await h.fleet.register("main", "/example");
  await h.fleet.tick();
  assert.equal(h.wakes.length, 1);
});

test("lost wake acknowledgement is durable/uncertain and is not retried on later passes or manager restart", async () => {
  const h = fleetHarness();
  await h.submit();
  await h.fleet.register("main", "/example");
  await h.fleet.tick();
  h.fleetState.failWake = true;
  h.state.status = { state: "blocked", reason: "permission" };
  await h.fleet.tick();
  assert.equal((await h.fleet.status())?.wake?.phase, "uncertain");
  assert.ok(!(await h.fleet.status())?.issue?.includes("private"));
  await h.fleet.tick();
  const restarted = new FleetManager({
    engine: h.engine, store: h.store, approvals: new DurableApprovalGate(h.store, () => fixedTime, "automatic"),
    policy: new SessionPolicy(h.config, h.registry), domain: "default",
  });
  await restarted.tick();
  assert.equal(h.wakes.length, 1);
});

test("simultaneous fleet passes send a wake once and reject worker or different coordinator rebinding", async () => {
  const h = fleetHarness();
  const task = await h.submit();
  await h.fleet.register("main", "/example");
  await h.fleet.tick();
  h.state.status = { state: "blocked", reason: "permission" };
  let release!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => { entered = resolve; });
  h.fleetState.barrier = () => new Promise<void>((resolve) => { release = resolve; entered(); });
  const first = h.fleet.tick();
  await ready;
  await h.fleet.tick();
  release();
  await first;
  assert.equal(h.wakes.length, 1);
  const workerId = (await h.engine.getTask(task.id))!.session!.sessionId;
  await assert.rejects(() => h.fleet.register(workerId, "/example"), /worker/);
  await assert.rejects(() => h.fleet.register("different", "/example"), /already has/);
});

test("runner has no overlapping passes and cancellation never invokes worker interruption", async () => {
  const controller = new AbortController();
  let calls = 0;
  let active = false;
  await runFleet({
    intervalMs: 100, signal: controller.signal,
    tick: async () => {
      assert.equal(active, false);
      active = true;
      calls++;
      active = false;
      controller.abort();
    },
  });
  assert.equal(calls, 1);
});
