/**
 * Starts the stdio MCP host and its registered fleet watcher, wiring shutdown
 * to connection closure and signals while retaining durable coordinator state.
 */

import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createCoordinatorRuntime } from "../coordinator/runtime.ts";
import { createCoordinatorMcpServer } from "./server.ts";
import { runFleet } from "../fleet/runner.ts";

try {
  const { values } = parseArgs({
    options: { config: { type: "string" }, state: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log("Usage: node src/mcp/index.ts [--config PATH] [--state PATH]\nLocal stdio MCP tools with optional registered fleet watching. Native agent permissions remain authoritative.");
  } else {
    const runtime = await createCoordinatorRuntime({
      ...(values.config === undefined ? {} : { configPath: values.config }),
      ...(values.state === undefined ? {} : { statePath: values.state }),
    });
    const server = createCoordinatorMcpServer(runtime.engine, runtime);
    const controller = new AbortController();
    server.onclose = () => controller.abort();
    const shutdown = () => controller.abort();
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    await server.connect(new StdioServerTransport());
    try {
      await runFleet({
        tick: () => runtime.fleet.tick(), intervalMs: runtime.config.coordinator.watchIntervalMs,
        signal: controller.signal, onError: () => console.error("Fleet pass failed; inspect task/fleet state. No uncertain mutation was retried."),
      });
    } finally {
      process.removeListener("SIGINT", shutdown);
      process.removeListener("SIGTERM", shutdown);
      await server.close();
      runtime.store.close();
    }
  }
} catch {
  console.error("Could not start the coordinator MCP server. Check configuration and local state permissions.");
  process.exitCode = 1;
}
