/**
 * Tests scheduling, capacity, approvals, and task lifecycle transitions with
 * synthetic adapters, including concurrent claims and uncertain-operation recovery.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { DurableApprovalGate } from "../../src/coordinator/durable-approval.ts";
import { MemoryStateStore } from "../../src/state/memory-store.ts";
import type { CoordinatorStateStore } from "../../src/state/types.ts";
import { approveAll, coordinatorHarness, fixedTime } from "../helpers/coordinator.ts";

test("submission persists resolved defaults but does not access an agent; default gate denies launches", async () => {
  const { engine, calls, submit } = coordinatorHarness({ allowOverrides: false });
  const task = await submit();
  assert.deepEqual(task.model, { modelId: "fixture/default", variant: "high" });
  assert.equal(task.status, "queued");
  assert.equal(calls.length, 0);
  await engine.dispatch(task.id);
  const denied = await engine.getTask(task.id);
  assert.equal(denied?.status, "parked");
  assert.equal(denied?.slotReserved, false);
  assert.equal(calls.length, 0);
  await assert.rejects(() => engine.submit({ directory: "/example", title: "Task", brief: "Brief", adapterId: "another-agent" }), /not allowed/);
});

test("durable start/send approvals are distinct, exact, and independently enforced", async () => {
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime);
  const { engine, calls, submit } = coordinatorHarness({ store, gate });
  const task = await submit();
  await engine.dispatch(task.id);
  const start = (await engine.getTask(task.id))!.operation!.action;
  assert.equal(start.kind, "agent.start");
  assert.deepEqual(start.details?.options, {
    directory: "/example", title: "Fixture task", model: { modelId: "fixture/default", variant: "high" },
  });
  assert.equal(calls.length, 0);
  await gate.decide(start.id, true);
  await engine.dispatch(task.id);
  assert.deepEqual(calls.map((call) => call.method), ["create"]);
  const send = (await engine.getTask(task.id))!.operation!.action;
  assert.equal(send.kind, "agent.send");
  assert.notEqual(send.id, start.id);
  assert.ok(String(send.details?.prompt).startsWith(task.brief));
  assert.match(String(send.details?.prompt), /provide a final report to the coordinator/);
  assert.ok(send.targets.some((target) => target.startsWith("session:")));
  await gate.decide(send.id, true);
  await engine.dispatch(task.id);
  assert.deepEqual(calls.map((call) => call.method), ["create", "send"]);
  assert.equal(calls.find((call) => call.method === "send")?.prompt, send.details?.prompt);
  assert.equal((await engine.getTask(task.id))?.promptDelivered, true);
  await assert.rejects(() => engine.dispatch(task.id), /not queued/);
  assert.equal((await gate.list()).length, 2);
});

test("legacy queued turns retain their original approved prompt", async () => {
  const { engine, store, calls, submit } = coordinatorHarness({ gate: approveAll });
  const task = await submit();
  const { reportRequested: _reportRequested, ...legacy } = task;
  await store.saveTask(legacy);
  await engine.dispatch(task.id);
  assert.equal(calls.find((call) => call.method === "send")?.prompt, task.brief);
});

test("pending, blocked, and uncertain tasks hold slots; queue advances only after observed completion", async () => {
  const { engine, state, calls, submit } = coordinatorHarness({ gate: approveAll, limit: 1 });
  const first = await submit("First");
  const second = await submit("Second");
  await engine.tick();
  assert.equal(calls.filter((call) => call.method === "send").length, 1);
  assert.equal((await engine.getTask(second.id))?.status, "queued");
  await engine.refresh(first.id); // Idle immediately after enqueue is NOT completion.
  assert.equal((await engine.getTask(first.id))?.slotReserved, true);
  assert.equal((await engine.getTask(first.id))?.status, "waiting-for-user");
  state.status = { state: "working" };
  await engine.refresh(first.id);
  state.status = { state: "blocked", reason: "permission" };
  await engine.tick();
  assert.equal((await engine.getTask(first.id))?.slotReserved, true);
  state.status = { state: "idle" };
  await engine.tick();
  assert.equal((await engine.getTask(first.id))?.status, "review");
  assert.equal((await engine.getTask(second.id))?.promptDelivered, true);
  await engine.complete(first.id);
  assert.equal((await engine.getTask(first.id))?.status, "done");
  await assert.rejects(() => engine.complete(second.id), /Only reviewed/);
});

test("simultaneous dispatch calls claim an operation once before external I/O", async () => {
  const { engine, state, calls, submit } = coordinatorHarness({ gate: approveAll });
  const task = await submit();
  let entered!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { entered = resolve; });
  state.createBarrier = () => new Promise<void>((resolve) => { release = resolve; entered(); });
  const first = engine.dispatch(task.id);
  await ready;
  await engine.dispatch(task.id);
  assert.equal(calls.filter((call) => call.method === "create").length, 1);
  await assert.rejects(() => engine.requestReconciliation(task.id, "native"), /owner may still be running/);
  release();
  await first;
  assert.equal(calls.filter((call) => call.method === "send").length, 1);
});

test("ambiguous sends are never retried, and approved reconciliation does not resend", async () => {
  const { engine, state, calls, submit } = coordinatorHarness({ gate: approveAll, limit: 1 });
  state.failSend = new Error("private transport response");
  const task = await submit();
  await engine.dispatch(task.id);
  const failed = (await engine.getTask(task.id))!;
  assert.equal(failed.operation?.phase, "uncertain");
  assert.equal(failed.slotReserved, true);
  assert.ok(!failed.issue?.includes("private transport"));
  await engine.dispatch(task.id);
  await engine.tick();
  await assert.rejects(() => engine.retry(task.id), /Only denied/);
  assert.equal(calls.filter((call) => call.method === "send").length, 1);
  const recovered = await engine.requestReconciliation(task.id);
  assert.equal(recovered.status, "review");
  assert.equal(recovered.slotReserved, false);
  assert.equal(calls.filter((call) => call.method === "send").length, 1);
  assert.equal(calls.filter((call) => call.method === "attach").length, 1);
});

test("failed creation retains setup handles and blocks recreation until explicit recovery", async () => {
  const { engine, state, calls, submit } = coordinatorHarness({ gate: approveAll });
  state.failCreate = Object.assign(new Error("setup failed"), {
    session: { adapterId: "opencode", sessionId: "retained", directory: "/example", connectionId: state.connection },
  });
  const task = await submit();
  await engine.dispatch(task.id);
  assert.equal((await engine.getTask(task.id))?.session?.sessionId, "retained");
  await engine.tick();
  assert.equal(calls.filter((call) => call.method === "create").length, 1);
  const recovered = await engine.requestReconciliation(task.id);
  assert.equal(recovered.status, "parked");
  assert.equal(recovered.promptDelivered, false);
  assert.equal(recovered.slotReserved, false);
});

test("a local save failure after creation retains the returned native handle without recreating it", async () => {
  const base = new MemoryStateStore();
  let fail = true;
  const store: CoordinatorStateStore = {
    getTask: (id) => base.getTask(id),
    listTasks: (domain) => base.listTasks(domain),
    saveTask: (task) => base.saveTask(task),
    transaction: (callback) => base.transaction((tx) => {
      const result = callback(tx);
      if (fail && tx.listTasks().some((task) => task.operation?.action.kind === "agent.send")) {
        fail = false;
        throw new Error("Synthetic disk failure");
      }
      return result;
    }),
  };
  const harness = coordinatorHarness({ store, gate: approveAll });
  const task = await harness.submit();
  await harness.engine.dispatch(task.id);
  const saved = (await harness.engine.getTask(task.id))!;
  assert.equal(saved.operation?.phase, "uncertain");
  assert.equal(saved.session?.sessionId, "session-1");
  await harness.engine.tick();
  assert.deepEqual(harness.calls.map((call) => call.method), ["create"]);
});

test("invalid native handles are not adopted and stored mismatched owners cannot be routed", async () => {
  const harness = coordinatorHarness({ gate: approveAll });
  harness.registry.get("opencode").createSession = async () => ({
    adapterId: "another-agent", sessionId: "wrong", directory: "/example",
  });
  const task = await harness.submit();
  await harness.engine.dispatch(task.id);
  assert.equal((await harness.engine.getTask(task.id))?.session, undefined);
  assert.equal((await harness.engine.getTask(task.id))?.operation?.phase, "uncertain");
  await harness.store.saveTask({
    ...task, session: { adapterId: "another-agent", sessionId: "wrong", directory: "/example" },
  });
  await assert.rejects(() => harness.engine.getMessages(task.id), /different session/);
});

test("recovery requires its own approval and denial preserves the uncertain operation", async () => {
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime);
  const harness = coordinatorHarness({ store, gate });
  const task = await harness.submit();
  await store.saveTask({
    ...task, slotReserved: true, status: "waiting-for-user",
    operation: { phase: "uncertain", action: { id: "lost-create", kind: "agent.start", summary: "Lost create", targets: [task.directory] } },
  });
  await harness.engine.requestReconciliation(task.id, "native-found");
  const action = (await harness.engine.getTask(task.id))!.operation!.action;
  assert.equal(action.kind, "task.reconcile");
  assert.equal(harness.calls.length, 0);
  await gate.decide(action.id, false);
  await harness.engine.dispatch(task.id);
  assert.equal((await harness.engine.getTask(task.id))?.operation?.action.id, "lost-create");
  assert.equal((await harness.engine.getTask(task.id))?.slotReserved, true);
  assert.equal(harness.calls.length, 0);
});

test("interrupt and resume require distinct approvals; interruptions do not release a slot on acknowledgement", async () => {
  const requests: string[] = [];
  const gate = {
    request: async (action: { id: string; kind: string }) => {
      requests.push(action.kind);
      return { approved: true as const, requestId: action.id };
    },
  };
  const { engine, calls, submit } = coordinatorHarness({ gate });
  const task = await submit();
  await engine.dispatch(task.id);
  await engine.interrupt(task.id);
  assert.equal((await engine.getTask(task.id))?.slotReserved, true);
  await engine.resume(task.id);
  assert.deepEqual(requests, ["agent.start", "agent.send", "agent.interrupt", "agent.resume"]);
  assert.deepEqual(calls.map((call) => call.method), ["create", "send", "interrupt", "resume"]);
});

test("unknown status, failed reads, and fast unobserved turns are not inferred complete", async () => {
  const { engine, state, submit } = coordinatorHarness({ gate: approveAll });
  const task = await submit();
  await engine.dispatch(task.id);
  for (const status of [{ state: "unknown" as const }, { state: "error" as const, message: "Failed" }, { state: "idle" as const }]) {
    state.status = status;
    const refreshed = await engine.refresh(task.id);
    assert.equal(refreshed.slotReserved, true);
    assert.equal(refreshed.status, "waiting-for-user");
  }
  state.failStatus = true;
  const refreshed = await engine.refresh(task.id);
  assert.equal(refreshed.slotReserved, true);
  assert.ok(!JSON.stringify(refreshed).includes("private upstream"));
});

test("stored tasks cannot bypass domain, allowlist, or exact approval response matching", async () => {
  const { engine, store, submit, calls } = coordinatorHarness({
    gate: { request: async () => ({ approved: true, requestId: "wrong-action" }) },
  });
  const task = await submit();
  await assert.rejects(() => engine.dispatch(task.id), /exact request/);
  assert.equal(calls.length, 0);
  await store.saveTask({ ...task, domain: "other" });
  assert.equal(await engine.getTask(task.id), undefined);
  await assert.rejects(() => engine.dispatch(task.id), /not found/);
  await store.saveTask({ ...task, adapterId: "another-agent" });
  await assert.rejects(() => engine.dispatch(task.id), /not allowed/);
});

test("a task edit cannot change inputs under an existing human approval", async () => {
  const store = new MemoryStateStore();
  const harness = coordinatorHarness({
    store,
    gate: {
      request: async (action) => {
        const task = (await store.listTasks())[0]!;
        await store.saveTask({ ...task, instructions: "Changed after the human saw the request" });
        return { approved: true, requestId: action.id };
      },
    },
  });
  const task = await harness.submit();
  await assert.rejects(() => harness.engine.dispatch(task.id), /exact authorized/);
  assert.equal(harness.calls.length, 0);
});

test("expired/denied requests can be requeued but an approved mutation is never replayed", async () => {
  let clock = fixedTime;
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => clock);
  const { engine, submit, calls } = coordinatorHarness({ store, gate, now: () => clock });
  const task = await submit();
  await engine.dispatch(task.id);
  const oldId = (await engine.getTask(task.id))!.operation!.action.id;
  clock = "2026-12-04T13:00:00.000Z";
  await engine.dispatch(task.id);
  assert.equal((await engine.getTask(task.id))?.status, "parked");
  await engine.retry(task.id);
  await engine.dispatch(task.id);
  assert.notEqual((await engine.getTask(task.id))?.operation?.action.id, oldId);
  assert.equal(calls.length, 0);
});

test("results are explicitly read from the session without creating another task or prompt", async () => {
  const { engine, submit, calls } = coordinatorHarness({ gate: approveAll });
  const task = await submit();
  await assert.rejects(() => engine.getMessages(task.id), /no known session/);
  await engine.dispatch(task.id);
  const results = await engine.getMessages(task.id);
  assert.equal(results.messages[0]?.text, "Fixture answer");
  assert.equal(calls.filter((call) => call.method === "send").length, 1);
});
