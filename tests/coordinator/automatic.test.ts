/**
 * Tests automatic lifecycle policy, session reuse, receipt-based completion,
 * and continued manual handling of recovery or uncertain operations.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryStateStore } from "../../src/state/memory-store.ts";
import { DurableApprovalGate } from "../../src/coordinator/durable-approval.ts";
import { parseOrchestratorConfig } from "../../src/coordinator/config.ts";
import { coordinatorHarness, fixedTime } from "../helpers/coordinator.ts";
import { fakeViewer } from "../helpers/viewer.ts";

test("automatic policy audits routine lifecycle and viewers without human decisions, but recovery stays manual", async () => {
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime, "automatic");
  const fake = fakeViewer();
  const h = coordinatorHarness({ store, gate, viewer: fake.provider });
  const task = await h.submit();
  await h.engine.dispatch(task.id);
  assert.deepEqual(h.calls.map((call) => call.method), ["create", "send"]);
  await h.engine.openViewer(task.id, { spaceId: "space-1" });
  assert.equal(fake.state.opened, 1);
  await h.engine.interrupt(task.id);
  const records = await gate.list();
  assert.deepEqual(records.map((record) => record.action.kind), ["agent.start", "agent.send", "terminal.open", "agent.interrupt"]);
  assert.ok(records.every((record) => record.authority === "automatic-policy" && record.decision?.approved));
  await h.engine.requestReconciliation(task.id);
  assert.equal((await h.engine.getTask(task.id))?.operation?.phase, "approval");
  assert.equal((await gate.list()).at(-1)?.decision, undefined);
  for (const kind of ["workspace.remove", "branch.delete", "branch.push", "terminal.close"] as const) {
    assert.equal((await gate.request({ id: kind, kind, summary: kind, targets: [] })).approved, false);
  }
});

test("switching to automatic never escalates an existing manual approval or denial", async () => {
  const store = new MemoryStateStore();
  const manual = new DurableApprovalGate(store, () => fixedTime);
  const h = coordinatorHarness({ store, gate: manual });
  const task = await h.submit();
  await h.engine.dispatch(task.id);
  const action = (await h.engine.getTask(task.id))!.operation!.action;
  const automatic = new DurableApprovalGate(store, () => fixedTime, "automatic");
  assert.equal((await automatic.request(action)).approved, false);
  await manual.decide(action.id, false);
  assert.equal((await automatic.request(action)).approved, false);
  assert.equal(h.calls.length, 0);
});

test("follow-up turns reuse existing sessions and preserve briefs; queued stop never creates a worker", async () => {
  const store = new MemoryStateStore();
  const h = coordinatorHarness({ store, gate: new DurableApprovalGate(store, () => fixedTime, "automatic") });
  const task = await h.submit();
  await h.engine.dispatch(task.id);
  h.state.status = { state: "working" };
  await h.engine.refresh(task.id);
  h.state.status = { state: "idle" };
  await h.engine.refresh(task.id);
  const followed = await h.engine.send(task.id, "Second explicit turn");
  assert.equal(followed.turn, 2);
  assert.deepEqual(followed.previousBriefs, [task.brief]);
  assert.equal(h.calls.filter((call) => call.method === "create").length, 1);
  const prompts = h.calls.filter((call) => call.method === "send").map((call) => call.prompt);
  assert.equal(prompts.length, 2);
  assert.ok(prompts[0]?.startsWith(task.brief));
  assert.ok(prompts[1]?.startsWith("Second explicit turn"));
  assert.ok(prompts.every((prompt) => prompt?.includes("provide a final report to the coordinator")));
  await assert.rejects(() => h.engine.send(task.id, "Overlap"), /review/);
  const queued = await h.submit("Cancelled");
  assert.equal((await h.engine.stop(queued.id)).status, "parked");
  assert.equal(h.calls.filter((call) => call.method === "create").length, 1);
});

test("exact native completion receipts release fast-turn capacity without observing a working poll", async () => {
  const store = new MemoryStateStore();
  const h = coordinatorHarness({ store, gate: new DurableApprovalGate(store, () => fixedTime, "automatic"), limit: 1 });
  const adapter = h.registry.get("opencode");
  const original = adapter.sendPrompt.bind(adapter);
  adapter.sendPrompt = async (session, brief) => { await original(session, brief); return { id: "receipt", createdAt: 123 }; };
  let outcome: "pending" | "succeeded" = "pending";
  adapter.getPromptOutcome = async () => outcome;
  const first = await h.submit();
  const second = await h.submit("Next");
  await h.engine.tick();
  await h.engine.tick();
  assert.equal((await h.engine.getTask(first.id))?.slotReserved, true);
  assert.equal((await h.engine.getTask(second.id))?.status, "queued");
  outcome = "succeeded";
  await h.engine.tick();
  assert.equal((await h.engine.getTask(first.id))?.status, "review");
  assert.equal((await h.engine.getTask(second.id))?.promptDelivered, true);
  assert.equal(h.calls.filter((call) => call.method === "send").length, 2);
});

test("automatic policy does not replay ambiguous sends or free their slots on later scheduling passes", async () => {
  const store = new MemoryStateStore();
  const h = coordinatorHarness({ store, gate: new DurableApprovalGate(store, () => fixedTime, "automatic"), limit: 1 });
  const first = await h.submit();
  const second = await h.submit("Queued");
  h.state.failSend = new Error("Lost acknowledgement");
  await h.engine.tick();
  await h.engine.tick();
  assert.equal((await h.engine.getTask(first.id))?.operation?.phase, "uncertain");
  assert.equal((await h.engine.getTask(first.id))?.slotReserved, true);
  assert.equal((await h.engine.getTask(second.id))?.status, "queued");
  assert.equal(h.calls.filter((call) => call.method === "send").length, 1);
});

test("lifecycle configuration defaults automatic and rejects unsupported modes/intervals", () => {
  assert.equal(parseOrchestratorConfig({}).coordinator.approvalMode, "automatic");
  assert.equal(parseOrchestratorConfig({ coordinator: { approvalMode: "manual" } }).coordinator.approvalMode, "manual");
  for (const coordinator of [{ approvalMode: "allow-all" }, { watchIntervalMs: 0 }, { watchIntervalMs: 100.5 }, { watchIntervalMs: 60001 }]) {
    assert.throws(() => parseOrchestratorConfig({ coordinator }));
  }
});
