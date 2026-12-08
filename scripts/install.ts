/**
 * Provides the setup CLI for previewing component installation and applying an
 * exact plan after interactive human confirmation, without silently overwriting
 * files or merging client configuration.
 */

import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { applyInstallation, describeInstallation, planInstallation } from "../src/distribution/install.ts";
import type { InstallComponent } from "../src/distribution/install.ts";

try {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" }, apply: { type: "boolean" },
      upgrade: { type: "boolean" },
      layout: { type: "boolean" }, orchestrator: { type: "boolean" }, skill: { type: "boolean" },
      "herdr-home": { type: "string" }, "skill-root": { type: "string" },
      "config-path": { type: "string" }, "state-path": { type: "string" }, "mcp-output": { type: "string" },
      client: { type: "string" },
    },
  });
  if (values.help) {
    console.log(`Usage: herdr-orchestrator-setup [--upgrade] [--apply] [--layout] [--orchestrator] [--skill]
  [--herdr-home PATH] [--skill-root PATH] [--config-path PATH] [--state-path PATH] [--mcp-output PATH] [--client ID]
Default: preview all components. Component flags select only those components.
--apply writes the previewed plan after interactive human confirmation; without it nothing changes.
--upgrade backs up and replaces listed existing assets and MCP fragments, preserving config/state.
Without --upgrade, existing targets are never overwritten. Update the npm package separately for MCP/backend code.
Does not fetch dependencies, merge config, switch layouts, start services, or delete files.`);
  } else {
    const selected = (["layout", "orchestrator", "skill"] as const).filter((name) => values[name]) as InstallComponent[];
    const sourceRoot = new URL("../", import.meta.url);
    const root = existsSync(new URL("package.json", sourceRoot))
      ? sourceRoot : new URL("../../../", import.meta.url);
    const plan = await planInstallation({
      root: fileURLToPath(root),
      ...(values.upgrade ? { upgrade: true } : {}),
      ...(selected.length ? { components: selected } : {}),
      ...(values["herdr-home"] === undefined ? {} : { herdrHome: values["herdr-home"] }),
      ...(values["skill-root"] === undefined ? {} : { skillRoot: values["skill-root"] }),
      ...(values["config-path"] === undefined ? {} : { configPath: values["config-path"] }),
      ...(values["state-path"] === undefined ? {} : { statePath: values["state-path"] }),
      ...(values["mcp-output"] === undefined ? {} : { mcpOutput: values["mcp-output"] }),
      ...(values.client === undefined ? {} : { clientId: values.client }),
    });
    console.log(JSON.stringify(describeInstallation(plan), null, 2));
    if (values.apply) {
      if (plan.blockers.length) throw new Error("Resolve every listed blocker and preview again before applying.");
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Installation requires a human interactive terminal; piped approvals are refused.");
      const phrase = `${values.upgrade ? "upgrade" : "install"}:${plan.fingerprint.slice(0, 12)}`;
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        if (await terminal.question(`${values.upgrade ? "Back up and upgrade" : "Create"} only the listed targets? Type ${phrase}: `) !== phrase) throw new Error("Confirmation did not match; no files were installed.");
      } finally { terminal.close(); }
      await applyInstallation(plan);
      console.log(`${values.upgrade ? "Upgraded" : "Installed"} listed files. Review/merge the MCP fragment and validate the Herdr mods before enabling them.`);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Installation failed; inspect any partial outputs before retrying.");
  process.exitCode = 1;
}
