/**
 * Exercises the operator CLI in separate processes with temporary state,
 * checking persisted requests and refusal of invalid configuration or piped approvals.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { SqliteStateStore } from "../../src/state/sqlite-store.ts";
import type { Task } from "../../src/coordinator/types.ts";

test("operator CLI persists submission/approval requests without agent work and rejects piped approvals", async () => {
  const directory = await mkdtemp(join(tmpdir(), "coordinator-cli-"));
  const config = join(directory, "orchestrator.json");
  await writeFile(config, JSON.stringify({ coordinator: { domain: "fixture", maxWorkingDelegates: 1, approvalMode: "manual" } }));
  const cli = resolve("src/cli/coordinator.ts");
  const exec = promisify(execFile);
  const run = (...args: string[]) => exec(process.execPath, [cli, ...args, "--config", config], { cwd: directory });
  const submitted = JSON.parse((await run("submit", "--directory", "/example", "--title", "CLI fixture", "--brief", "Synthetic brief")).stdout) as Task;
  assert.equal(submitted.domain, "fixture");
  const pending = JSON.parse((await run("dispatch", submitted.id)).stdout) as Task;
  assert.equal(pending.operation?.phase, "approval");
  assert.equal(pending.operation?.action.kind, "agent.start");
  const id = pending.operation!.action.id;
  await assert.rejects(() => run("approve", id), /interactive terminal/);
  await assert.rejects(() => run("deny", id), /interactive terminal/);
  await assert.rejects(() => run("approve", id, "--yes"), /Unknown option/);
  const approvals = JSON.parse((await run("approvals")).stdout) as { decision?: unknown }[];
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.decision, undefined);
  assert.equal((JSON.parse((await run("list")).stdout) as Task[])[0]?.id, submitted.id);
  const db = await SqliteStateStore.open(join(directory, ".orchestrator/state.sqlite"));
  try { assert.equal((await db.getTask(submitted.id))?.session, undefined); }
  finally { db.close(); }
});

test("operator CLI rejects unregistered adapter configuration without creating task state", async () => {
  const directory = await mkdtemp(join(tmpdir(), "coordinator-unknown-cli-"));
  const config = join(directory, "orchestrator.json");
  await writeFile(config, JSON.stringify({ allowedAdapters: ["opencode", "unknown-agent"] }));
  const exec = promisify(execFile);
  const cli = resolve("src/cli/coordinator.ts");
  const run = (...args: string[]) => exec(process.execPath, [cli, ...args, "--config", config], { cwd: directory });
  await assert.rejects(() => run("submit", "--directory", "/example", "--title", "Fixture", "--brief", "Synthetic brief", "--adapter", "unknown-agent"), /No adapter is registered/);
  await assert.rejects(() => stat(join(directory, ".orchestrator/state.sqlite")), { code: "ENOENT" });
});
