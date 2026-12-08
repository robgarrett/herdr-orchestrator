/**
 * Builds and inspects a local npm tarball to verify packaged entry points,
 * setup assets, documentation, and exclusion of private development data.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { stageNpmPackage } from "../../scripts/stage-npm.mjs";

const exec = promisify(execFile);
const root = resolve(".");

test("npm tarball contains installable entry points and the complete setup assets, not local data", async (t) => {
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
    version: string; bin: Record<string, string>;
  };
  const output = await mkdtemp(join(tmpdir(), "orchestrator-npm-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const staged = await stageNpmPackage(root);
  t.after(() => rm(staged, { recursive: true, force: true }));
  const { stdout } = await exec("npm", ["pack", staged, "--ignore-scripts", "--json", "--pack-destination", output], { cwd: root });
  const [packed] = JSON.parse(stdout) as [{ name: string; filename: string; files: { path: string }[] }];
  assert.equal(packed.name, "@robgarrett/herdr-orchestrator");
  assert.equal(packed.filename, `robgarrett-herdr-orchestrator-${pkg.version}.tgz`);
  const paths = packed.files.map((file) => file.path);
  for (const path of [
    "package.json", "bin/herdr-orchestrator-mcp.js", "bin/herdr-orchestrator.js",
    "bin/herdr-orchestrator-setup.js", "bin/herdr-orchestrator-uninstall.js",
    "build/npm/src/mcp/index.js", "build/npm/scripts/install.js", "build/npm/scripts/uninstall.js",
    "build/npm/src/adapters/opencode/herdr/opencode-viewer-cli.js",
    "examples/orchestrator.json", "examples/orchestrator.jsonc", "herdr/layouts/orchestration.json",
    "skills/herdr-orchestrator/SKILL.md", "SETUP.md", "LICENSE",
  ]) assert.ok(paths.includes(path), path);
  assert.ok(!paths.some((path) => /(^|\/)(node_modules|tests|dist|\.orchestrator)(\/|$)|(^|\/)\.env|^package-lock\.json$/.test(path)
    || path === "opencode.json" || path === "orchestrator.json"));
  for (const entry of Object.values(pkg.bin)) assert.ok(paths.includes(entry.replace(/^\.\//, "")), entry);
  const { stdout: listing } = await exec("tar", ["-tzf", join(output, packed.filename)]);
  assert.ok(listing.includes("package/bin/herdr-orchestrator-mcp.js"));
  const rootReadme = await readFile(join(root, "README.md"), "utf8");
  const npmReadme = await readFile(join(staged, "README.md"), "utf8");
  assert.match(rootReadme, /## Development/);
  assert.doesNotMatch(npmReadme, /## Development|npm run (package|deploy)|!\[[^\]]+\]\(herdr\/preview\.png\)/);
  assert.match(npmReadme, /https:\/\/raw\.githubusercontent\.com\/robgarrett\/herdr-orchestrator\/main\/herdr\/preview\.png/);
  assert.match(await readFile(join(root, "build/npm/src/adapters/opencode/herdr/opencode-viewer.js"), "utf8"), /opencode-viewer-cli\.js/);
  const { stdout: help } = await exec(process.execPath, [join(root, "bin/herdr-orchestrator-setup.js"), "--help"]);
  assert.match(help, /Default: preview all components/);
  const extracted = join(output, "extracted");
  await exec("mkdir", ["-p", extracted]);
  await exec("tar", ["-xzf", join(output, packed.filename), "-C", extracted]);
  assert.equal(await readFile(join(extracted, "package/README.md"), "utf8"), npmReadme);
  const { stdout: packagedHelp } = await exec(process.execPath, [join(extracted, "package/bin/herdr-orchestrator-setup.js"), "--help"]);
  assert.match(packagedHelp, /Default: preview all components/);
  assert.match(packagedHelp, /--upgrade/);
  const { stdout: uninstallHelp } = await exec(process.execPath, [join(extracted, "package/bin/herdr-orchestrator-uninstall.js"), "--help"]);
  assert.match(uninstallHelp, /Manually remove MCP references/);
});
