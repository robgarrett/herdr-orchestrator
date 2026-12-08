/**
 * Provides the preview-first uninstall CLI with explicit human confirmation
 * before deleting local deployment files, leaving npm and agent settings alone.
 */

import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { applyUninstallation, describeUninstallation, planUninstallation } from "../src/distribution/uninstall.ts";

try {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" }, apply: { type: "boolean" },
      layout: { type: "boolean" }, orchestrator: { type: "boolean" },
      "herdr-home": { type: "string" }, "config-path": { type: "string" },
      "state-path": { type: "string" }, "mcp-output": { type: "string" }, client: { type: "string" },
    },
  });
  if (values.help) {
    console.log(`Usage: herdr-orchestrator-uninstall [--apply] [--layout] [--orchestrator]
  [--herdr-home PATH] [--config-path PATH] [--state-path PATH] [--mcp-output PATH] [--client ID]
Default: preview removal of custom mods, layout, orchestrator config, state database/sidecars, and setup metadata.
Component flags select only those components. Reuse original installation path flags.
--apply permanently deletes the listed targets after interactive human confirmation; no --yes.
Stop MCP/orchestrator processes and select another Herdr layout before applying.
Keeps the npm package and skills. Manually remove MCP references from agent configs.
Optional manual package removal: npm uninstall -g @robgarrett/herdr-orchestrator`);
  } else {
    const components = (["layout", "orchestrator"] as const).filter((component) => values[component]);
    const sourceRoot = new URL("../", import.meta.url);
    const root = existsSync(new URL("package.json", sourceRoot))
      ? sourceRoot : new URL("../../../", import.meta.url);
    const plan = await planUninstallation({
      root: fileURLToPath(root),
      ...(components.length ? { components } : {}),
      ...(values["herdr-home"] === undefined ? {} : { herdrHome: values["herdr-home"] }),
      ...(values["config-path"] === undefined ? {} : { configPath: values["config-path"] }),
      ...(values["state-path"] === undefined ? {} : { statePath: values["state-path"] }),
      ...(values["mcp-output"] === undefined ? {} : { mcpOutput: values["mcp-output"] }),
      ...(values.client === undefined ? {} : { clientId: values.client }),
    });
    console.log(JSON.stringify(describeUninstallation(plan), null, 2));
    if (values.apply) {
      if (plan.blockers.length) throw new Error("Resolve every listed blocker and preview again before applying.");
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Uninstallation requires a human interactive terminal; piped approvals are refused.");
      if (!plan.targets.length) {
        console.log("No matching installed files to remove.");
      } else {
        const phrase = `uninstall:${plan.fingerprint.slice(0, 12)}`;
        const terminal = createInterface({ input: process.stdin, output: process.stdout });
        try {
          if (await terminal.question(`Permanently delete only the listed targets? Type ${phrase}: `) !== phrase) {
            throw new Error("Confirmation did not match; nothing was removed.");
          }
        } finally { terminal.close(); }
        await applyUninstallation(plan);
        console.log("Removed listed deployment files. The npm package and skills remain installed.");
      }
      console.log(plan.notes.join("\n"));
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Uninstallation failed; inspect any remaining files before retrying.");
  process.exitCode = 1;
}
