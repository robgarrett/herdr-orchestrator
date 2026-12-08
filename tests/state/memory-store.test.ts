/**
 * Tests in-memory task persistence and record filtering used by coordinator
 * tests without relying on a filesystem-backed database.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Task } from "../../src/coordinator/types.ts";
import { MemoryStateStore } from "../../src/state/memory-store.ts";

function task(id = "task-1", domain = "example"): Task {
  return {
    id,
    domain,
    title: "Example task",
    brief: "Scaffold fixture; do not execute.",
    adapterId: "opencode",
    directory: "/example",
    status: "queued",
    createdAt: "2026-12-03T00:00:00Z",
    updatedAt: "2026-12-03T00:00:00Z",
  };
}

test("saves, retrieves, updates, and filters task records", async () => {
  const store = new MemoryStateStore();
  assert.equal(await store.getTask("missing"), undefined);
  assert.deepEqual(await store.listTasks(), []);
  await store.saveTask(task());
  await store.saveTask(task("task-2", "another-domain"));
  assert.deepEqual(await store.getTask("task-1"), task());
  assert.equal((await store.listTasks()).length, 2);
  assert.deepEqual(await store.listTasks("example"), [task()]);
  await store.saveTask({ ...task(), status: "review" });
  assert.equal((await store.getTask("task-1"))?.status, "review");
});

test("does not expose stored records to mutation through inputs or results", async () => {
  const store = new MemoryStateStore();
  const original = { ...task(), title: "Original" };
  await store.saveTask(original);
  original.title = "Changed after saving";
  const result = await store.getTask(original.id);
  assert.equal(result?.title, "Original");
  assert.ok(result);
  Object.assign(result, { title: "Changed after reading" });
  const listed = await store.listTasks();
  assert.ok(listed[0]);
  Object.assign(listed[0], { title: "Changed through the list" });
  assert.equal((await store.getTask(original.id))?.title, "Original");
});

test("a new memory store starts empty; it is not persistent storage", async () => {
  const first = new MemoryStateStore();
  await first.saveTask(task());
  assert.deepEqual(await new MemoryStateStore().listTasks(), []);
});
