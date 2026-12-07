import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, parse, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { HERDR_FILES, MOD_NAMES, SHIPPED_MODS, exists, packageFile, sourceFiles, sha256 } from "./files.ts";
import { parseOrchestratorConfigText } from "../coordinator/config.ts";
import { createClientInstallationRegistry } from "./clients.ts";
import { DEFAULT_INTEGRATION_ID, DEFAULT_RUNTIME_DEPENDENCIES } from "../integrations/defaults.ts";
import type { IntegrationRegistry } from "../integrations/registry.ts";
import type { ClientConfigurationOptions } from "./client-types.ts";

export type InstallComponent = "layout" | "orchestrator" | "skill";
export interface InstallOptions {
  readonly root: string;
  readonly components?: readonly InstallComponent[];
  readonly herdrHome?: string;
  readonly skillRoot?: string;
  readonly configPath?: string;
  readonly statePath?: string;
  readonly mcpOutput?: string;
  /** Main-agent MCP client, independent of the configured worker adapter. */
  readonly clientId?: string;
  /** Trusted embedding API; the CLI uses the shipped integration registry. */
  readonly integrations?: IntegrationRegistry;
}

interface InstallFile {
  readonly path: string;
  readonly data: Buffer;
  readonly sha256: string;
}

export interface InstallPlan {
  readonly options: InstallOptions;
  readonly source: string;
  readonly components: readonly InstallComponent[];
  readonly directories: readonly string[];
  readonly files: readonly InstallFile[];
  readonly blockers: readonly string[];
  readonly notes: readonly string[];
  readonly configuration: {
    readonly node: string; readonly config: string; readonly state: string;
    readonly mcpFragment?: ReturnType<typeof mcpConfiguration>;
    readonly clientId: string;
  };
  readonly fingerprint: string;
}

export function mcpConfiguration(
  options: ClientConfigurationOptions,
  clientId = DEFAULT_INTEGRATION_ID,
  integrations?: IntegrationRegistry,
): Record<string, unknown> {
  return (integrations?.createClients() ?? createClientInstallationRegistry()).get(clientId).configuration(options);
}

function fingerprint(files: readonly InstallFile[], directories: readonly string[], components: readonly InstallComponent[]): string {
  return sha256(JSON.stringify({ directories, components, files: files.map((file) => ({ path: file.path, sha256: sha256(file.data) })) }));
}

async function targetBlockers(path: string): Promise<string[]> {
  const blockers: string[] = [];
  if (await exists(path)) blockers.push(`Destination already exists (no overwrite): ${path}`);
  let parent = dirname(path);
  while (parent !== parse(parent).root) {
    if (await exists(parent)) {
      const stat = await lstat(parent);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        blockers.push(`Destination ancestor must be a regular directory, not a symlink/file: ${parent}`);
        break;
      }
    }
    parent = dirname(parent);
  }
  return blockers;
}

