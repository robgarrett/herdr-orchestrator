/**
 * Exercises the real stdio MCP entry point in a child process, checking protocol
 * initialization, tool discovery, and persistence without native model calls.
 */

import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Task } from "../../src/coordinator/types.ts";
import { SqliteStateStore } from "../../src/state/sqlite-store.ts";

test("real stdio MCP entrypoint initializes, lists tools, and persists pending work without model calls", async () => {
  const directory = await mkdtemp(join(tmpdir(), "coordinator-mcp-"));
  const config = join(directory, "orchestrator.json");
  await writeFile(config, JSON.stringify({ coordinator: { approvalMode: "manual" } }));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("src/mcp/index.ts"), "--config", config],
    cwd: directory, stderr: "pipe",
  });
  const client = new Client({ name: "stdio-fixture", version: "1" });
  await client.connect(transport);
  try {
    assert.ok((await client.listTools()).tools.some((tool) => tool.name === "coordinator_submit"));
    const submitted = await client.callTool({
      name: "coordinator_submit",
      arguments: { directory: "/example", title: "Stdio fixture", brief: "Synthetic brief; no model work.", worktree: false },
    });
    const task = JSON.parse((submitted.content as { text: string }[])[0]!.text) as Task;
    const dispatched = await client.callTool({ name: "coordinator_dispatch", arguments: { taskId: task.id } });
    assert.ok(!dispatched.isError);
    const result = JSON.parse((dispatched.content as { text: string }[])[0]!.text) as Task;
    assert.equal(result.operation?.phase, "approval");
    assert.equal(result.session, undefined);
    const db = await SqliteStateStore.open(join(directory, ".orchestrator/state.sqlite"));
    try {
      const stored = await db.getTask(task.id);
      assert.equal(stored?.operation?.action.id, result.operation?.action.id);
      assert.equal(stored?.promptDelivered, undefined);
    } finally { db.close(); }
  } finally { await client.close(); }
});
