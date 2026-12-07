import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, realpath, lstat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { applyInstallation, planInstallation, mcpConfiguration, describeInstallation } from "../../src/distribution/install.ts";
import type { InstallOptions } from "../../src/distribution/install.ts";
import { SHIPPED_MODS } from "../../src/distribution/files.ts";
import { loadOrchestratorConfig } from "../../src/coordinator/config.ts";

async function destinations(): Promise<InstallOptions & { sandbox: string }> {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "orchestrator-install-")));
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