/** Planning does not create destinations, install dependencies, start services, or run app commands. */
export async function planInstallation(options: InstallOptions): Promise<InstallPlan> {
  if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("Node.js 24 or newer is required.");
  const root = await realpath(options.root);
  const integrations = options.integrations;
  const clientId = options.clientId ?? DEFAULT_INTEGRATION_ID;
  const client = (integrations?.createClients() ?? createClientInstallationRegistry()).get(clientId);
  const home = homedir();
  const configHome = process.env.XDG_CONFIG_HOME || join(home, ".config");
  const stateHome = process.env.XDG_STATE_HOME || join(home, ".local/state");
  const herdrHome = resolve(options.herdrHome ?? process.env.HERDR_APP_HOME ?? join(configHome, "herdr-app"));
  const skillRoot = resolve(options.skillRoot ?? client.skillRoot(configHome));
  const config = resolve(options.configPath ?? join(configHome, "herdr-orchestrator/orchestrator.jsonc"));
  const state = resolve(options.statePath ?? join(stateHome, "herdr-orchestrator/state.sqlite"));
  const mcpOutput = resolve(options.mcpOutput ?? join(dirname(config), client.mcpFileName));
  const components = options.components ?? ["layout", "orchestrator", "skill"];
  if (components.length === 0 || new Set(components).size !== components.length
    || components.some((value) => !["layout", "orchestrator", "skill"].includes(value))) throw new Error("Invalid install components.");
  const files: InstallFile[] = [];
  const directories: string[] = [];
  const blockers: string[] = [];
  const notes = [
    "Keep this source checkout/extracted release at its current path; MCP commands reference it.",
    "No dependency installation, model work, layout switch, config merge, update, or deletion is performed.",
  ];
  const configuration = {
    node: process.execPath, config, state, clientId,
    ...(components.includes("orchestrator") ? {
      mcpFragment: mcpConfiguration({
        root, node: process.execPath, config, state, ...(components.includes("skill") ? { skillRoot } : {}),
      }, clientId, integrations),
    } : {}),
  };
  const add = (path: string, data: Buffer | string): void => {
    if (/[\x00-\x1f]/.test(path)) throw new Error("Install paths must not contain control characters.");
    const bytes = typeof data === "string" ? Buffer.from(data) : data;
    files.push({ path, data: bytes, sha256: sha256(bytes) });
  };
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const pkg = JSON.parse((await packageFile(root, "package.json")).data.toString("utf8")) as {
    version: string; dependencies: Record<string, string>;
  };
  if (components.includes("layout")) {
    directories.push(...MOD_NAMES.map((name) => join(herdrHome, "mods", name)));
    for (const path of HERDR_FILES) add(join(herdrHome, path.slice("herdr/".length)), (await packageFile(root, path)).data);
    add(join(herdrHome, "mods/orchestration-new-menu/installation.json"), json({
      schemaVersion: 1, node: process.execPath, config,
      coordinator: join(root, "bin/herdr-orchestrator.js"),
    }));
    for (const name of SHIPPED_MODS) {
      const path = join(herdrHome, "mods", name);
      if (!await exists(path) || !(await lstat(path)).isDirectory()) blockers.push(`Required shipped Herdr mod is missing: ${path}`);
    }
    notes.push("Existing layout/mod names cause a conflict, even when contents match. Use agent-guided renaming rather than overwriting.");
  }
  if (components.includes("orchestrator")) {
    const example = config.endsWith(".jsonc") ? "examples/orchestrator.jsonc" : "examples/orchestrator.json";
    const defaults = (await packageFile(root, example)).data;
    parseOrchestratorConfigText(defaults.toString("utf8"), config);
    add(config, defaults);
    add(mcpOutput, json(configuration.mcpFragment));
    add(join(dirname(config), "installation.json"), json({
      schemaVersion: 1, version: pkg.version, source: root, config, state, mcpFragment: mcpOutput, clientId,
    }));
    for (const name of ["@modelcontextprotocol/sdk", ...(integrations?.runtimeDependencies() ?? DEFAULT_RUNTIME_DEPENDENCIES)]) {
      try {
        let path = dirname(fileURLToPath(import.meta.resolve(name)));
        let matched = false;
        while (path !== parse(path).root) {
          try {
            const installed = JSON.parse(await readFile(join(path, "package.json"), "utf8")) as { name?: string; version?: string };
            if (installed.name === name) {
              matched = installed.version === pkg.dependencies[name];
              break;
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
          path = dirname(path);
        }
        if (!matched) throw new Error("Version mismatch.");
      } catch {
        blockers.push(`Runtime dependency ${name} is missing/mismatched. Review the package installation or run npm ci --ignore-scripts in the retained source before applying.`);
      }
    }
    notes.push(client.guidance(mcpOutput));
    notes.push("The private state database is created only when the MCP host/CLI is started, not by this installer.");
    if (await exists(state)) notes.push(`Existing state will be referenced, not overwritten: ${state}. Review it before enabling this MCP configuration.`);
  }
  if (components.includes("skill")) {
    const destination = join(skillRoot, "herdr-orchestrator");
    directories.push(destination);
    await packageFile(root, "skills/herdr-orchestrator/SKILL.md");
    for (const path of await sourceFiles(root, "skills/herdr-orchestrator", [".md"])) {
      add(join(destination, path.slice("skills/herdr-orchestrator/".length)), (await packageFile(root, path)).data);
    }
    add(join(destination, "installation.json"), json({
      schemaVersion: 1, source: root, config, state, node: process.execPath, clientId,
      coordinator: join(root, "bin/herdr-orchestrator.js"),
    }));
    if (!components.includes("orchestrator")) notes.push("Skill-only installation does not configure an MCP host; connect an existing one separately.");
  }
  if (new Set(files.map((file) => file.path)).size !== files.length
    || new Set(directories).size !== directories.length
    || files.some((file) => directories.some((dir) => dir === file.path || dir.startsWith(`${file.path}${sep}`))
      || files.some((other) => other !== file && other.path.startsWith(`${file.path}${sep}`)))
    || directories.some((dir) => directories.some((other) => dir !== other && other.startsWith(`${dir}${sep}`)))) {
    throw new Error("Install targets overlap.");
  }
  for (const directory of directories) blockers.push(...await targetBlockers(directory));
  for (const file of files) blockers.push(...await targetBlockers(file.path));
  return {
    options, source: root, components, directories, files,
    blockers: [...new Set(blockers)], notes, configuration,
    fingerprint: fingerprint(files, directories, components),
  };
}

export function describeInstallation(plan: InstallPlan) {
  return {
    source: plan.source, components: plan.components, fingerprint: plan.fingerprint,
    createDirectories: plan.directories,
    createFiles: plan.files.map((file) => ({ path: file.path, sha256: file.sha256 })),
    blockers: plan.blockers, notes: plan.notes,
    configuration: plan.configuration,
  };
}

/** Trusted application API; the CLI requires human terminal confirmation before calling it. */
export async function applyInstallation(plan: InstallPlan): Promise<void> {
  if (fingerprint(plan.files, plan.directories, plan.components) !== plan.fingerprint) throw new Error("Install plan contents changed.");
  const fresh = await planInstallation(plan.options);
  if (fresh.fingerprint !== plan.fingerprint) throw new Error("Install inputs changed; preview again.");
  if (fresh.blockers.length) throw new Error(`Install blocked:\n${fresh.blockers.join("\n")}`);
  // Never roll back by deleting files: partial installs remain for human inspection.
  for (const directory of plan.directories) {
    await mkdir(dirname(directory), { recursive: true, mode: 0o700 });
    await mkdir(directory, { mode: 0o700 });
  }
  for (const file of plan.files) {
    await mkdir(dirname(file.path), { recursive: true, mode: 0o700 });
    await writeFile(file.path, file.data, { flag: "wx", mode: 0o600 });
  }
}
