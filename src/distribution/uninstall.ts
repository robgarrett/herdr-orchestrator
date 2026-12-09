/**
 * Previews and removes this project's installed Herdr assets and runtime files.
 * Fingerprints deletion targets for human confirmation while retaining the npm
 * package, agent configuration, and skills for separate manual cleanup.
 */

import { lstat, readFile, readdir, realpath, rm } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { exists, MOD_NAMES, sha256 } from "./files.ts";
import { installationPaths, targetBlockers } from "./install.ts";
import type { InstallOptions } from "./install.ts";

type UninstallComponent = "layout" | "orchestrator";
export interface UninstallOptions extends Omit<InstallOptions, "components" | "upgrade" | "noBackup"> {
  readonly components?: readonly UninstallComponent[];
}

interface UninstallTarget {
  readonly path: string;
  readonly kind: "file" | "directory";
  readonly sha256: string;
}

export interface UninstallPlan {
  readonly options: UninstallOptions;
  readonly targets: readonly UninstallTarget[];
  readonly missing: readonly string[];
  readonly blockers: readonly string[];
  readonly notes: readonly string[];
  readonly fingerprint: string;
}

async function targetHash(path: string): Promise<string> {
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) throw new Error(`Refusing to remove a symbolic link: ${path}`);
  if (stat.isFile()) return sha256(await readFile(path));
  if (!stat.isDirectory()) throw new Error(`Refusing to remove a non-regular file or directory: ${path}`);
  const entries = [];
  for (const name of (await readdir(path)).sort()) {
    const child = join(path, name);
    const kind = (await lstat(child)).isDirectory() ? "directory" : "file";
    entries.push({ name, kind, sha256: await targetHash(child) });
  }
  return sha256(JSON.stringify(entries));
}

function fingerprint(targets: readonly UninstallTarget[]): string {
  return sha256(JSON.stringify(targets));
}

export async function planUninstallation(options: UninstallOptions): Promise<UninstallPlan> {
  const source = await realpath(options.root);
  const paths = installationPaths(options);
  const components = options.components ?? ["layout", "orchestrator"];
  if (!components.length || new Set(components).size !== components.length
    || components.some((component) => component !== "layout" && component !== "orchestrator")) {
    throw new Error("Invalid uninstall components.");
  }
  const candidates: { path: string; kind: "file" | "directory" }[] = [];
  const notes = [
    "Stop all orchestrator/MCP processes and select another Herdr layout before applying. Do not run installers concurrently.",
    "Listed mod directories and everything inside them, including local edits and backups, will be deleted permanently.",
    "The global npm package, agent configuration files, installed skills, and adjacent layout/config backups are not removed.",
    "Manually remove MCP entries referencing herdr-orchestrator from every agent config (for OpenCode, normally mcp.servers.orchestrator).",
    "Optional: manually remove installed skills and their agent config references.",
    "Optional: manually run npm uninstall -g @robgarrett/herdr-orchestrator after removing MCP references.",
  ];
  if (components.includes("layout")) {
    for (const name of MOD_NAMES) candidates.push({ path: join(paths.herdrHome, "mods", name), kind: "directory" });
    candidates.push({ path: join(paths.herdrHome, "layouts/orchestration.json"), kind: "file" });
  }
  if (components.includes("orchestrator")) {
    for (const path of [paths.config, paths.state, `${paths.state}-wal`, `${paths.state}-shm`, `${paths.state}-journal`]) {
      candidates.push({ path, kind: "file" });
    }
    // Only delete generic-named metadata and the MCP fragment when a setup receipt identifies them.
    const receiptPath = join(dirname(paths.config), "installation.json");
    const receiptProblems = await targetBlockers(receiptPath, "file");
    if (receiptProblems.length) throw new Error(receiptProblems.join("\n"));
    if (await exists(receiptPath)) {
      const receipt: unknown = JSON.parse(await readFile(receiptPath, "utf8"));
      if (typeof receipt !== "object" || receipt === null
        || !("schemaVersion" in receipt) || receipt.schemaVersion !== 1
        || !("config" in receipt) || receipt.config !== paths.config
        || !("state" in receipt) || receipt.state !== paths.state
        || !("mcpFragment" in receipt) || receipt.mcpFragment !== paths.mcpOutput) {
        throw new Error(`Installation receipt does not match these paths. Review it and supply the original path flags: ${receiptPath}`);
      }
      candidates.push({ path: paths.mcpOutput, kind: "file" }, { path: receiptPath, kind: "file" });
    } else {
      notes.push(`No setup receipt at ${receiptPath}; any generated MCP fragment is retained for manual removal.`);
    }
  }
  for (const candidate of candidates) {
    if (/[\x00-\x1f]/.test(candidate.path)) throw new Error("Uninstall paths must not contain control characters.");
    if (candidate.path === source || source.startsWith(`${candidate.path}${sep}`) || candidate.path.startsWith(`${source}${sep}`)) {
      throw new Error(`Refusing to remove files from the retained package/source: ${candidate.path}`);
    }
    if (candidates.some((other) => other !== candidate
      && (other.path === candidate.path || other.path.startsWith(`${candidate.path}${sep}`) || candidate.path.startsWith(`${other.path}${sep}`)))) {
      throw new Error("Uninstall targets overlap.");
    }
  }
  const targets: UninstallTarget[] = [];
  const missing: string[] = [];
  const blockers: string[] = [];
  for (const candidate of candidates) {
    const problems = await targetBlockers(candidate.path, candidate.kind);
    blockers.push(...problems);
    if (problems.length) continue;
    if (!await exists(candidate.path)) missing.push(candidate.path);
    else targets.push({ ...candidate, sha256: await targetHash(candidate.path) });
  }
  return { options, targets, missing, blockers: [...new Set(blockers)], notes, fingerprint: fingerprint(targets) };
}

export function describeUninstallation(plan: UninstallPlan) {
  return {
    remove: plan.targets, missing: plan.missing, blockers: plan.blockers,
    notes: plan.notes, fingerprint: plan.fingerprint,
  };
}

/** Trusted API; the CLI requires a human to confirm the exact deletion plan. */
export async function applyUninstallation(plan: UninstallPlan): Promise<void> {
  if (fingerprint(plan.targets) !== plan.fingerprint) throw new Error("Uninstall plan contents changed.");
  const fresh = await planUninstallation(plan.options);
  if (fresh.blockers.length) throw new Error(`Uninstall blocked:\n${fresh.blockers.join("\n")}`);
  if (fresh.fingerprint !== plan.fingerprint) throw new Error("Uninstall targets changed; preview again.");
  for (const target of fresh.targets) {
    if (await targetHash(target.path) !== target.sha256) throw new Error(`Uninstall target changed: ${target.path}`);
    await rm(target.path, { recursive: target.kind === "directory" });
  }
}
