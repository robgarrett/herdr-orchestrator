/**
 * Defines the public release and Herdr asset inventories, validates source
 * files, and hashes packaged contents while excluding private or generated data.
 */

import { lstat, readFile, readdir } from "node:fs/promises";
import { join, extname } from "node:path";
import { createHash } from "node:crypto";

export const MOD_NAMES = ["orchestration-topbar", "orchestration-spaces", "orchestration-agents", "orchestration-tabs", "orchestration-new-menu"] as const;
export const SHIPPED_MODS = ["sheet-side", "sheet-tabs", "sheet-pane", "files", "changes", "workspace-chrome"] as const;

/** Deliberately explicit: never copy generated editor definitions, local state, or an entire Herdr home. */
export const HERDR_FILES = [
  "herdr/layouts/orchestration.json",
  "herdr/mods/orchestration-topbar/main.js",
  "herdr/mods/orchestration-topbar/mod.json",
  "herdr/mods/orchestration-topbar/LICENSE",
  "herdr/mods/orchestration-spaces/main.js",
  "herdr/mods/orchestration-spaces/tile.js",
  "herdr/mods/orchestration-spaces/mod.json",
  "herdr/mods/orchestration-spaces/LICENSE",
  ...["main.js", "waiting.js", "other-tabs.js", "colors.js", "workflow.svg", "README.md",
    "new-agent.js", "tile.js", "icon.js", "tab-names.js", "mod.json", "LICENSE"]
    .map((file) => `herdr/mods/orchestration-agents/${file}`),
  ...["main.js", "sidebar.js", "mod.json"].map(file => `herdr/mods/orchestration-tabs/${file}`),
  ...["main.js", "choices.js", "rename.js", "mod.json"].map(file => `herdr/mods/orchestration-new-menu/${file}`),
] as const;

const ROOT_FILES = [
  "LICENSE", "NOTICE.md", "README.md", "SETUP.md", "PUBLISHING.md",
  "package.json", "package-lock.json", "tsconfig.json", "tsconfig.npm.json", "gulpfile.mjs",
  "examples/orchestrator.json", "examples/orchestrator.jsonc", "herdr/RECIPE.md", "npm/README.md",
  "scripts/stage-npm.mjs", "scripts/stage-npm.d.mts",
  "bin/herdr-orchestrator-mcp.js", "bin/herdr-orchestrator.js", "bin/herdr-orchestrator-setup.js",
  "bin/herdr-orchestrator-uninstall.js",
] as const;
const EXCLUDED = new Set(["node_modules", "dist", "coverage", ".orchestrator", ".git"]);

export interface PackageFile {
  readonly path: string;
  readonly data: Buffer;
  readonly sha256: string;
}

export const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

export async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function packageFile(root: string, path: string): Promise<PackageFile> {
  if (path.startsWith("/") || path.split("/").some((part) => part === ".." || !part || part.startsWith("."))) {
    throw new Error("Package paths must be safe relative paths.");
  }
  // Refuse symlinks in all source components, not just the leaf.
  let current = root;
  for (const part of path.split("/")) {
    current = join(current, part);
    const stat = await lstat(current);
    if (stat.isSymbolicLink()) throw new Error(`Package source is a symlink: ${path}`);
  }
  if (!(await lstat(current)).isFile()) throw new Error(`Package source is not a regular file: ${path}`);
  const data = await readFile(current);
  return { path, data, sha256: sha256(data) };
}

export async function sourceFiles(root: string, directory: string, extensions: readonly string[]): Promise<string[]> {
  const stat = await lstat(join(root, directory));
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Package source must be a regular directory: ${directory}`);
  const files: string[] = [];
  for (const item of await readdir(join(root, directory), { withFileTypes: true })) {
    if (item.name.startsWith(".") || EXCLUDED.has(item.name)) continue;
    const path = `${directory}/${item.name}`;
    if (item.isSymbolicLink()) throw new Error(`Package source is a symlink: ${path}`);
    if (item.isDirectory()) files.push(...await sourceFiles(root, path, extensions));
    else if (item.isFile() && extensions.includes(extname(item.name))) files.push(path);
  }
  return files.sort();
}

/** Only public code/docs, synthetic tests, explicit visual assets, and portable defaults. */
export async function releaseFiles(root: string): Promise<readonly PackageFile[]> {
  const paths = [
    ...ROOT_FILES, ...HERDR_FILES,
    ...await sourceFiles(root, "src", [".ts", ".md"]),
    ...await sourceFiles(root, "tests", [".ts"]),
    ...await sourceFiles(root, "scripts", [".ts"]),
    ...await sourceFiles(root, "skills/herdr-orchestrator", [".md"]),
  ];
  if (await exists(join(root, "herdr/preview.png"))) paths.push("herdr/preview.png");
  return Promise.all([...new Set(paths)].sort().map((path) => packageFile(root, path)));
}
