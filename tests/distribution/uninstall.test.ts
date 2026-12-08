/**
 * Exercises deployment removal in scratch roots, including state sidecars,
 * retained user files, changed-plan refusal, and interactive CLI boundaries.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { after, test } from "node:test";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { applyInstallation, planInstallation } from "../../src/distribution/install.ts";
import { applyUninstallation, describeUninstallation, planUninstallation } from "../../src/distribution/uninstall.ts";
import { SHIPPED_MODS } from "../../src/distribution/files.ts";

async function installation() {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "orchestrator-uninstall-")));
  after(() => rm(sandbox, { recursive: true, force: true }));
  const options = {
    root: resolve("."), herdrHome: join(sandbox, "herdr"), skillRoot: join(sandbox, "skills"),
    configPath: join(sandbox, "config/orchestrator.jsonc"),
    statePath: join(sandbox, "state/state.sqlite"), mcpOutput: join(sandbox, "config/opencode.mcp.json"),
  };
  for (const name of SHIPPED_MODS) await mkdir(join(options.herdrHome, "mods", name), { recursive: true });
  await applyInstallation(await planInstallation(options));
  await mkdir(join(sandbox, "state"));
  for (const suffix of ["", "-wal", "-shm", "-journal"]) await writeFile(`${options.statePath}${suffix}`, "PRIVATE STATE");
  return { ...options, sandbox };
}

test("uninstall previews then removes deployed assets/state while retaining npm source, skills and unrelated settings", async () => {
  const options = await installation();
  const unrelated = join(options.sandbox, "config/agent.json");
  const layoutBackup = join(options.herdrHome, "layouts/orchestration.json.herdr-backup");
  await writeFile(unrelated, "AGENT SETTINGS");
  await writeFile(layoutBackup, "OLD LAYOUT");
  await writeFile(join(options.herdrHome, "mods/orchestration-tabs/local-edit.js"), "LOCAL EDIT");
  const plan = await planUninstallation(options);
  assert.deepEqual(plan.blockers, []);
  assert.ok(describeUninstallation(plan).remove.some((target) => target.path === options.statePath));
  assert.ok(plan.notes.some((note) => note.includes("npm uninstall -g")));
  for (const target of plan.targets) await lstat(target.path);
  await applyUninstallation(plan);
  for (const target of plan.targets) await assert.rejects(() => lstat(target.path), { code: "ENOENT" });
  assert.equal(await readFile(unrelated, "utf8"), "AGENT SETTINGS");
  assert.equal(await readFile(layoutBackup, "utf8"), "OLD LAYOUT");
  await lstat(join(options.skillRoot, "herdr-orchestrator/SKILL.md"));
  await lstat(join(options.root, "package.json"));
  for (const name of SHIPPED_MODS) assert.ok((await lstat(join(options.herdrHome, "mods", name))).isDirectory());
  const again = await planUninstallation(options);
  assert.deepEqual(again.targets, []);
  await applyUninstallation(again);
});

test("uninstall refuses edited or tampered plans before deleting any target", async () => {
  const options = await installation();
  const plan = await planUninstallation(options);
  const altered = { ...plan, targets: plan.targets.map((target) => ({ ...target, sha256: "wrong" })) };
  await assert.rejects(() => applyUninstallation(altered), /contents changed/);
  await writeFile(join(options.herdrHome, "mods/orchestration-tabs/added-after-preview.js"), "NEW USER FILE");
  await assert.rejects(() => applyUninstallation(plan), /targets changed/);
  for (const target of plan.targets) await lstat(target.path);
});

test("uninstall refuses links, wrong target types and package-source removal", async () => {
  const options = await installation();
  const external = join(options.sandbox, "external.txt");
  await writeFile(external, "DO NOT REMOVE");
  const linked = join(options.herdrHome, "mods/orchestration-tabs/user-link");
  await symlink(external, linked);
  await assert.rejects(() => planUninstallation(options), /symbolic link/);
  assert.equal(await readFile(external, "utf8"), "DO NOT REMOVE");
  await rm(linked);
  await rm(options.statePath);
  await symlink(external, options.statePath);
  const unsafe = await planUninstallation(options);
  assert.ok(unsafe.blockers.some((blocker) => blocker.includes(options.statePath)));
  await assert.rejects(() => applyUninstallation(unsafe), /Uninstall blocked/);
  await lstat(join(options.herdrHome, "mods/orchestration-tabs"));
  await rm(options.statePath);
  await mkdir(options.statePath);
  assert.ok((await planUninstallation(options)).blockers.some((blocker) => blocker.includes("regular file")));
  await assert.rejects(() => planUninstallation({
    ...options, components: ["layout"], herdrHome: join(options.root, "herdr"),
  }), /retained package\/source/);
});

test("component-only removal is isolated and mismatched receipts cannot authorize metadata deletion", async () => {
  const options = await installation();
  await assert.rejects(() => planUninstallation({
    ...options, statePath: join(options.sandbox, "different-state.sqlite"),
  }), /receipt does not match/);
  await applyUninstallation(await planUninstallation({ ...options, components: ["layout"] }));
  await lstat(options.configPath);
  await lstat(options.statePath);
  await lstat(options.mcpOutput);
  await rm(join(options.sandbox, "config/installation.json"));
  const plan = await planUninstallation({ ...options, components: ["orchestrator"] });
  assert.ok(!plan.targets.some((target) => target.path === options.mcpOutput));
  assert.ok(plan.notes.some((note) => note.includes("retained for manual removal")));
  await applyUninstallation(plan);
  await lstat(options.mcpOutput);
  await assert.rejects(() => lstat(options.configPath), { code: "ENOENT" });
});

test("uninstall CLI is preview-only by default and refuses piped application or automatic yes", async () => {
  const options = await installation();
  const exec = promisify(execFile);
  const args = [
    resolve("scripts/uninstall.ts"), "--herdr-home", options.herdrHome,
    "--config-path", options.configPath, "--state-path", options.statePath, "--mcp-output", options.mcpOutput,
  ];
  const preview = JSON.parse((await exec(process.execPath, args)).stdout);
  assert.ok(preview.remove.length > 0);
  await assert.rejects(() => exec(process.execPath, [...args, "--apply"]), /human interactive terminal/);
  await assert.rejects(() => exec(process.execPath, [...args, "--yes"]), /Unknown option/);
  await lstat(options.statePath);
  const { stdout } = await exec(process.execPath, [resolve("scripts/uninstall.ts"), "--help"]);
  assert.match(stdout, /Manually remove MCP references/);
});
