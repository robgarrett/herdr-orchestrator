/**
 * Tests adapter allowlists, model-selection precedence, and saved-session routing
 * independently of agent execution or approval decisions.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdapterRegistry } from "../../src/adapters/index.ts";
import { parseOrchestratorConfig } from "../../src/coordinator/config.ts";
import { SessionPolicy } from "../../src/coordinator/session-policy.ts";
import { FixtureAdapter } from "../helpers/adapters.ts";

test("resolves task override, selected-adapter default, then native default", () => {
  const registry = createAdapterRegistry();
  registry.register(new FixtureAdapter("example-agent", "Example agent"));
  const policy = new SessionPolicy(parseOrchestratorConfig({
    allowedAdapters: ["opencode", "example-agent"],
    adapters: { opencode: { model: { modelId: "fixture/default", variant: "high" } } },
  }), registry);
  const request = { directory: "/example", title: "Task", instructions: "Project instructions" };
  const configured = policy.resolveCreate(request);
  assert.equal(configured.adapter, registry.get("opencode"));
  assert.deepEqual(configured.options, {
    ...request, model: { modelId: "fixture/default", variant: "high" },
  });
  assert.deepEqual(policy.resolveCreate({
    ...request, model: { modelId: "fixture/override" },
  }).options.model, { modelId: "fixture/override" });
  const native = policy.resolveCreate({ ...request, adapterId: "example-agent" });
  assert.equal(native.adapter, registry.get("example-agent"));
  assert.deepEqual(native.options, request);
  assert.equal("adapterId" in native.options, false);
  assert.equal("model" in native.options, false);
});

test("disabled adapter and model overrides are rejected before any adapter I/O", () => {
  const policy = new SessionPolicy(parseOrchestratorConfig({
    allowModelOverrides: false,
    adapters: { opencode: { model: { modelId: "fixture/default" } } },
  }), createAdapterRegistry());
  for (const adapterId of ["example-agent", "unknown", ""]) {
    assert.throws(() => policy.resolveCreate({ directory: "/example", adapterId }), /not allowed/);
  }
  assert.throws(() => policy.resolveCreate({
    directory: "/example", model: { modelId: "fixture/override" },
  }), /overrides are disabled/);
  assert.deepEqual(policy.resolveCreate({ directory: "/example" }).options.model, { modelId: "fixture/default" });
});

test("validates overrides without interpreting provider-specific IDs", () => {
  const policy = new SessionPolicy(parseOrchestratorConfig({}), createAdapterRegistry());
  assert.throws(() => policy.resolveCreate({
    directory: "/example", model: { modelId: "" },
  }), /modelId/);
  assert.equal(policy.resolveCreate({
    directory: "/example", model: { modelId: "provider/path/model", variant: "native-variant" },
  }).options.model?.modelId, "provider/path/model");
});

test("existing sessions route by owner, are restricted by allowlist, and retain their handle", () => {
  const registry = createAdapterRegistry();
  registry.register(new FixtureAdapter("example-agent", "Example agent"));
  const policy = new SessionPolicy(parseOrchestratorConfig({
    allowedAdapters: ["opencode", "example-agent"],
  }), registry);
  const session = { adapterId: "example-agent", sessionId: "existing", directory: "/example" };
  assert.equal(policy.resolveSession(session), registry.get("example-agent"));
  assert.deepEqual(session, { adapterId: "example-agent", sessionId: "existing", directory: "/example" });
  const restricted = new SessionPolicy(parseOrchestratorConfig({}), registry);
  assert.throws(() => restricted.resolveSession(session), /not allowed/);
});

test("a registered extension can be explicitly enabled with its own native model default", () => {
  const registry = createAdapterRegistry();
  registry.register(new FixtureAdapter("example-agent", "Example agent"));
  const policy = new SessionPolicy(parseOrchestratorConfig({
    allowedAdapters: ["opencode", "example-agent"],
    adapters: { "example-agent": { model: { modelId: "native-model", variant: "high" } } },
  }), registry);
  const request = policy.resolveCreate({ adapterId: "example-agent", directory: "/example" });
  assert.equal(request.adapter, registry.get("example-agent"));
  assert.deepEqual(request.options.model, { modelId: "native-model", variant: "high" });
  assert.equal(policy.resolveCreate({ directory: "/example" }).adapter.id, "opencode");
});
