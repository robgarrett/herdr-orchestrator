/**
 * Tests configuration defaults, file parsing, and strict setting validation so
 * unsupported or malformed inputs cannot silently become effective policy.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { createAdapterRegistry } from "../../src/adapters/index.ts";
import { ScaffoldAdapter } from "../../src/adapters/scaffold-adapter.ts";
import { loadOrchestratorConfig, parseOrchestratorConfig, parseOrchestratorConfigText, validateConfigAdapters } from "../../src/coordinator/config.ts";

test("built-in configuration restricts workers to OpenCode without imposing a model", () => {
  const config = parseOrchestratorConfig({});
  assert.deepEqual(config, {
    defaultAdapter: "opencode", allowedAdapters: ["opencode"],
    allowModelOverrides: true, adapters: {},
    coordinator: { domain: "default", maxWorkingDelegates: 2, approvalMode: "automatic", watchIntervalMs: 2000 },
  });
  validateConfigAdapters(config, createAdapterRegistry());
});

test("preserves product-native model IDs and variants and freezes parsed configuration", () => {
  const input = {
    defaultAdapter: "example-agent", allowedAdapters: ["example-agent", "opencode"],
    adapters: {
      "example-agent": { model: { modelId: "native-model", variant: "high" } },
      opencode: { model: { modelId: "provider/vendor/native-model" } },
    },
  };
  const config = parseOrchestratorConfig(input);
  input.allowedAdapters.push("another-agent");
  input.adapters["example-agent"].model.modelId = "changed";
  assert.deepEqual(config.adapters["example-agent"]?.model, { modelId: "native-model", variant: "high" });
  assert.deepEqual(config.allowedAdapters, ["example-agent", "opencode"]);
  assert.ok(Object.isFrozen(config));
  assert.ok(Object.isFrozen(config.adapters["example-agent"]?.model));
});

test("rejects malformed settings, typos, and contradictory adapter policy", () => {
  const invalid: unknown[] = [
    null, [], "config", { typo: true }, { defaultAdapter: null },
    { defaultAdapter: "" }, { defaultAdapter: " opencode " },
    { defaultAdapter: "example-agent" }, { allowedAdapters: [] }, { allowedAdapters: null },
    { allowedAdapters: "opencode" }, { allowedAdapters: ["opencode", "opencode"] },
    { allowedAdapters: ["opencode", 1] }, { allowModelOverrides: "false" },
    { allowModelOverrides: null }, { adapters: [] }, { adapters: null },
    { adapters: { opencode: null } }, { adapters: { opencode: { modle: {} } } },
    { adapters: { opencode: { model: {} } } },
    { adapters: { opencode: { model: { modelId: " " } } } },
    { adapters: { opencode: { model: { modelId: "native", variant: "" } } } },
    { adapters: { opencode: { model: { modelId: "native", secret: "hidden" } } } },
    { coordinator: null }, { coordinator: { typo: true } },
    { coordinator: { domain: "" } }, { coordinator: { maxWorkingDelegates: 0 } },
    { coordinator: { maxWorkingDelegates: 1.5 } }, { coordinator: { maxWorkingDelegates: "2" } },
  ];
  for (const value of invalid) {
    assert.throws(() => parseOrchestratorConfig(value));
  }
});

test("unknown adapters and unavailable allowed adapters fail instead of falling back", () => {
  const registry = createAdapterRegistry();
  assert.throws(() => validateConfigAdapters(parseOrchestratorConfig({
    defaultAdapter: "unknown", allowedAdapters: ["unknown"],
  }), registry), /No adapter/);
  assert.throws(() => validateConfigAdapters(parseOrchestratorConfig({
    adapters: { typo: {} },
  }), registry), /No adapter/);
  registry.register(new ScaffoldAdapter("unavailable", "Unavailable"));
  assert.throws(() => validateConfigAdapters(parseOrchestratorConfig({
    allowedAdapters: ["opencode", "unavailable"],
  }), registry), /does not implement/);
});

test("project discovery is optional but explicit files must exist; invalid files never become defaults", async () => {
  const directory = await mkdtemp(join(tmpdir(), "orchestrator-config-"));
  const absent = await loadOrchestratorConfig({ directory });
  assert.equal(absent.path, undefined);
  assert.equal(absent.config.defaultAdapter, "opencode");
  await assert.rejects(() => loadOrchestratorConfig({ directory, path: "missing.json" }), /Cannot read/);
  const path = join(directory, "orchestrator.json");
  await writeFile(path, JSON.stringify({ allowModelOverrides: false }));
  const loaded = await loadOrchestratorConfig({ directory });
  assert.equal(loaded.path, path);
  assert.equal(loaded.config.allowModelOverrides, false);
  const customPath = join(directory, "custom.json");
  await writeFile(customPath, "{}");
  assert.equal((await loadOrchestratorConfig({ directory, path: "custom.json" })).path, customPath);
  await writeFile(path, '{"private-secret":');
  await assert.rejects(() => loadOrchestratorConfig({ directory }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /Invalid JSON/);
    assert.ok(!error.message.includes("private-secret"));
    return true;
  });
  await writeFile(path, '{"allowModelOverrides":"no"}');
  await assert.rejects(() => loadOrchestratorConfig({ directory }), /boolean/);
});

test("CLI inspects effective settings and fails closed for invalid explicit configuration", async () => {
  const run = promisify(execFile);
  const cli = resolve("src/cli/index.ts");
  const directory = await mkdtemp(join(tmpdir(), "orchestrator-cli-"));
  const path = join(directory, "config.json");
  await writeFile(path, JSON.stringify({
    allowModelOverrides: false,
    adapters: { opencode: { model: { modelId: "fixture/model", variant: "high" } } },
  }));
  const { stdout } = await run(process.execPath, [cli, "--json", "--config", path], { cwd: directory });
  const output = JSON.parse(stdout);
  assert.equal(output.configSource, path);
  assert.equal(output.config.adapters.opencode.model.modelId, "fixture/model");
  assert.equal(output.config.allowModelOverrides, false);
  assert.deepEqual(output.adapters.map((adapter: { id: string }) => adapter.id), ["opencode", "dummy"]);
  assert.equal(output.adapters[0].allowed, true);
  assert.equal(output.adapters[1].allowed, false);
  await assert.rejects(() => run(process.execPath, [cli, "--config", join(directory, "missing.json")]));
  const native = await run(process.execPath, [cli, "--json"], { cwd: directory });
  assert.equal(JSON.parse(native.stdout).configSource, "built-in defaults");
  const help = await run(process.execPath, [cli, "--help", "--config", "missing.json"], { cwd: directory });
  assert.match(help.stdout, /--config PATH/);
});

test("JSONC accepts comments and trailing commas without altering strings or relaxing schema validation", () => {
  const source = `{
    // Worker defaults
    "adapters": { "opencode": {
      /* Native provider IDs are opaque strings. */
      "model": {
        "modelId": "provider/https://example/*literal*/",
        "variant": "quoted\\"//literal",
      },
    }, },
    "allowedAdapters": ["opencode", /* trailing comment */],
  }`;
  assert.deepEqual(parseOrchestratorConfigText(source, "config.jsonc").adapters.opencode?.model, {
    modelId: "provider/https://example/*literal*/", variant: 'quoted"//literal',
  });
  assert.throws(() => parseOrchestratorConfigText(source, "config.json"), /Invalid JSON/);
  assert.throws(() => parseOrchestratorConfigText('{"typo": true /* comment */}', "config.jsonc"), /unsupported/);
  for (const malformed of ['{/* unfinished', '{"x": "unterminated}', '{"allowedAdapters": [,]}', '{"allowedAdapters": ["opencode",,]}']) {
    assert.throws(() => parseOrchestratorConfigText(malformed, "config.jsonc"), /Invalid JSON/);
  }
  assert.throws(() => parseOrchestratorConfigText('{"private-secret": /* incomplete', "config.jsonc"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.ok(!error.message.includes("private-secret"));
    return true;
  });
});

test("discovery prefers JSONC, fails closed if invalid, and explicit JSON remains selectable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "orchestrator-jsonc-"));
  await writeFile(join(directory, "orchestrator.json"), '{"allowModelOverrides": false}');
  const path = join(directory, "orchestrator.jsonc");
  await writeFile(path, '{ // Commented config\n "allowModelOverrides": true, }');
  const loaded = await loadOrchestratorConfig({ directory });
  assert.equal(loaded.path, path);
  assert.equal(loaded.config.allowModelOverrides, true);
  assert.equal((await loadOrchestratorConfig({ directory, path: "orchestrator.json" })).config.allowModelOverrides, false);
  await writeFile(path, "{ invalid");
  await assert.rejects(() => loadOrchestratorConfig({ directory }), /Invalid JSON/);
});
