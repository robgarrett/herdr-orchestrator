/**
 * Tests persisted approval identity, immutable action inputs, and expiry checks,
 * keeping recorded human decisions bound to the exact requested mutation.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { DurableApprovalGate } from "../../src/coordinator/durable-approval.ts";
import { MemoryStateStore } from "../../src/state/memory-store.ts";
import { coordinatorHarness, fixedTime } from "../helpers/coordinator.ts";

test("durable decisions are bound to immutable action inputs and are not agent-supplied booleans", async () => {
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime);
  const { engine, submit } = coordinatorHarness({ store, gate });
  const task = await submit();
  await engine.dispatch(task.id);
  const action = (await engine.getTask(task.id))!.operation!.action;
  await assert.rejects(() => gate.request({ ...action, targets: ["/different"] }), /different inputs/);
  await gate.decide(action.id, true);
  await assert.rejects(() => gate.decide(action.id, false), /already has a decision/);
  assert.equal((await gate.request(action)).approved, true);
  await assert.rejects(() => gate.decide("missing", true), /not found/);
});

test("expired and stale approvals cannot be newly decided", async () => {
  let clock = fixedTime;
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => clock);
  const { engine, submit } = coordinatorHarness({ store, gate, now: () => clock });
  const task = await submit();
  await engine.dispatch(task.id);
  const action = (await engine.getTask(task.id))!.operation!.action;
  clock = "2026-12-04T13:00:00.000Z";
  await assert.rejects(() => gate.decide(action.id, true), /expired/);
  assert.equal((await gate.request(action)).approved, false);
  clock = fixedTime;
  await store.saveTask({ ...task, status: "parked" });
  await assert.rejects(() => gate.decide(action.id, true), /no longer actionable/);
});
