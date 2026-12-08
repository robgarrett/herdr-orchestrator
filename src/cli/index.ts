/**
 * Prints effective coordinator configuration and registered adapter capabilities
 * for diagnostics without creating sessions, terminals, or workspaces.
 */

import { parseArgs } from "node:util";
import { createAdapterRegistry } from "../adapters/index.ts";
import { loadOrchestratorConfig, validateConfigAdapters } from "../coordinator/config.ts";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h", default: false },
      json: { type: "boolean", default: false },
      config: { type: "string" },
    },
  });

  if (values.help) {
    console.log("Usage: npm start -- [--json] [--config PATH] [--help]");
    console.log("Inspect coordinator configuration and adapter capabilities. No sessions or processes are started.");
    return;
  }

  const registry = createAdapterRegistry();
  const loaded = await loadOrchestratorConfig(
    values.config === undefined ? {} : { path: values.config },
  );
  validateConfigAdapters(loaded.config, registry);
  const adapters = registry.list().map((adapter) => ({
    id: adapter.id,
    name: adapter.displayName,
    capabilities: adapter.capabilities(),
    allowed: loaded.config.allowedAdapters.includes(adapter.id),
  }));

  if (values.json) {
    console.log(JSON.stringify({
      stage: "development",
      configSource: loaded.path ?? "built-in defaults",
      config: loaded.config,
      adapters,
    }, null, 2));
    return;
  }

  console.log("Herdr Orchestrator — adapter capabilities\n");
  console.log(`Configuration: ${loaded.path ?? "built-in defaults"}`);
  console.log(`Default adapter: ${loaded.config.defaultAdapter}`);
  console.log(`Coordinator domain: ${loaded.config.coordinator.domain}; worker limit: ${loaded.config.coordinator.maxWorkingDelegates}`);
  console.log(`Task model overrides: ${loaded.config.allowModelOverrides ? "allowed" : "disabled"}\n`);
  for (const adapter of adapters) {
    const implemented = Object.values(adapter.capabilities).some(Boolean);
    console.log(`  ${adapter.name} (${adapter.id}): ${implemented ? "implemented; requires local runtime" : "not implemented"}; ${adapter.allowed ? "allowed" : "disabled"}`);
    const model = loaded.config.adapters[adapter.id]?.model;
    console.log(`    Model: ${model ? `${model.modelId}${model.variant ? ` (${model.variant})` : ""}` : "native default"}`);
  }
  console.log("\nNo agent sessions, terminal processes, or workspaces were created.");
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
