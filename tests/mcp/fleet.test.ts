import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCoordinatorMcpServer } from "../../src/mcp/server.ts";
import { MemoryStateStore } from "../../src/state/memory-store.ts";
import { DurableApprovalGate } from "../../src/coordinator/durable-approval.ts";
import { FleetManager } from "../../src/fleet/manager.ts";
import { SessionPolicy } from "../../src/coordinator/session-policy.ts";
import { coordinatorHarness, fixedTime } from "../helpers/coordinator.ts";
import type { Task } from "../../src/coordinator/types.ts";

test("MCP exposes automatic lifecycle and fleet tools without approval/delete/policy-changing endpoints", async () => {
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime, "automatic");
  const h = coordinatorHarness({ store, gate });
  const fleet = new FleetManager({
    engine: h.engine, store, approvals: gate, policy: new SessionPolicy(h.config, h.registry), domain: "default",
  });
  const server = createCoordinatorMcpServer(h.engine, { fleet });
  const client = new Client({ name: "fleet-fixture", version: "1" });
  const [transport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(transport);
  const call = async (name: string, input: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: input });
    assert.ok(!result.isError, JSON.stringify(result));
    return JSON.parse((result.content as { text: string }[])[0]!.text);
  };
  try {
    const tools = (await client.listTools()).tools;
    for (const name of ["coordinator_send", "coordinator_stop", "coordinator_fleet_register", "coordinator_fleet_status", "coordinator_fleet_pause", "coordinator_sweep_preview"]) {
      assert.ok(tools.some((tool) => tool.name === name));
    }
    assert.ok(!tools.some((tool) => /approve|delete|force|sweep_apply|set_policy/.test(tool.name)));
    const task = await call("coordinator_submit", { directory: "/example", title: "Fixture", brief: "Synthetic", worktree: false }) as Task;
    await call("coordinator_dispatch", { taskId: task.id });
    assert.deepEqual(h.calls.map((entry) => entry.method), ["create", "send"]);
    await call("coordinator_fleet_register", { sessionId: "main", directory: "/example" });
    assert.equal((await call("coordinator_fleet_status")).enabled, true);
    assert.equal((await call("coordinator_fleet_pause")).enabled, false);
    const spoof = await client.callTool({ name: "coordinator_send", arguments: { taskId: task.id, brief: "Next", approved: true } });
    assert.equal(spoof.isError, true);
  } finally { await client.close(); await server.close(); }
});
