/**
 * Builds the local stdio MCP argument array from explicit installation paths,
 * keeping process launch configuration independent of the chosen MCP client.
 */

import { isAbsolute, join } from "node:path";
import type { ClientConfigurationOptions } from "./client-types.ts";

/** The orchestrator's stdio launch command is independent of its MCP client. */
export function localMcpCommand(options: ClientConfigurationOptions): string[] {
  for (const path of [options.root, options.node, options.config, options.state, ...(options.skillRoot ? [options.skillRoot] : [])]) {
    if (!isAbsolute(path) || /[\x00-\x1f]/.test(path)) throw new Error("MCP configuration requires absolute local paths without controls.");
  }
  return [options.node, join(options.root, "bin/herdr-orchestrator-mcp.js"), "--config", options.config, "--state", options.state];
}
