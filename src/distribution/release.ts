/**
 * Inspects release/gallery readiness and builds fresh, versioned source archives
 * with content hashes, without publishing or replacing existing release output.
 */

import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { dirname, join, resolve, basename } from "node:path";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { parseOrchestratorConfigText } from "../coordinator/config.ts";
import { exists, releaseFiles, sha256 } from "./files.ts";
import type { PackageFile } from "./files.ts";

export interface ReleaseInspection {
  readonly name: string;
  readonly version: string;
  readonly files: readonly PackageFile[];
  readonly galleryReady: boolean;
  readonly warnings: readonly string[];
}

export async function inspectRelease(root: string): Promise<ReleaseInspection> {
  const files = await releaseFiles(root);
  const text = (path: string): string => {
    const file = files.find((file) => file.path === path);
    if (!file) throw new Error(`Missing required release file: ${path}`);
    return file.data.toString("utf8");
  };
  const pkg = JSON.parse(text("package.json")) as { name: string; version: string; license?: string };
  if (pkg.name !== "@robgarrett/herdr-orchestrator" || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(pkg.version) || pkg.license !== "MIT") {
    throw new Error("Release requires the expected package name, a safe version, and MIT license metadata.");
  }
  if (!text("LICENSE").startsWith("MIT License")) throw new Error("Missing root MIT license.");
  for (const path of ["src/mcp/index.ts", "src/cli/coordinator.ts", "scripts/install.ts", "scripts/uninstall.ts", "scripts/package-release.ts"]) text(path);
  const skill = text("skills/herdr-orchestrator/SKILL.md");
  if (!/^---\r?\n/.test(skill) || !/^description:\s+\S/m.test(skill)) throw new Error("The release skill needs discoverable frontmatter.");
  for (const path of ["examples/orchestrator.json", "examples/orchestrator.jsonc"]) {
    parseOrchestratorConfigText(text(path), path);
  }
  const preview = files.find((file) => file.path === "herdr/preview.png");
  if (preview && !preview.data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error("herdr/preview.png does not have a PNG signature.");
  }
  const linked = /!\[[^\]]*\]\((?:\.\/)?preview\.png\)/.test(text("herdr/RECIPE.md"));
  const galleryReady = Boolean(preview && linked);
  return {
    name: pkg.name, version: pkg.version, files, galleryReady,
    warnings: galleryReady ? [] : ["Gallery submission still needs an approved herdr/preview.png and its image link in herdr/RECIPE.md."],
  };
}

/** Creates fresh versioned output only. Existing files/directories are never overwritten or removed. */
export async function buildRelease(root: string, outputDirectory: string) {
  const inspected = await inspectRelease(root);
  const output = resolve(outputDirectory);
  const name = `herdr-orchestrator-${inspected.version}`;
  const directory = join(output, name);
  const archive = join(output, `${name}.tar.gz`);
  const checksum = `${archive}.sha256`;
  for (const path of [directory, archive, checksum]) {
    if (await exists(path)) throw new Error(`Release output already exists; choose a new output directory: ${path}`);
  }
  await mkdir(output, { recursive: true });
  await mkdir(directory, { mode: 0o755 }); // Exclusive reservation of the staging root.
  for (const file of inspected.files) {
    const destination = join(directory, file.path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, file.data, { flag: "wx", mode: 0o644 });
  }
  const manifest = {
    schemaVersion: 1, name: inspected.name, version: inspected.version,
    galleryReady: inspected.galleryReady,
    files: Object.fromEntries(inspected.files.map((file) => [file.path, file.sha256])),
  };
  await writeFile(join(directory, "release-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
  const handle = await open(archive, "wx", 0o644);
  try {
    const entries = [...inspected.files.map((file) => `${name}/${file.path}`), `${name}/release-manifest.json`];
    const tar = spawn("tar", ["-czf", "-", "-C", output, "--", ...entries], {
      stdio: ["ignore", "pipe", "pipe"], shell: false,
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    tar.stderr.resume();
    const exited = new Promise<void>((resolve, reject) => {
      tar.once("error", () => reject(new Error("Could not start tar; staging was retained.")));
      tar.once("close", (code) => code === 0 ? resolve() : reject(new Error("tar failed; partial release output was retained for inspection.")));
    });
    await Promise.all([
      pipeline(tar.stdout, createWriteStream(archive, { fd: handle.fd, autoClose: false })),
      exited,
    ]);
  } finally { await handle.close(); }
  // Archives are small source distributions; no dependency trees or session databases.
  const digest = sha256(await readFile(archive));
  await writeFile(checksum, `${digest}  ${basename(archive)}\n`, { flag: "wx", mode: 0o644 });
  return { directory, archive, checksum, sha256: digest, galleryReady: inspected.galleryReady, warnings: inspected.warnings };
}
