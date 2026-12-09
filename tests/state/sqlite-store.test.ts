/**
 * Tests SQLite persistence, transaction isolation, restart behavior, and
 * cross-process claims alongside refusal of unsafe or incompatible databases.
 */

import assert from "node:assert/strict";
import { mkdtemp, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { SqliteStateStore } from "../../src/state/sqlite-store.ts";
import { MemoryStateStore } from "../../src/state/memory-store.ts";
import type { StateTransaction } from "../../src/state/types.ts";
import { DurableApprovalGate } from "../../src/coordinator/durable-approval.ts";
import { approveAll, coordinatorHarness, fixedTime } from "../helpers/coordinator.ts";
import { fakeViewer } from "../helpers/viewer.ts";

async function location() {
  return join(await mkdtemp(join(tmpdir(), "coordinator-state-")), "private", "state.sqlite");
}

test("SQLite state persists tasks and exact approval decisions across reopen with private file mode", async () => {
  const path = await location();
  const first = await SqliteStateStore.open(path);
  const gate = new DurableApprovalGate(first, () => fixedTime);
  const { engine, submit } = coordinatorHarness({ store: first, gate });
  const task = await submit();
  await engine.dispatch(task.id);
  const action = (await engine.getTask(task.id))!.operation!.action;
  await gate.decide(action.id, true);
  first.close();
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const second = await SqliteStateStore.open(path);
  try {
    assert.equal((await second.getTask(task.id))?.operation?.action.id, action.id);
    const records = await new DurableApprovalGate(second, () => fixedTime).list();
    assert.equal(records[0]?.decision?.approved, true);
    assert.deepEqual(records[0]?.action, action);
  } finally { second.close(); }
});

test("native pending-request summaries survive task refresh and SQLite restart", async () => {
  const path = await location();
  const first = await SqliteStateStore.open(path);
  const h = coordinatorHarness({ store: first, gate: approveAll });
  const task = await h.submit();
  await h.engine.dispatch(task.id);
  h.state.status = { state: "blocked", reason: "question", pendingRequests: [
    { category: "question", summary: "Native question or form requires an answer" },
  ] };
  await h.engine.refresh(task.id);
  first.close();
  const second = await SqliteStateStore.open(path);
  try {
    const restored = await second.getTask(task.id);
    assert.deepEqual(restored?.agentStatus, h.state.status);
    assert.equal(restored?.slotReserved, true);
  } finally { second.close(); }
});

test("transactions roll back tasks and approvals together and cannot escape their lifetime", async () => {
  const sqlite = await SqliteStateStore.open(await location());
  try {
    for (const store of [sqlite, new MemoryStateStore()]) {
      let escaped!: StateTransaction;
      await assert.rejects(() => store.transaction((tx) => {
        escaped = tx;
        tx.saveApproval({
          action: { id: "rollback", kind: "agent.start", targets: ["/example"], summary: "Fixture" },
          createdAt: fixedTime,
        });
        throw new Error("Abort transaction");
      }), /Abort/);
      assert.equal((await store.transaction((tx) => tx.listApprovals())).length, 0);
      assert.throws(() => escaped.listApprovals(), /no longer active/);
      await assert.rejects(() => store.transaction(async (tx) => {
        tx.saveApproval({
          action: { id: "async", kind: "agent.start", targets: [], summary: "Invalid async callback" },
          createdAt: fixedTime,
        });
      }), /must be synchronous/);
      assert.equal((await store.transaction((tx) => tx.listApprovals())).length, 0);
    }
  } finally { sqlite.close(); }
});

test("viewer plans and approvals survive a host restart without creating another worker session", async () => {
  const path = await location();
  const first = await SqliteStateStore.open(path);
  const fake = fakeViewer();
  const gate = new DurableApprovalGate(first, () => fixedTime);
  const h = coordinatorHarness({ store: first, gate, viewer: fake.provider });
  const queued = await h.submit();
  await first.saveTask({
    ...queued, status: "review", slotReserved: false, promptDelivered: true,
    session: { adapterId: "opencode", sessionId: "existing", directory: "/example" },
  });
  const pending = await h.engine.openViewer(queued.id, { spaceId: "space-1" });
  await gate.decide(pending.viewer!.action.id, true);
  first.close();
  const second = await SqliteStateStore.open(path);
  try {
    const resumed = coordinatorHarness({
      store: second, gate: new DurableApprovalGate(second, () => fixedTime), viewer: fake.provider,
    });
    const opened = await resumed.engine.openViewer(queued.id);
    assert.equal(opened.viewer?.plan.id, pending.viewer?.plan.id);
    assert.equal(opened.viewer?.phase, "open");
    assert.equal(opened.status, "review");
    assert.equal(opened.slotReserved, false);
    assert.equal(fake.state.opened, 1);
    assert.equal(resumed.calls.length, 0);
    await resumed.engine.openViewer(queued.id);
    assert.equal(fake.state.opened, 1);
  } finally { second.close(); }
});

test("independent SQLite connections atomically reserve capacity and claim dispatches", async () => {
  const path = await location();
  const first = await SqliteStateStore.open(path);
  const second = await SqliteStateStore.open(path);
  try {
    const a = coordinatorHarness({ store: first, gate: approveAll, limit: 1 });
    const b = coordinatorHarness({ store: second, gate: approveAll, limit: 1 });
    const task = await a.submit();
    await Promise.all([a.engine.dispatch(task.id), b.engine.dispatch(task.id)]);
    const combined = [...a.calls, ...b.calls];
    assert.equal(combined.filter((call) => call.method === "create").length, 1);
    assert.equal(combined.filter((call) => call.method === "send").length, 1);
    const other = await b.submit("Other");
    await assert.rejects(() => b.engine.dispatch(other.id), /limit reached/);
  } finally { first.close(); second.close(); }
});

test("a restart preserves an executing claim and never recreates/resends it", async () => {
  const path = await location();
  const first = await SqliteStateStore.open(path);
  const a = coordinatorHarness({ store: first, gate: approveAll, limit: 1 });
  const task = await a.submit();
  await first.saveTask({
    ...task, slotReserved: true, status: "working",
    operation: {
      phase: "executing",
      action: { id: "crash-window", kind: "agent.start", targets: ["/example"], summary: "Synthetic process crash" },
    },
  });
  first.close();
  const second = await SqliteStateStore.open(path);
  try {
    const b = coordinatorHarness({ store: second, gate: approveAll, limit: 1 });
    await b.engine.tick();
    await b.engine.dispatch(task.id);
    assert.equal(b.calls.length, 0);
    assert.equal((await b.engine.getTask(task.id))?.operation?.phase, "executing");
    const other = await b.submit("Other");
    await assert.rejects(() => b.engine.dispatch(other.id), /limit reached/);
    await assert.rejects(() => b.engine.requestReconciliation(task.id), /native session ID/);
  } finally { second.close(); }
});

test("separate processes cannot exceed the shared worker reservation limit", async () => {
  const path = await location();
  const store = await SqliteStateStore.open(path);
  const fixture = coordinatorHarness({ store, gate: approveAll, limit: 1 });
  const tasks = [await fixture.submit("First"), await fixture.submit("Second")];
  store.close();
  const run = promisify(execFile);
  const output = await Promise.all(tasks.map((task) => run(
    process.execPath, [resolve("tests/fixtures/coordinator/dispatch.ts"), path, task.id],
  )));
  const results = output.map((result) => JSON.parse(result.stdout) as { calls: { method: string }[]; error?: string });
  assert.equal(results.flatMap((result) => result.calls).filter((call) => call.method === "create").length, 1);
  assert.equal(results.flatMap((result) => result.calls).filter((call) => call.method === "send").length, 1);
  assert.ok(results.some((result) => result.error?.includes("limit reached")));
  const verify = await SqliteStateStore.open(path);
  try { assert.equal((await verify.listTasks()).filter((task) => task.slotReserved).length, 1); }
  finally { verify.close(); }
});

test("unrelated/newer databases and symlink targets are refused without dropping data", async () => {
  const path = await location();
  const initial = await SqliteStateStore.open(path);
  initial.close();
  const db = new DatabaseSync(path);
  db.exec("PRAGMA user_version = 999;");
  db.close();
  await assert.rejects(() => SqliteStateStore.open(path), /schema version/);
  const inspect = new DatabaseSync(path);
  assert.equal((inspect.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 999);
  inspect.close();
  const link = `${path}.link`;
  await symlink(path, link);
  await assert.rejects(() => SqliteStateStore.open(link), /non-symlink/);
  const unrelatedPath = `${path}.unrelated`;
  const unrelated = new DatabaseSync(unrelatedPath);
  unrelated.exec("CREATE TABLE user_work (value TEXT); INSERT INTO user_work VALUES ('preserved');");
  unrelated.close();
  await assert.rejects(() => SqliteStateStore.open(unrelatedPath), /unrelated/);
  const verify = new DatabaseSync(unrelatedPath);
  assert.equal((verify.prepare("SELECT value FROM user_work").get() as { value: string }).value, "preserved");
  assert.equal(verify.prepare("SELECT name FROM sqlite_master WHERE name = 'tasks'").get(), undefined);
  verify.close();
});
