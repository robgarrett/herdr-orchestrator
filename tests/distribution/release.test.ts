/**
 * Tests source-release inventories, archive hashes, gallery checks, and refusal
 * to overwrite outputs or package private files through source symlinks.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, realpath, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { after, test } from "node:test";
import { inspectRelease, buildRelease } from "../../src/distribution/release.ts";
import { releaseFiles, sha256, exists } from "../../src/distribution/files.ts";

const root = resolve(".");
const scratch = async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "orchestrator-release-")));
  after(() => rm(directory, { recursive: true, force: true }));
  return directory;
};

test("release inventory includes the complete public workflow but excludes local configs, state, dependencies, and generated editor files", async () => {
  const files = await releaseFiles(root);
  const names = files.map((file) => file.path);
  for (const expected of [
    "LICENSE", "NOTICE.md", "SETUP.md", "PUBLISHING.md", "package-lock.json", "gulpfile.mjs",
    "examples/orchestrator.json", "examples/orchestrator.jsonc", "herdr/RECIPE.md", "herdr/layouts/orchestration.json",
    "src/mcp/index.ts", "src/adapters/opencode/herdr/opencode-viewer-cli.ts", "scripts/install.ts",
    "bin/herdr-orchestrator-mcp.js", "bin/herdr-orchestrator-uninstall.js", "scripts/uninstall.ts",
    "herdr/mods/orchestration-tabs/main.js", "herdr/mods/orchestration-new-menu/choices.js",
    "skills/herdr-orchestrator/SKILL.md", "skills/herdr-orchestrator/references/workflows.md",
  ]) assert.ok(names.includes(expected), expected);
  assert.ok(names.filter((path) => path.startsWith("herdr/mods/") && path.endsWith("/LICENSE")).length === 3);
  assert.ok(!names.includes("opencode.json"));
  assert.ok(!names.includes("orchestrator.json"));
  assert.ok(!names.some((path) => /node_modules|\.orchestrator|\.env|\.d\.ts$|^dist\//.test(path)));
  assert.ok(names.every((path) => !path.startsWith("/") && !path.includes("..")));
});

test("combined archive is independently inspectable, includes matching content hashes, and never overwrites a release", async () => {
  const output = await scratch();
  const localPath = join(root, "opencode.json");
  const localBefore = await exists(localPath) ? await readFile(localPath) : undefined;
  const built = await buildRelease(root, output);
  const exec = promisify(execFile);
  const archive = await readFile(built.archive);
  assert.equal(sha256(archive), built.sha256);
  assert.match(await readFile(built.checksum, "utf8"), new RegExp(`^${built.sha256}  herdr-orchestrator-`));
  const listing = (await exec("tar", ["-tzf", built.archive])).stdout.split("\n").filter(Boolean);
  assert.ok(listing.some((path) => path.endsWith("/skills/herdr-orchestrator/SKILL.md")));
  assert.ok(!listing.some((path) => /\/opencode\.json$|\/node_modules\/|\/\.orchestrator\//.test(path)));
  const manifest = JSON.parse(await readFile(join(built.directory, "release-manifest.json"), "utf8")) as {
    files: Record<string, string>;
  };
  for (const [path, hash] of Object.entries(manifest.files)) {
    assert.equal(sha256(await readFile(join(built.directory, path))), hash, path);
  }
  const extracted = join(output, "extracted");
  await mkdir(extracted);
  await exec("tar", ["-xzf", built.archive, "-C", extracted]);
  const extractedRoot = join(extracted, built.directory.split("/").at(-1)!);
  const help = await exec(process.execPath, [join(extractedRoot, "scripts/install.ts"), "--help"]);
  assert.match(help.stdout, /Default: preview all components/);
  const uninstallHelp = await exec(process.execPath, [join(extractedRoot, "scripts/uninstall.ts"), "--help"]);
  assert.match(uninstallHelp.stdout, /Manually remove MCP references/);
  await assert.rejects(() => buildRelease(root, output), /already exists/);
  if (localBefore) assert.deepEqual(await readFile(localPath), localBefore);
});

test("gallery readiness is explicit and the read-only check reports an absent preview/link", async () => {
  const inspected = await inspectRelease(root);
  assert.equal(inspected.name, "@robgarrett/herdr-orchestrator");
  const exec = promisify(execFile);
  if (!inspected.galleryReady) {
    assert.match(inspected.warnings.join(" "), /preview.png/);
    await assert.rejects(() => exec(process.execPath, [resolve("scripts/package-release.ts"), "--check"]), (error: unknown) => {
      assert.ok(error && typeof error === "object" && "stdout" in error);
      assert.match(String(error.stdout), /"galleryReady": false/);
      return true;
    });
  } else {
    assert.ok(inspected.files.some((file) => file.path === "herdr/preview.png"));
    const check = await exec(process.execPath, [resolve("scripts/package-release.ts"), "--check"]);
    assert.equal(JSON.parse(check.stdout).galleryReady, true);
  }
});

test("source symlinks cannot smuggle private files into a release", async () => {
  const fixture = await scratch();
  for (const file of await releaseFiles(root)) {
    await mkdir(dirname(join(fixture, file.path)), { recursive: true });
    await writeFile(join(fixture, file.path), file.data, { flag: "wx" });
  }
  const secret = join(await scratch(), "private-data");
  await writeFile(secret, "NEVER PACKAGE THIS");
  await symlink(secret, join(fixture, "src/escape.ts"));
  await assert.rejects(() => releaseFiles(fixture), /symlink/);
});
