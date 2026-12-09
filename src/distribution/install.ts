/**
 * Plans and applies component-based installation and explicitly selected upgrades of
 * Herdr assets, configuration, and skills. Preserves existing runtime settings
 * and state during upgrades without merging unrelated client settings.
 */

import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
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
  readonly upgrade?: boolean;
  readonly noBackup?: boolean;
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
  readonly previous?: { readonly sha256: string; readonly backup?: string };
}

export interface InstallPlan {
  readonly options: InstallOptions;
  readonly source: string;
  readonly components: readonly InstallComponent[];
  readonly directories: readonly string[];
  readonly files: readonly InstallFile[];
  readonly blockers: readonly string[];
  readonly notes: readonly string[];
  readonly preservedFiles: readonly string[];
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

function fingerprint(files: readonly InstallFile[], directories: readonly string[], components: readonly InstallComponent[], options: InstallOptions): string {
  return sha256(JSON.stringify({ directories, components, upgrade: options.upgrade === true, noBackup: options.noBackup === true, files: files.map((file) => ({
    path: file.path, sha256: sha256(file.data), previous: file.previous,
  })) }));
}

export async function targetBlockers(path: string, allowExisting?: "file" | "directory"): Promise<string[]> {
  const blockers: string[] = [];
  if (await exists(path)) {
    const stat = await lstat(path);
    if (!allowExisting) blockers.push(`Destination already exists (no overwrite): ${path}`);
    else if (stat.isSymbolicLink() || !(allowExisting === "file" ? stat.isFile() : stat.isDirectory())) {
      blockers.push(`Destination must be a regular ${allowExisting}, not a symlink or another type: ${path}`);
    }
  }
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

export function installationPaths(options: InstallOptions) {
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
  return { clientId, client, herdrHome, skillRoot, config, state, mcpOutput };
}

/** Planning does not create destinations, install dependencies, start services, or run app commands. */
export async function planInstallation(options: InstallOptions): Promise<InstallPlan> {
  if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("Node.js 24 or newer is required.");
  if (options.noBackup && !options.upgrade) throw new Error("--no-backup requires --upgrade.");
  const root = await realpath(options.root);
  const integrations = options.integrations;
  const { clientId, client, herdrHome, skillRoot, config, state, mcpOutput } = installationPaths(options);
  const components = options.components ?? ["layout", "orchestrator", "skill"];
  if (components.length === 0 || new Set(components).size !== components.length
    || components.some((value) => !["layout", "orchestrator", "skill"].includes(value))) throw new Error("Invalid install components.");
  let files: InstallFile[] = [];
  const directories: string[] = [];
  const blockers: string[] = [];
  const preservedFiles: string[] = [];
  const notes = [
    "Keep this source checkout/extracted release at its current path; MCP commands reference it.",
    "No dependency installation, model work, layout switch, config merge, or deletion is performed.",
  ];
  if (options.upgrade) {
    notes.push(options.noBackup
      ? "Upgrade replaces listed package-owned files WITHOUT backups; replaced contents cannot be restored by setup. Unlisted files are retained."
      : "Upgrade replaces only listed package-owned files, with adjacent numbered .herdr-backup copies. Unlisted files are retained.");
    notes.push("Existing orchestrator settings and state are preserved. Update the npm package separately for new MCP/backend code, then restart its host.");
  }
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
    if (!options.upgrade) notes.push("Existing layout/mod names cause a conflict, even when contents match. Use agent-guided renaming rather than overwriting.");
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
    || files.some((file) => file.path === state || state.startsWith(`${file.path}${sep}`) || file.path.startsWith(`${state}${sep}`))
    || directories.some((dir) => dir === state || dir.startsWith(`${state}${sep}`))
    || new Set(directories).size !== directories.length
    || files.some((file) => directories.some((dir) => dir === file.path || dir.startsWith(`${file.path}${sep}`))
      || files.some((other) => other !== file && other.path.startsWith(`${file.path}${sep}`)))
    || directories.some((dir) => directories.some((other) => dir !== other && other.startsWith(`${dir}${sep}`)))) {
    throw new Error("Install targets overlap.");
  }
  for (const directory of directories) blockers.push(...await targetBlockers(directory, options.upgrade ? "directory" : undefined));
  for (const [index, file] of files.entries()) {
    const problems = await targetBlockers(file.path, options.upgrade ? "file" : undefined);
    blockers.push(...problems);
    if (!options.upgrade || problems.length || !await exists(file.path)) continue;
    if (file.path === config) {
      preservedFiles.push(file.path);
      continue;
    }
    let backup: string | undefined;
    if (!options.noBackup) {
      backup = `${file.path}.herdr-backup`;
      for (let index = 1; await exists(backup); index++) backup = `${file.path}.herdr-backup.${index}`;
    }
    // Include destination bytes in the confirmation fingerprint, not just new package bytes.
    const previous = { sha256: sha256(await readFile(file.path)), ...(backup ? { backup } : {}) };
    files[index] = { ...file, previous };
  }
  for (const file of files) {
    const backup = file.previous?.backup;
    if (!backup) continue;
    if (files.some((target) => target.path === backup || target.path.startsWith(`${backup}${sep}`) || backup.startsWith(`${target.path}${sep}`))
      || directories.some((directory) => directory === backup || directory.startsWith(`${backup}${sep}`))
      || state === backup || state.startsWith(`${backup}${sep}`) || backup.startsWith(`${state}${sep}`)) {
      throw new Error("Install backup targets overlap.");
    }
  }
  files = files.filter((file) => !preservedFiles.includes(file.path));
  return {
    options, source: root, components, directories, files,
    blockers: [...new Set(blockers)], notes, configuration, preservedFiles,
    fingerprint: fingerprint(files, directories, components, options),
  };
}

export function describeInstallation(plan: InstallPlan) {
  return {
    source: plan.source, mode: plan.options.upgrade ? "upgrade" : "install",
    ...(plan.options.upgrade ? { backups: plan.options.noBackup ? "disabled" : "enabled" } : {}),
    components: plan.components, fingerprint: plan.fingerprint,
    ...(plan.options.upgrade ? { ensureDirectories: plan.directories } : { createDirectories: plan.directories }),
    createFiles: plan.files.filter((file) => !file.previous).map((file) => ({ path: file.path, sha256: file.sha256 })),
    replaceFiles: plan.files.filter((file) => file.previous).map((file) => ({
      path: file.path, sha256: file.sha256, ...(file.previous!.backup ? { backup: file.previous!.backup } : {}),
    })),
    preservedFiles: plan.preservedFiles,
    blockers: plan.blockers, notes: plan.notes,
    configuration: plan.configuration,
  };
}

/** Trusted application API; the CLI requires human terminal confirmation before calling it. */
export async function applyInstallation(plan: InstallPlan): Promise<void> {
  if (fingerprint(plan.files, plan.directories, plan.components, plan.options) !== plan.fingerprint) throw new Error("Install plan contents changed.");
  const fresh = await planInstallation(plan.options);
  if (fresh.fingerprint !== plan.fingerprint) throw new Error("Install inputs changed; preview again.");
  if (fresh.blockers.length) throw new Error(`Install blocked:\n${fresh.blockers.join("\n")}`);
  // Never roll back by deleting files: partial installs remain for human inspection.
  for (const directory of plan.directories) {
    await mkdir(dirname(directory), { recursive: true, mode: 0o700 });
    await mkdir(directory, { mode: 0o700, recursive: plan.options.upgrade === true });
  }
  // Verify all targets and, when enabled, finish all backups before replacing any file.
  for (const file of plan.files) {
    if (!file.previous) continue;
    const original = await readFile(file.path);
    if (sha256(original) !== file.previous.sha256) throw new Error(`Upgrade target changed: ${file.path}`);
    if (file.previous.backup) await writeFile(file.previous.backup, original, { flag: "wx", mode: 0o600 });
  }
  for (const file of plan.files) {
    await mkdir(dirname(file.path), { recursive: true, mode: 0o700 });
    if (!file.previous) {
      await writeFile(file.path, file.data, { flag: "wx", mode: 0o600 });
      continue;
    }
    const temporary = await mkdtemp(join(dirname(file.path), ".herdr-upgrade-"));
    try {
      const staged = join(temporary, "replacement");
      await writeFile(staged, file.data, { flag: "wx", mode: 0o600 });
      const stat = await lstat(file.path);
      if (stat.isSymbolicLink() || !stat.isFile() || sha256(await readFile(file.path)) !== file.previous.sha256) {
        throw new Error(`Upgrade target changed: ${file.path}`);
      }
      // Rename avoids partial-file writes and leaves any hard-linked user files untouched.
      await rename(staged, file.path);
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
}
