/**
 * Tests component installation planning and application in isolated directories,
 * covering conflicts, exact-plan validation, and human-confirmation boundaries.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, realpath, lstat, symlink, link, unlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { after, test } from "node:test";
import { applyInstallation, planInstallation, mcpConfiguration, describeInstallation } from "../../src/distribution/install.ts";
import type { InstallOptions } from "../../src/distribution/install.ts";
import { SHIPPED_MODS } from "../../src/distribution/files.ts";
import { loadOrchestratorConfig } from "../../src/coordinator/config.ts";

async function destinations(): Promise<InstallOptions & { sandbox: string }> {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "orchestrator-install-")));
  after(() => rm(sandbox, { recursive: true, force: true }));
  const herdrHome = join(sandbox, "herdr");
  for (const name of SHIPPED_MODS) await mkdir(join(herdrHome, "mods", name), { recursive: true });
  return {
    root: resolve("."), sandbox, herdrHome, skillRoot: join(sandbox, "skills"),
    configPath: join(sandbox, "config/orchestrator.json"),
    statePath: join(sandbox, "state/state.sqlite"),
    mcpOutput: join(sandbox, "config/mcp.json"),
  };
}

test("install preview covers mods, runtime connection, and skill without touching any destination", async () => {
  const options = await destinations();
  const plan = await planInstallation(options);
  assert.deepEqual(plan.components, ["layout", "orchestrator", "skill"]);
  assert.deepEqual(plan.blockers, []);
  assert.ok(plan.files.some((file) => file.path.endsWith("/herdr-orchestrator/SKILL.md")));
  assert.ok(plan.files.some((file) => file.path.endsWith("/orchestration-agents/main.js")));
  assert.ok(plan.files.some((file) => file.path === options.configPath));
  assert.ok(plan.files.some((file) => file.path === options.mcpOutput));
  assert.ok(!plan.files.some((file) => file.path === options.statePath));
  for (const file of plan.files) await assert.rejects(() => lstat(file.path), { code: "ENOENT" });
  assert.equal(describeInstallation(plan).configuration.state, options.statePath);
});

test("safe application into scratch roots installs the complete workflow with consumer-local MCP paths", async () => {
  const options = await destinations();
  const plan = await planInstallation(options);
  await applyInstallation(plan); // Trusted test API, isolated roots only; no real user configuration.
  const mcp = JSON.parse(await readFile(options.mcpOutput!, "utf8"));
  assert.deepEqual(mcp.mcp.servers.orchestrator.command, [
    process.execPath, join(await realpath(options.root), "bin/herdr-orchestrator-mcp.js"),
    "--config", options.configPath, "--state", options.statePath,
  ]);
  assert.equal(mcp.mcp.servers.orchestrator.protocol, "legacy");
  assert.deepEqual(mcp.skills, [options.skillRoot]);
  const launcher = JSON.parse(await readFile(join(options.herdrHome!, "mods/orchestration-new-menu/installation.json"), "utf8"));
  assert.equal(launcher.config, options.configPath);
  assert.equal(launcher.node, process.execPath);
  assert.equal(launcher.coordinator, join(await realpath(options.root), "bin/herdr-orchestrator.js"));
  assert.equal((await lstat(options.configPath!)).mode & 0o777, 0o600);
  await assert.rejects(() => lstat(options.statePath!), { code: "ENOENT" });
  const skill = await readFile(join(options.skillRoot!, "herdr-orchestrator/SKILL.md"), "utf8");
  assert.match(skill, /^description:/m);
  assert.match(skill, /Never approve/);
  assert.ok((await readFile(join(options.herdrHome!, "mods/orchestration-agents/LICENSE"), "utf8")).includes("Pete Petrash"));
  const again = await planInstallation(options);
  assert.ok(again.blockers.some((message) => message.includes("Destination already exists")));
  await assert.rejects(() => applyInstallation(again), /Install blocked/);
});

test("one existing target blocks the entire application without overwriting it or creating other targets", async () => {
  const options = await destinations();
  await mkdir(join(options.sandbox, "config"));
  await writeFile(options.configPath!, "USER CONTENT");
  const plan = await planInstallation(options);
  assert.ok(plan.blockers.some((message) => message.includes(options.configPath!)));
  await assert.rejects(() => applyInstallation(plan), /Install blocked/);
  assert.equal(await readFile(options.configPath!, "utf8"), "USER CONTENT");
  await assert.rejects(() => lstat(options.mcpOutput!), { code: "ENOENT" });
  await assert.rejects(() => lstat(join(options.herdrHome!, "mods/orchestration-agents")), { code: "ENOENT" });
});

test("changed or raced plans and symlink destinations are refused before overwriting anything", async () => {
  const options = await destinations();
  const plan = await planInstallation(options);
  await mkdir(join(options.sandbox, "config"));
  await writeFile(options.configPath!, "RACED");
  await assert.rejects(() => applyInstallation(plan), /Install blocked/);
  const altered = { ...plan, files: plan.files.map((file) => file.path === options.mcpOutput ? { ...file, data: Buffer.from("modified") } : file) };
  await assert.rejects(() => applyInstallation(altered), /contents changed/);
  const other = await destinations();
  await mkdir(join(other.sandbox, "config"));
  await symlink(join(other.sandbox, "missing"), other.mcpOutput!);
  assert.ok((await planInstallation(other)).blockers.some((message) => message.includes(other.mcpOutput!)));
});

test("component selection is explicit and overlapping destinations cannot create a partial install", async () => {
  const options = await destinations();
  const layout = await planInstallation({ ...options, components: ["layout"] });
  assert.ok(layout.files.every((file) => file.path.startsWith(options.herdrHome!)));
  assert.equal(layout.configuration.mcpFragment, undefined);
  const runtime = await planInstallation({ ...options, components: ["orchestrator"] });
  assert.ok(runtime.files.every((file) => file.path.startsWith(join(options.sandbox, "config"))));
  assert.ok(layout.files.some(file => file.path.endsWith("/orchestration-new-menu/installation.json")));
  await assert.rejects(() => planInstallation({ ...options, mcpOutput: options.configPath! }), /overlap/);
});

test("installer CLI refuses noninteractive application and has no automatic yes option", async () => {
  const options = await destinations();
  const exec = promisify(execFile);
  const args = [
    resolve("scripts/install.ts"), "--orchestrator",
    "--config-path", options.configPath!, "--state-path", options.statePath!, "--mcp-output", options.mcpOutput!,
  ];
  const preview = await exec(process.execPath, args);
  assert.deepEqual(JSON.parse(preview.stdout).blockers, []);
  await assert.rejects(() => exec(process.execPath, [...args, "--apply"]), /human interactive terminal/);
  await assert.rejects(() => exec(process.execPath, [...args, "--yes"]), /Unknown option/);
  await assert.rejects(() => lstat(options.configPath!), { code: "ENOENT" });
});

test("portable MCP generator uses supplied consumer paths, never embeds a publisher's home", () => {
  const config = mcpConfiguration({
    root: "/consumer/source", node: "/consumer/node", config: "/consumer/config.json", state: "/consumer/state.sqlite",
  });
  const mcp = config.mcp as { servers: { orchestrator: { cwd: string; command: string[] } } };
  assert.equal(mcp.servers.orchestrator.cwd, "/consumer/source");
  assert.ok(mcp.servers.orchestrator.command.includes("/consumer/source/bin/herdr-orchestrator-mcp.js"));
  assert.throws(() => mcpConfiguration({ root: "relative", node: "/node", config: "/config", state: "/state" }), /absolute/);
});

test("JSONC installation preserves commented model options while explicit JSON stays strict", async () => {
  const options = await destinations();
  const configPath = join(options.sandbox, "config/orchestrator.jsonc");
  const plan = await planInstallation({ ...options, configPath, components: ["orchestrator"] });
  await applyInstallation(plan);
  const content = await readFile(configPath, "utf8");
  assert.match(content, /\/\/\s+"modelId":/);
  assert.match(content, /\/\/\s+"variant":/);
  const loaded = await loadOrchestratorConfig({ path: configPath });
  assert.deepEqual(loaded.config.adapters.opencode, {});
  const jsonPlan = await planInstallation({ ...await destinations(), components: ["orchestrator"] });
  const json = jsonPlan.files.find((file) => file.path === jsonPlan.configuration.config)!;
  assert.deepEqual(JSON.parse(json.data.toString()).adapters.opencode, {});
});

test("upgrade backs up installed assets and metadata, preserves settings/state, and retains unlisted files", async () => {
  const options = await destinations();
  await applyInstallation(await planInstallation(options));
  const mod = join(options.herdrHome!, "mods/orchestration-new-menu/main.js");
  const layout = join(options.herdrHome!, "layouts/orchestration.json");
  const skill = join(options.skillRoot!, "herdr-orchestrator/SKILL.md");
  const extra = join(options.herdrHome!, "mods/orchestration-new-menu/local-notes.txt");
  await writeFile(mod, "LOCAL MOD EDIT");
  await writeFile(layout, "LOCAL LAYOUT EDIT");
  await writeFile(skill, "LOCAL SKILL EDIT");
  await writeFile(options.mcpOutput!, "OLD MCP FRAGMENT");
  await writeFile(options.configPath!, "MY SETTINGS");
  await mkdir(join(options.sandbox, "state"));
  await writeFile(options.statePath!, "MY DATABASE");
  await writeFile(extra, "KEEP THIS");
  const originals = new Map<string, Buffer>();
  const plan = await planInstallation({ ...options, upgrade: true });
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(plan.preservedFiles, [options.configPath]);
  assert.ok(!plan.files.some((file) => file.path === options.statePath || file.path === options.configPath));
  for (const file of plan.files) {
    const previous = file.previous;
    assert.ok(previous);
    originals.set(file.path, await readFile(file.path));
    await assert.rejects(() => lstat(previous.backup!), { code: "ENOENT" });
  }
  const preview = describeInstallation(plan);
  assert.equal(preview.mode, "upgrade");
  assert.ok(preview.replaceFiles.some((file) => file.path === mod && file.backup === `${mod}.herdr-backup`));
  assert.deepEqual(preview.createFiles, []);
  await applyInstallation(plan);
  for (const file of plan.files) {
    assert.deepEqual(await readFile(file.path), file.data);
    assert.deepEqual(await readFile(file.previous!.backup!), originals.get(file.path));
  }
  assert.equal(await readFile(options.configPath!, "utf8"), "MY SETTINGS");
  assert.equal(await readFile(options.statePath!, "utf8"), "MY DATABASE");
  assert.equal(await readFile(extra, "utf8"), "KEEP THIS");
  const fragment = JSON.parse(await readFile(options.mcpOutput!, "utf8"));
  assert.ok(fragment.mcp.servers.orchestrator.command.includes(join(await realpath(options.root), "bin/herdr-orchestrator-mcp.js")));

  const next = await planInstallation({ ...options, upgrade: true, components: ["layout"] });
  assert.ok(next.files.every((file) => file.previous?.backup?.endsWith(".herdr-backup.1")));
  await applyInstallation(next);
  assert.equal(await readFile(`${mod}.herdr-backup`, "utf8"), "LOCAL MOD EDIT");
  assert.deepEqual(await readFile(`${mod}.herdr-backup.1`), await readFile(mod));
});

test("no-backup upgrade replaces listed files while retaining config, state, existing backups, and hard links", async () => {
  const options = await destinations();
  await applyInstallation(await planInstallation(options));
  const mod = join(options.herdrHome!, "mods/orchestration-new-menu/main.js");
  const skill = join(options.skillRoot!, "herdr-orchestrator/SKILL.md");
  const existingBackup = `${mod}.herdr-backup`;
  const linked = join(options.sandbox, "linked-content");
  await writeFile(mod, "LOCAL EDIT");
  await link(mod, linked);
  await writeFile(existingBackup, "OLD BACKUP");
  await writeFile(skill, "LOCAL SKILL");
  await writeFile(options.configPath!, "MY SETTINGS");
  await mkdir(join(options.sandbox, "state"));
  await writeFile(options.statePath!, "MY DATABASE");
  const plan = await planInstallation({ ...options, upgrade: true, noBackup: true });
  const preview = describeInstallation(plan);
  assert.equal(preview.backups, "disabled");
  assert.ok(preview.replaceFiles.some((file) => file.path === mod && !file.backup));
  assert.ok(plan.files.filter((file) => file.previous).every((file) => !file.previous?.backup));
  await applyInstallation(plan);
  assert.notEqual(await readFile(mod, "utf8"), "LOCAL EDIT");
  assert.notEqual(await readFile(skill, "utf8"), "LOCAL SKILL");
  assert.equal(await readFile(linked, "utf8"), "LOCAL EDIT");
  assert.equal(await readFile(existingBackup, "utf8"), "OLD BACKUP");
  await assert.rejects(() => lstat(`${mod}.herdr-backup.1`), { code: "ENOENT" });
  await assert.rejects(() => lstat(`${skill}.herdr-backup`), { code: "ENOENT" });
  assert.equal(await readFile(options.configPath!, "utf8"), "MY SETTINGS");
  assert.equal(await readFile(options.statePath!, "utf8"), "MY DATABASE");
});

test("no-backup mode remains bound to the preview and refuses changed targets", async () => {
  const options = { ...await destinations(), components: ["orchestrator"] as const };
  await assert.rejects(() => planInstallation({ ...options, noBackup: true }), /requires --upgrade/);
  await applyInstallation(await planInstallation(options));
  const noBackup = await planInstallation({ ...options, upgrade: true, noBackup: true });
  assert.notEqual(noBackup.fingerprint, (await planInstallation({ ...options, upgrade: true })).fingerprint);
  await assert.rejects(() => applyInstallation({ ...noBackup, options: { ...noBackup.options, noBackup: false } }), /contents changed/);
  await writeFile(options.mcpOutput!, "CHANGED AFTER PREVIEW");
  await assert.rejects(() => applyInstallation(noBackup), /inputs changed/);
  assert.equal(await readFile(options.mcpOutput!, "utf8"), "CHANGED AFTER PREVIEW");
  await assert.rejects(() => lstat(`${options.mcpOutput}.herdr-backup`), { code: "ENOENT" });
});

test("upgrade refuses changed targets and raced backup names before replacing anything", async () => {
  const options = { ...await destinations(), components: ["orchestrator"] as const };
  await applyInstallation(await planInstallation(options));
  const upgrade = { ...options, upgrade: true };
  const plan = await planInstallation(upgrade);
  await writeFile(options.mcpOutput!, "EDITED AFTER PREVIEW");
  await assert.rejects(() => applyInstallation(plan), /inputs changed/);
  for (const file of plan.files) {
    if (file.previous) await assert.rejects(() => lstat(file.previous!.backup!), { code: "ENOENT" });
  }
  const fresh = await planInstallation(upgrade);
  const replacement = fresh.files.find((file) => file.path === options.mcpOutput)!;
  await writeFile(replacement.previous!.backup!, "EXISTING BACKUP");
  await assert.rejects(() => applyInstallation(fresh), /inputs changed/);
  assert.equal(await readFile(options.mcpOutput!, "utf8"), "EDITED AFTER PREVIEW");
  assert.equal(await readFile(replacement.previous!.backup!, "utf8"), "EXISTING BACKUP");
});

test("upgrade rejects symlinks, non-file targets, and collisions with protected state or backup paths", async () => {
  const options = { ...await destinations(), components: ["orchestrator"] as const };
  await applyInstallation(await planInstallation(options));
  await unlink(options.mcpOutput!);
  const outside = join(options.sandbox, "unrelated.json");
  await writeFile(outside, "UNRELATED CONTENT");
  await symlink(outside, options.mcpOutput!);
  const linked = await planInstallation({ ...options, upgrade: true });
  assert.ok(linked.blockers.some((message) => message.includes("regular file")));
  await assert.rejects(() => applyInstallation(linked), /Install blocked/);
  assert.equal(await readFile(outside, "utf8"), "UNRELATED CONTENT");
  await unlink(options.mcpOutput!);
  await mkdir(options.mcpOutput!);
  assert.ok((await planInstallation({ ...options, upgrade: true })).blockers.some((message) => message.includes("regular file")));
  await assert.rejects(() => planInstallation({ ...options, upgrade: true, statePath: options.configPath! }), /overlap/);
  await assert.rejects(() => planInstallation({
    ...options, upgrade: true, mcpOutput: join(options.sandbox, "config/installation.json.herdr-backup"),
  }), /backup targets overlap/);
});

test("upgrade creates missing components and CLI previews without bypassing human confirmation", async () => {
  const options = await destinations();
  const plan = await planInstallation({ ...options, upgrade: true, components: ["orchestrator"] });
  assert.deepEqual(plan.blockers, []);
  assert.ok(plan.files.every((file) => !file.previous));
  await applyInstallation(plan);
  await loadOrchestratorConfig({ path: options.configPath! });
  const exec = promisify(execFile);
  const args = [
    resolve("scripts/install.ts"), "--upgrade", "--orchestrator",
    "--config-path", options.configPath!, "--state-path", options.statePath!, "--mcp-output", options.mcpOutput!,
  ];
  const preview = JSON.parse((await exec(process.execPath, args)).stdout);
  assert.deepEqual(preview.preservedFiles, [options.configPath]);
  assert.equal(preview.replaceFiles.length, 2);
  await assert.rejects(() => exec(process.execPath, [...args, "--apply"]), /human interactive terminal/);
  for (const file of preview.replaceFiles) await assert.rejects(() => lstat(file.backup), { code: "ENOENT" });
  const withoutBackups = JSON.parse((await exec(process.execPath, [...args, "--no-backup"])).stdout);
  assert.equal(withoutBackups.backups, "disabled");
  assert.ok(withoutBackups.replaceFiles.every((file: { backup?: string }) => !file.backup));
  await assert.rejects(() => exec(process.execPath, [...args, "--no-backup", "--apply"]), /human interactive terminal/);
  await assert.rejects(() => exec(process.execPath, [
    resolve("scripts/install.ts"), "--no-backup", "--orchestrator",
    "--config-path", options.configPath!, "--state-path", options.statePath!, "--mcp-output", options.mcpOutput!,
  ]), /requires --upgrade/);
});

test("upgrading an asset does not modify user files hard-linked to its old contents", async () => {
  const options = { ...await destinations(), components: ["layout"] as const };
  await applyInstallation(await planInstallation(options));
  const mod = join(options.herdrHome!, "mods/orchestration-new-menu/main.js");
  await writeFile(mod, "PRESERVE LINKED CONTENT");
  await mkdir(join(options.sandbox, "state"));
  await link(mod, options.statePath!);
  await applyInstallation(await planInstallation({ ...options, upgrade: true }));
  assert.equal(await readFile(options.statePath!, "utf8"), "PRESERVE LINKED CONTENT");
  assert.notEqual(await readFile(mod, "utf8"), "PRESERVE LINKED CONTENT");
});
