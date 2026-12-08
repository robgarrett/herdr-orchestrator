/**
 * Tests MCP exposure of fleet and automatic lifecycle operations while keeping
 * human approvals, destructive removal, and policy changes outside the catalog.
 */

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
import { fakeViewer } from "../helpers/viewer.ts";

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

test("MCP registration, submission and viewer rebind carry verified ownership without accepting arbitrary overrides", async () => {
  const store = new MemoryStateStore();
  const gate = new DurableApprovalGate(store, () => fixedTime, "automatic");
  const fake = fakeViewer();
  const h = coordinatorHarness({ store, gate, viewer: fake.provider });
  const fleet = new FleetManager({
    engine: h.engine, store, approvals: gate, policy: new SessionPolicy(h.config, h.registry), domain: "default",
    parents: { bind: async (session, location) => {
      assert.equal(session.sessionId, "ses_main");
      assert.ok(location.parentAddress);
      return { parentAddress: location.parentAddress!, spaceId: "space-1", fingerprint: `${location.parentAddress}-fingerprint` };
    } },
  });
  const server = createCoordinatorMcpServer(h.engine, { fleet });
  const client = new Client({ name: "ownership-fixture", version: "1" });
  const [transport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(transport);
  const call = async (name: string, input: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: input });
    assert.ok(!result.isError, JSON.stringify(result));
    return JSON.parse((result.content as { text: string }[])[0]!.text);
  };
  try {
    await call("coordinator_fleet_register", { sessionId: "ses_main", directory: "/example", parentAddress: "tparent" });
    const brief = { directory: "/example", title: "Owned", brief: "Synthetic", worktree: false };
    const missing = await client.callTool({ name: "coordinator_submit", arguments: brief });
    assert.equal(missing.isError, true);
    const task = await call("coordinator_submit", { ...brief, coordinatorSessionId: "ses_main" }) as Task;
    assert.equal(task.owner?.presentation?.parentAddress, "tparent");
    await call("coordinator_dispatch", { taskId: task.id });
    const opened = await call("coordinator_viewer_open", { taskId: task.id }) as Task;
    assert.equal(opened.viewer?.plan.terminal.parentAddress, "tparent");
    const spoof = await client.callTool({ name: "coordinator_viewer_open", arguments: { taskId: task.id, parentAddress: "twrong" } });
    assert.equal(spoof.isError, true);
    const invalid = await client.callTool({ name: "coordinator_viewer_rebind", arguments: { taskId: task.id, adoptUnowned: "yes" } });
    assert.equal(invalid.isError, true);
    fake.state.found = undefined;
    await call("coordinator_viewer_refresh", { taskId: task.id });
    await call("coordinator_fleet_register", { sessionId: "ses_main", directory: "/example", parentAddress: "tnew" });
    const rebound = await call("coordinator_viewer_rebind", { taskId: task.id }) as Task;
    assert.equal(rebound.owner?.presentation?.parentAddress, "tnew");
    assert.deepEqual(rebound.session, opened.session);
    assert.equal(rebound.viewer, undefined);
    assert.equal(fake.state.opened, 1);
  } finally { await client.close(); await server.close(); }
});
