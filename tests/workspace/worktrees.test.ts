/**
 * Tests owned Git worktree creation and cleanup guards in temporary repositories,
 * including engine ordering and preservation of dirty, ignored, or unmerged work.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, writeFile, mkdir, symlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { GitWorktrees, runGit } from "../../src/workspace/git-worktrees.ts";
import type { SweepInspection } from "../../src/workspace/git-worktrees.ts";
import { FleetSweep } from "../../src/workspace/sweep.ts";
import { coordinatorHarness, fixedTime } from "../helpers/coordinator.ts";
import { DurableApprovalGate } from "../../src/coordinator/durable-approval.ts";
import { SessionPolicy } from "../../src/coordinator/session-policy.ts";
import { CoordinatorEngine } from "../../src/coordinator/engine.ts";

async function repository() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orchestrator-worktrees-")));
  await runGit(root, ["init", "-b", "main"]);
  await writeFile(join(root, "README.md"), "Original project\n");
  await writeFile(join(root, ".gitignore"), ".orchestrator/\n*.private\n");
  await runGit(root, ["add", "README.md", ".gitignore"]);
  await runGit(root, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "Fixture baseline"]);
  return root;
}

test("plans are read-only and create a fresh owned isolated branch/worktree without changing the main checkout", async () => {
  const root = await repository();
  const manager = new GitWorktrees();
  const before = await runGit(root, ["rev-parse", "HEAD"]);
  const plan = await manager.plan(root, randomUUID());
  assert.equal(plan.phase, "planned");
  await manager.create(plan);
  assert.equal(await readFile(join(plan.path, "README.md"), "utf8"), "Original project\n");
  assert.equal(await runGit(root, ["rev-parse", "HEAD"]), before);
  const inspection = await manager.inspect({ ...plan, phase: "ready" });
  assert.deepEqual(inspection.blockers, []);
  assert.deepEqual(inspection.removes, [plan.path, `refs/heads/${plan.branch}`]);
  await assert.rejects(() => manager.create(plan), /destination exists/);
  // No cleanup here: these are isolated scratch fixtures, never a deletion authorization.
});

test("sweep previews protect dirty, untracked, ignored and unmerged work", async () => {
  const root = await repository();
  const manager = new GitWorktrees();
  const plan = await manager.plan(root, randomUUID());
  await manager.create(plan);
  const ready = { ...plan, phase: "ready" as const };
  await writeFile(join(plan.path, "README.md"), "Worker changes\n");
  await writeFile(join(plan.path, "keep.private"), "Ignored fixture, not a real secret\n");
  assert.match((await manager.inspect(ready)).blockers.join(" "), /ignored files/);
  await runGit(plan.path, ["add", "README.md"]);
  await runGit(plan.path, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "Unmerged work"]);
  const unmerged = await manager.inspect(ready);
  assert.match(unmerged.blockers.join(" "), /not reachable/);
  assert.match(unmerged.blockers.join(" "), /ignored files/);
});

test("symlink managed directories are refused without traversing or overwriting them", async () => {
  const root = await repository();
  const outside = await realpath(await mkdtemp(join(tmpdir(), "orchestrator-outside-")));
  await symlink(outside, join(root, ".orchestrator"));
  await assert.rejects(() => new GitWorktrees().plan(root, randomUUID()), /symlinks/);
});

test("engine creates the managed worktree before session creation and initial send", async () => {
  const root = await repository();
  const h = coordinatorHarness();
  const gate = new DurableApprovalGate(h.store, () => fixedTime, "automatic");
  const engine = new CoordinatorEngine({
    store: h.store, policy: new SessionPolicy(h.config, h.registry), coordinator: h.config.coordinator,
    approvals: gate,
  });
  const task = await engine.submit({ directory: root, title: "Isolated", brief: "Synthetic only", worktree: true });
  assert.ok(task.directory.includes(".orchestrator/worktrees"));
  assert.equal(h.calls.length, 0);
  await engine.dispatch(task.id);
  assert.equal((await engine.getTask(task.id))?.worktree?.phase, "ready");
  assert.equal(h.calls.find((call) => call.method === "create")?.options?.directory, task.directory);
  assert.deepEqual(h.calls.map((call) => call.method), ["create", "send"]);
  assert.deepEqual((await gate.list()).map((record) => record.action.kind), ["workspace.create", "agent.start", "agent.send"]);
});

test("human sweep API rechecks done/idle/viewer safety and changed content; destructive commands are simulated only", async () => {
  const root = await repository();
  const h = coordinatorHarness();
  let removed = 0;
  class InspectableWorktrees extends GitWorktrees {
    override async remove(_inspection: SweepInspection) { removed++; } // Never delete fixture files.
  }
  const manager = new InspectableWorktrees();
  const worktree = await manager.plan(root, randomUUID());
  await manager.create(worktree);
  const task = await h.submit();
  await h.store.saveTask({
    ...task, status: "done", directory: worktree.path, slotReserved: false,
    worktree: { ...worktree, phase: "ready" },
    session: { adapterId: "opencode", sessionId: "fixture", directory: worktree.path },
  });
  const sweep = new FleetSweep({ store: h.store, policy: new SessionPolicy(h.config, h.registry), workspaces: manager, domain: "default" });
  const approved = await sweep.inspect(task.id);
  assert.deepEqual(approved.blockers, []);
  h.state.status = { state: "working" };
  await assert.rejects(() => sweep.apply(approved), /changed|blockers/);
  assert.equal(removed, 0);
  h.state.status = { state: "idle" };
  await sweep.apply(approved);
  assert.equal(removed, 1);
  assert.equal((await h.engine.getTask(task.id))?.worktree?.phase, "removed");
  await mkdir(join(root, "still-here"));
  assert.equal(await readFile(join(worktree.path, "README.md"), "utf8"), "Original project\n");
});
