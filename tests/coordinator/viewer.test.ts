/**
 * Tests viewer approval, launch claims, rebinding, and uncertain-launch recovery
 * while ensuring presentation does not alter worker execution or capacity.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { DurableApprovalGate } from "../../src/coordinator/durable-approval.ts";
import { MemoryStateStore } from "../../src/state/memory-store.ts";
import type { Task } from "../../src/coordinator/types.ts";
import { coordinatorHarness, fixedTime, approveAll } from "../helpers/coordinator.ts";
import { fakeViewer } from "../helpers/viewer.ts";

async function existing(h: ReturnType<typeof coordinatorHarness>, status: "review" | "working" | "done" = "review") {
  const task = await h.submit();
  const snapshot: Task = {
    ...task, status, slotReserved: status === "working",
    session: { adapterId: "opencode", sessionId: "existing", directory: "/example", connectionId: "server" },
    promptDelivered: true, observedWorking: true,
  };
  await h.store.saveTask(snapshot);
  return snapshot;
}

function execution(task: Task) {
  const { viewer: _viewer, terminalId: _terminalId, viewerIssue: _viewerIssue, updatedAt: _updated, ...rest } = task;
  return rest;
}

test("viewer opening requires independent terminal.open approval and never changes execution or reserves a worker slot", async () => {
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime);
  const fake = fakeViewer();
  const h = coordinatorHarness({ store, gate, viewer: fake.provider });
  const task = await existing(h);
  const pending = await h.engine.openViewer(task.id, { spaceId: "space-1", parentAddress: "tparent" });
  assert.equal(pending.viewer?.phase, "approval");
  assert.equal(pending.viewer?.action.kind, "terminal.open");
  assert.deepEqual(execution(pending), execution(task));
  assert.equal(fake.state.opened, 0);
  assert.equal(h.calls.length, 0);
  await gate.decide(pending.viewer!.action.id, true);
  const opened = await h.engine.openViewer(task.id);
  assert.equal(opened.viewer?.phase, "open");
  assert.equal(opened.terminalId, "tv1");
  assert.deepEqual(execution(opened), execution(task));
  await h.engine.openViewer(task.id);
  assert.equal(fake.state.opened, 1);
  assert.equal(h.calls.length, 0);
});

test("interactive presentation opens by default after dispatch without creating or sending twice", async () => {
  const fake = fakeViewer();
  const provider = {
    ...fake.provider,
    mode: "interactive" as const,
    async prepare(...args: Parameters<typeof fake.provider.prepare>) {
      return { ...await fake.provider.prepare(...args), mode: "interactive" as const };
    },
  };
  const h = coordinatorHarness({ gate: approveAll, viewer: provider });
  const task = await h.submit();
  await h.engine.dispatch(task.id);
  const result = await h.engine.getTask(task.id);
  assert.equal(result?.viewer?.phase, "open");
  assert.equal(result?.viewer?.action.details?.readOnly, false);
  assert.equal(fake.state.opened, 1);
  assert.deepEqual(h.calls.map((call) => call.method), ["create", "send"]);
});

test("read-only-only providers open a labeled read-only presentation after dispatch", async () => {
  const fake = fakeViewer();
  const h = coordinatorHarness({ gate: approveAll, viewer: fake.provider });
  const task = await h.submit();
  await h.engine.dispatch(task.id);
  const opened = await h.engine.openViewer(task.id);
  assert.equal(opened.viewer?.action.details?.readOnly, true);
  assert.equal(fake.state.opened, 1);
});

test("denied and expired viewer approvals leave running work and slot reservations unchanged", async () => {
  let clock = fixedTime;
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => clock);
  const fake = fakeViewer();
  const h = coordinatorHarness({ store, gate, viewer: fake.provider, now: () => clock });
  const task = await existing(h, "working");
  const pending = await h.engine.openViewer(task.id, { spaceId: "space-1" });
  await gate.decide(pending.viewer!.action.id, false);
  const denied = await h.engine.openViewer(task.id);
  assert.equal(denied.viewer?.phase, "denied");
  assert.deepEqual(execution(denied), execution(task));
  await h.engine.openViewer(task.id, { spaceId: "space-1" });
  clock = "2026-12-04T13:00:00Z";
  const expired = await h.engine.openViewer(task.id);
  assert.equal(expired.viewer?.phase, "denied");
  assert.deepEqual(execution(expired), execution(task));
  assert.equal(fake.state.opened, 0);
});

test("closed viewers can be explicitly reopened with a fresh approval, never another worker session", async () => {
  const fake = fakeViewer();
  const h = coordinatorHarness({ gate: approveAll, viewer: fake.provider });
  const task = await existing(h, "done");
  const opened = await h.engine.openViewer(task.id, { spaceId: "space-1" });
  fake.state.found = undefined; // Human closes only the viewer.
  const closed = await h.engine.refreshViewer(task.id);
  assert.equal(closed.viewer?.phase, "closed");
  assert.deepEqual(execution(closed), execution(task));
  const reopened = await h.engine.openViewer(task.id, { spaceId: "space-1" });
  assert.notEqual(reopened.viewer?.action.id, opened.viewer?.action.id);
  assert.notEqual(reopened.viewer?.plan.id, opened.viewer?.plan.id);
  assert.equal(reopened.status, "done");
  assert.equal(fake.state.opened, 2);
  assert.equal(h.calls.length, 0);
});

test("lost launch acknowledgement is recoverable by label without retrying terminal creation", async () => {
  const fake = fakeViewer();
  fake.state.failOpen = true;
  const h = coordinatorHarness({ gate: approveAll, viewer: fake.provider });
  const task = await existing(h);
  const failed = await h.engine.openViewer(task.id, { spaceId: "space-1" });
  assert.equal(failed.viewer?.phase, "uncertain");
  assert.ok(!failed.viewer.issue?.includes("private"));
  await h.engine.openViewer(task.id, { spaceId: "space-1" });
  assert.equal(fake.state.opened, 1);
  const found = await h.engine.refreshViewer(task.id);
  assert.equal(found.viewer?.phase, "open");
  assert.deepEqual(execution(found), execution(task));
  assert.equal(h.calls.length, 0);
});

test("an unverified viewer does not become closed or silently retry opening", async () => {
  const fake = fakeViewer();
  fake.state.failOpen = true;
  const h = coordinatorHarness({ gate: approveAll, viewer: fake.provider });
  const task = await existing(h);
  await h.engine.openViewer(task.id, { spaceId: "space-1" });
  fake.state.found = undefined;
  assert.equal((await h.engine.refreshViewer(task.id)).viewer?.phase, "uncertain");
  await h.engine.openViewer(task.id, { spaceId: "space-1" });
  assert.equal(fake.state.opened, 1);
});

test("simultaneous viewer requests claim a single terminal launch", async () => {
  const fake = fakeViewer();
  let entered!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { entered = resolve; });
  fake.state.barrier = () => new Promise<void>((resolve) => { release = resolve; entered(); });
  const h = coordinatorHarness({ gate: approveAll, viewer: fake.provider });
  const task = await existing(h);
  const first = h.engine.openViewer(task.id, { spaceId: "space-1" });
  await ready;
  assert.equal((await h.engine.openViewer(task.id, { spaceId: "space-1" })).viewer?.phase, "opening");
  release();
  await first;
  assert.equal(fake.state.opened, 1);
  assert.equal(h.calls.length, 0);
});

test("rebinding a task never silently retargets a still-live viewer", async () => {
  const fake = fakeViewer();
  const h = coordinatorHarness({ gate: approveAll, viewer: fake.provider });
  const task = await existing(h);
  const opened = await h.engine.openViewer(task.id, { spaceId: "space-1" });
  await h.store.saveTask({ ...opened, session: { ...opened.session!, sessionId: "rebound" } });
  const stale = await h.engine.refreshViewer(task.id);
  assert.equal(stale.viewer?.phase, "uncertain");
  await h.engine.openViewer(task.id, { spaceId: "space-1" });
  assert.equal(fake.state.opened, 1);
  fake.state.found = undefined;
  assert.equal((await h.engine.refreshViewer(task.id)).viewer?.phase, "closed");
  const fresh = await h.engine.openViewer(task.id, { spaceId: "space-1" });
  assert.equal(fresh.viewer?.plan.session.sessionId, "rebound");
  assert.equal(fake.state.opened, 2);
  assert.equal(h.calls.length, 0);
});

test("missing sessions/providers and changed approval targets fail before any terminal opens", async () => {
  const h = coordinatorHarness();
  const task = await h.submit();
  await assert.rejects(() => h.engine.openViewer(task.id, { spaceId: "space-1" }), /existing task session/);
  await h.store.saveTask({ ...task, session: { adapterId: "opencode", sessionId: "existing", directory: "/example" } });
  await assert.rejects(() => h.engine.openViewer(task.id, { spaceId: "space-1" }), /No optional viewer/);
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime);
  const fake = fakeViewer();
  const enabled = coordinatorHarness({ store, gate, viewer: fake.provider });
  const saved = await existing(enabled);
  const pending = await enabled.engine.openViewer(saved.id, { spaceId: "space-1" });
  await gate.decide(pending.viewer!.action.id, true);
  await assert.rejects(() => enabled.engine.openViewer(saved.id, { spaceId: "space-2" }), /differs from.*pending approval/);
  await store.saveTask({
    ...pending, session: { ...pending.session!, sessionId: "different" },
  });
  await assert.rejects(() => enabled.engine.openViewer(saved.id), /inputs changed/);
  assert.equal(fake.state.opened, 0);
});
