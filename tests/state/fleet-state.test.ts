/**
 * Tests additive SQLite migration and durable fleet outbox records across
 * independent connections while preserving existing tasks and approvals.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteStateStore } from "../../src/state/sqlite-store.ts";
import { coordinatorHarness, fixedTime } from "../helpers/coordinator.ts";
import type { FleetRecord } from "../../src/fleet/types.ts";
import { fixtureOwner } from "../helpers/viewer.ts";

test("schema-1 migration preserves tasks/approvals and persists fleet outbox across independent connections", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "orchestrator-fleet-state-")), "state.sqlite");
  const task = await coordinatorHarness().submit();
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE tasks (id TEXT PRIMARY KEY, record TEXT NOT NULL); CREATE TABLE approvals (id TEXT PRIMARY KEY, record TEXT NOT NULL); PRAGMA user_version = 1;");
  old.prepare("INSERT INTO tasks VALUES (?, ?)").run(task.id, JSON.stringify(task));
  const approval = {
    action: { id: "old", kind: "agent.start", summary: "Existing request", targets: ["/example"] },
    createdAt: fixedTime,
  };
  old.prepare("INSERT INTO approvals VALUES (?, ?)").run("old", JSON.stringify(approval));
  old.close();
  const store = await SqliteStateStore.open(path);
  const other = await SqliteStateStore.open(path);
  const fleet: FleetRecord = {
    domain: "default", enabled: true,
    target: { adapterId: "opencode", sessionId: "main", directory: "/example", connectionId: "fixture" },
    observed: { [task.id]: "review" }, pending: ["buffered"],
    wake: { id: "wake", text: "Fixture notice", phase: "sending", ownerPid: 12345 },
  };
  try {
    assert.deepEqual(await store.getTask(task.id), task);
    assert.deepEqual(await store.transaction((tx) => tx.getApproval("old")), approval);
    await store.transaction((tx) => tx.saveFleet(fleet));
    assert.deepEqual(await other.transaction((tx) => tx.getFleet("default")), fleet);
  } finally { store.close(); other.close(); }
  const reopened = await SqliteStateStore.open(path);
  try {
    assert.deepEqual(await reopened.transaction((tx) => tx.getFleet("default")), fleet);
    await assert.rejects(() => reopened.transaction((tx) => {
      tx.saveFleet({ ...fleet, enabled: false });
      throw new Error("Rollback");
    }), /Rollback/);
    assert.equal((await reopened.transaction((tx) => tx.getFleet("default")))?.enabled, true);
  } finally { reopened.close(); }
});

test("coordinator ownership and viewer binding snapshots survive SQLite reopen without a schema rewrite", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "orchestrator-owner-state-")), "state.sqlite");
  const task = await coordinatorHarness().submit();
  const owned = { ...task, owner: fixtureOwner };
  const first = await SqliteStateStore.open(path);
  await first.transaction((tx) => {
    tx.saveTask(owned);
    tx.saveFleet({
      domain: "default", target: fixtureOwner.session, owner: fixtureOwner,
      enabled: false, observed: {}, pending: [],
    });
  });
  first.close();
  const second = await SqliteStateStore.open(path);
  try {
    assert.deepEqual((await second.getTask(task.id))?.owner, fixtureOwner);
    assert.deepEqual((await second.transaction((tx) => tx.getFleet("default")))?.owner, fixtureOwner);
    const changed = { ...fixtureOwner, presentation: { ...fixtureOwner.presentation!, parentAddress: "tnew" } };
    await second.transaction((tx) => {
      const fleet = tx.getFleet("default")!;
      tx.saveFleet({ ...fleet, owner: changed });
    });
    assert.equal((await second.getTask(task.id))?.owner?.presentation?.parentAddress, "tparent");
  } finally { second.close(); }
});
