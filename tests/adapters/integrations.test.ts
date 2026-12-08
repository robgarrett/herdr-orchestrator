/**
 * Tests product integration composition across adapters, client installation,
 * and presentation providers using synthetic extensions rather than live agents.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { IntegrationRegistry } from "../../src/integrations/registry.ts";
import { ParentContextRegistry } from "../../src/herdr/presentation-registry.ts";
import { FixtureAdapter } from "../helpers/adapters.ts";
import { FakeViewerTransport, fakeViewer, fixtureOwner } from "../helpers/viewer.ts";
import { mcpConfiguration } from "../../src/distribution/install.ts";
import { localMcpCommand } from "../../src/distribution/mcp-command.ts";
import { renderSessionViewer, statusReport } from "../../src/herdr/viewer-renderer.ts";
import type { AgentAdapter, AgentSession } from "../../src/adapters/types.ts";
import type { CoordinatorOwner } from "../../src/coordinator/ownership.ts";

test("integration composition registers future products, clients and viewers independently", async () => {
  const integrations = new IntegrationRegistry();
  const adapter = new FixtureAdapter("fixture", "Fixture");
  const viewer = { ...fakeViewer().provider, adapterId: "fixture" };
  integrations.register({
    id: "fixture", createAdapter: () => adapter, createViewer: () => viewer,
    client: {
      id: "fixture", displayName: "Fixture", mcpFileName: "fixture.mcp.json",
      skillRoot: (home) => `${home}/fixture/skills`,
      configuration: (options) => ({ fixtureServers: { orchestrator: localMcpCommand(options) } }),
      guidance: (path) => `Merge ${path} using Fixture's format.`,
    },
  });
  assert.equal(integrations.createAdapters().get("fixture"), adapter);
  const presentation = integrations.createPresentation(new FakeViewerTransport(), () => adapter);
  assert.equal(presentation.viewers.get("fixture"), viewer);
  assert.equal(presentation.viewers.get("opencode"), undefined);
  const configuration = mcpConfiguration({
    root: "/source", node: "/node", config: "/config", state: "/state",
  }, "fixture", integrations);
  assert.ok(configuration.fixtureServers);
  assert.equal(configuration.mcp, undefined);
  assert.throws(() => mcpConfiguration({
    root: "/source", node: "/node", config: "/config", state: "/state",
  }, "missing", integrations), /No client installation/);
  await assert.rejects(() => presentation.parents.bind(
    { adapterId: "fixture", sessionId: "main", directory: "/example" }, {},
  ), /Parent needs rebinding/);
});

test("parent verification routes by main product, validates native authority and rejects stale bindings", async () => {
  const main: AgentSession = { adapterId: "fixture", sessionId: "main", directory: "/example", connectionId: "fixture-server" };
  let attached = main;
  let fingerprint = fixtureOwner.presentation!.fingerprint;
  const adapter = { ...new FixtureAdapter("fixture", "Fixture"), attachSession: async () => attached } as unknown as AgentAdapter;
  const parents = new ParentContextRegistry((session) => {
    assert.equal(session.adapterId, "fixture");
    return adapter;
  });
  parents.register("fixture", { bind: async () => ({ ...fixtureOwner.presentation!, fingerprint }) });
  const owner: CoordinatorOwner = { ...fixtureOwner, session: main };
  await parents.verifyOwner(owner);
  fingerprint = "changed";
  await assert.rejects(() => parents.verifyOwner(owner), /Parent needs rebinding/);
  fingerprint = fixtureOwner.presentation!.fingerprint;
  attached = { ...main, connectionId: "wrong-server" };
  await assert.rejects(() => parents.verifyOwner(owner), /Parent needs rebinding/);
  assert.throws(() => parents.register("fixture", { bind: async () => fixtureOwner.presentation! }), /duplicate/);
});

test("integration registries reject duplicate and mismatched adapter/viewer identities", () => {
  const integrations = new IntegrationRegistry();
  const adapter = new FixtureAdapter("fixture", "Fixture");
  integrations.register({ id: "fixture", createAdapter: () => adapter, createViewer: () => fakeViewer().provider });
  assert.throws(() => integrations.register({ id: "fixture", createAdapter: () => adapter }), /duplicate/);
  assert.throws(() => integrations.createPresentation(new FakeViewerTransport(), () => adapter), /Viewer identity/);
  const mismatched = new IntegrationRegistry();
  mismatched.register({ id: "another", createAdapter: () => adapter });
  assert.throws(() => mismatched.createAdapters(), /Adapter identity/);
});

test("shared renderer emits the worker product identity without OpenCode assumptions", async () => {
  let output = "";
  await renderSessionViewer({
    session: { adapterId: "fixture", sessionId: "native-main", directory: "/example" },
    title: "Fixture task", displayName: "Fixture", signal: new AbortController().signal,
    write: (text) => { output += text; },
    reader: {
      getMessages: async () => ({ messages: [] }),
      getStatus: async () => ({ state: "idle" }),
      async *watch() {},
    },
  });
  assert.match(output, /Read-only Fixture viewer/);
  assert.match(output, /:app=fixture:/);
  assert.ok(!output.includes("OpenCode"));
  assert.throws(() => statusReport({ state: "idle" }, "Title", "forged:state=idle"), /Invalid viewer app/);
});
