/**
 * Supplies OpenCode-specific MCP configuration and installation guidance.
 * Keeps the main client's settings separate from generic installation policy.
 */

import { join } from "node:path";
import type { ClientConfigurationOptions, ClientInstallation } from "../../distribution/client-types.ts";
import { localMcpCommand } from "../../distribution/mcp-command.ts";
import { OPENCODE_ID } from "./defaults.ts";

export function createOpenCodeMcpConfiguration(options: ClientConfigurationOptions) {
  return {
    $schema: "https://opencode.ai/config.json",
    mcp: { servers: { orchestrator: {
      type: "local", command: localMcpCommand(options),
      cwd: options.root, protocol: "legacy",
    } } },
    ...(options.skillRoot ? { skills: [options.skillRoot] } : {}),
  };
}

export const openCodeInstallation: ClientInstallation = {
  id: OPENCODE_ID, displayName: "OpenCode", mcpFileName: "opencode.mcp.json",
  skillRoot: (configHome) => join(configHome, "opencode/skills"),
  configuration: createOpenCodeMcpConfiguration,
  guidance: (output) => `Manually merge ${output} into the chosen OpenCode config, preserving unrelated settings. Do not replace an existing orchestrator server silently.`,
};
