/**
 * Tests the coordinator MCP tool workflow and validation without providing an
 * agent-accessible mechanism to approve its own requested mutations.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCoordinatorMcpServer } from "../../src/mcp/server.ts";
import { DurableApprovalGate } from "../../src/coordinator/durable-approval.ts";
import { MemoryStateStore } from "../../src/state/memory-store.ts";
import type { Task } from "../../src/coordinator/types.ts";
import { coordinatorHarness, fixedTime } from "../helpers/coordinator.ts";
import { fakeViewer } from "../helpers/viewer.ts";

test("MCP task workflow is usable, but exposes no self-approval mechanism", async () => {
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime);
  const harness = coordinatorHarness({ store, gate });
  const server = createCoordinatorMcpServer(harness.engine);
  const client = new Client({ name: "coordinator-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const call = async (name: string, input: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: input });
    assert.ok(!result.isError, JSON.stringify(result));
    const content = result.content as { type: string; text: string }[];
    return JSON.parse(content[0]!.text) as unknown;
  };
  try {
    const tools = await client.listTools();
    assert.equal(tools.tools.some((tool) => /approve|deny|reject|answer|permission/.test(tool.name)), false);
    assert.ok(tools.tools.some((tool) => tool.name === "coordinator_reconcile"));
    const task = await call("coordinator_submit", {
      directory: "/example", title: "MCP fixture", brief: "Synthetic brief", worktree: false,
    }) as Task;
    await call("coordinator_dispatch", { taskId: task.id });
    assert.equal(harness.calls.length, 0);
    const spoof = await client.callTool({ name: "coordinator_dispatch", arguments: { taskId: task.id, approved: true } });
    assert.equal(spoof.isError, true);
    const approve = await client.callTool({ name: "coordinator_approve", arguments: { taskId: task.id } });
    assert.equal(approve.isError, true);
    assert.equal(harness.calls.length, 0);
    const pending = await call("coordinator_get", { taskId: task.id }) as Task;
    await gate.decide(pending.operation!.action.id, true); // Trusted operator outside MCP.
    await call("coordinator_tick");
    assert.deepEqual(harness.calls.map((call) => call.method), ["create"]);
    const created = await call("coordinator_get", { taskId: task.id }) as Task;
    await gate.decide(created.operation!.action.id, true);
    await call("coordinator_dispatch", { taskId: task.id });
    assert.equal(harness.calls.filter((call) => call.method === "send").length, 1);
    harness.state.status = { state: "blocked", reason: "permission", pendingRequests: [
      { category: "permission", summary: "Read a file", action: "read" },
    ] };
    await call("coordinator_refresh", { taskId: task.id });
    const blocked = await call("coordinator_get", { taskId: task.id }) as Task;
    assert.deepEqual(blocked.agentStatus, harness.state.status);
    assert.equal(blocked.slotReserved, true);
    assert.equal(harness.calls.filter((call) => call.method === "send").length, 1);
    harness.state.status = { state: "working" };
    await call("coordinator_refresh", { taskId: task.id });
    harness.state.status = { state: "idle" };
    await call("coordinator_tick");
    const results = await call("coordinator_results", { taskId: task.id }) as { messages: { text: string }[] };
    assert.equal(results.messages[0]?.text, "Fixture answer");
    const done = await call("coordinator_complete", { taskId: task.id }) as Task;
    assert.equal(done.status, "done");
    assert.equal((await call("coordinator_list") as Task[]).length, 1);
  } finally { await client.close(); await server.close(); }
});

test("MCP validates all inputs and redacts unexpected adapter errors", async () => {
  const harness = coordinatorHarness();
  const server = createCoordinatorMcpServer(harness.engine);
  const client = new Client({ name: "coordinator-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    for (const [name, input] of [
      ["coordinator_submit", { title: "Task", brief: "Brief", directory: "relative" }],
      ["coordinator_submit", { title: "Task", brief: "Brief", directory: "/example", model: { modelId: "" } }],
      ["coordinator_submit", { title: "Task", brief: "Brief", directory: "/example", adapterId: "another-agent" }],
      ["coordinator_list", { approved: true }],
      ["coordinator_get", { taskId: 1 }],
      ["coordinator_results", { taskId: "task", limit: 501 }],
      ["coordinator_results", { taskId: "task", cursor: "" }],
    ] as const) {
      const result = await client.callTool({ name, arguments: input });
      assert.equal(result.isError, true);
    }
    assert.equal(harness.calls.length, 0);
    const task = await harness.submit();
    await harness.store.saveTask({
      ...task, session: { adapterId: "opencode", sessionId: "native", directory: "/example" },
    });
    harness.registry.get("opencode").getMessages = async () => { throw new Error("private provider token"); };
    const error = await client.callTool({ name: "coordinator_results", arguments: { taskId: task.id } });
    assert.equal(error.isError, true);
    assert.ok(!JSON.stringify(error).includes("private provider token"));
  } finally { await client.close(); await server.close(); }
});

test("MCP viewers require their own operator approval and reject self-approval arguments", async () => {
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime);
  const fake = fakeViewer();
  const h = coordinatorHarness({ store, gate, viewer: fake.provider });
  const queued = await h.submit();
  await store.saveTask({
    ...queued, status: "review", slotReserved: false, promptDelivered: true,
    session: { adapterId: "opencode", sessionId: "existing", directory: "/example" },
  });
  const server = createCoordinatorMcpServer(h.engine);
  const client = new Client({ name: "viewer-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const pending = await client.callTool({
      name: "coordinator_viewer_open", arguments: { taskId: queued.id, spaceId: "space-1" },
    });
    assert.ok(!pending.isError);
    assert.equal(fake.state.opened, 0);
    const task = JSON.parse((pending.content as { text: string }[])[0]!.text) as Task;
    assert.equal(task.viewer?.action.kind, "terminal.open");
    const spoof = await client.callTool({
      name: "coordinator_viewer_open", arguments: { taskId: queued.id, approved: true },
    });
    assert.equal(spoof.isError, true);
    await gate.decide(task.viewer!.action.id, true); // Human operator boundary, not an MCP endpoint.
    const opened = await client.callTool({ name: "coordinator_viewer_open", arguments: { taskId: queued.id } });
    assert.ok(!opened.isError);
    assert.equal(fake.state.opened, 1);
    fake.state.found = undefined;
    const refreshed = await client.callTool({ name: "coordinator_viewer_refresh", arguments: { taskId: queued.id } });
    const closed = JSON.parse((refreshed.content as { text: string }[])[0]!.text) as Task;
    assert.equal(closed.viewer?.phase, "closed");
    assert.equal(closed.status, "review");
    assert.equal(closed.slotReserved, false);
    assert.equal(h.calls.length, 0);
  } finally { await client.close(); await server.close(); }
});
