/**
 * Tests config-backed chooser data and launch wiring, including installation
 * references, disabled agents, space-derived titles, and non-agent menu actions.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readAgentMenu } from "../../src/herdr/agent-menu.ts";
import { runInNewContext } from "node:vm";

const { configuredChoices, loadConfiguredChoices } = await import(new URL(
  "../../herdr/mods/orchestration-new-menu/choices.js", import.meta.url,
).href);
const { sessionTitle } = await import(new URL(
  "../../herdr/mods/orchestration-new-menu/rename.js", import.meta.url,
).href);

test("agent menu reads only adapters keys, not allowed/default adapters or native defaults", async () => {
  const directory = await mkdtemp(join(tmpdir(), "orchestrator-menu-"));
  const path = join(directory, "orchestrator.jsonc");
  assert.deepEqual(await readAgentMenu(), { adapters: [], status: "missing" });
  assert.deepEqual((await readAgentMenu(path)).adapters, []);
  await writeFile(path, '{ "allowedAdapters": ["opencode"], "defaultAdapter": "opencode" }');
  assert.deepEqual(await readAgentMenu(path), { adapters: [], status: "ready" });
  await writeFile(path, `{
    // Hermes need not be registered as a worker to list its interactive program.
    "adapters": { "hermes": {}, "opencode": {} },
  }`);
  assert.deepEqual(await readAgentMenu(path), { adapters: ["hermes", "opencode"], status: "ready" });
  await writeFile(path, '{"adapters": {"private-secret": /* invalid');
  const result = await readAgentMenu(path);
  assert.deepEqual(result, { adapters: [], status: "unavailable" });
  assert.ok(!JSON.stringify(result).includes("private-secret"));
});

test("configured choices retain Herdr metadata, disable missing installs and never add detected-only programs", () => {
  const programs = [
    { key: "opencode", name: "OpenCode", icon: "icons/opencode.svg", tint: true, run: ["opencode"], installed: true },
    { key: "hermes", name: "Hermes", run: ["hermes"], installed: false },
    { key: "extra", name: "Other", run: ["extra"], installed: true },
  ];
  const choices = configuredChoices(["hermes", "opencode", "unknown", "opencode"], programs);
  assert.deepEqual(choices.map((choice: { key: string }) => choice.key), ["hermes", "opencode", "unknown"]);
  assert.equal(choices[0].installed, false);
  assert.equal(choices[1].icon, "icons/opencode.svg");
  assert.deepEqual(choices[1].run, ["opencode"]);
  assert.equal(choices[2].installed, false);
  assert.deepEqual(configuredChoices([], programs), []);
  assert.equal(configuredChoices(["invalid"], [{ key: "invalid", installed: true, run: [] }])[0].installed, false);
});

test("chooser uses the explicit installation config and literal argv, without remote config or shell evaluation", async () => {
  const calls: unknown[] = [];
  const installation = { node: "/local node", coordinator: "/source/bin/herdr-orchestrator.js", config: "/config/path with spaces.jsonc" };
  const choices = await loadConfiguredChoices({
    appHome: () => "/herdr",
    machine: "remote-machine",
    readTextFile: async (path: string) => {
      assert.equal(path, "/herdr/mods/orchestration-new-menu/installation.json");
      return JSON.stringify(installation);
    },
    exec: async (...args: unknown[]) => {
      calls.push(args);
      return { code: 0, stdout: '{"status":"ready","adapters":["opencode"]}' };
    },
    knownAgents: async (options: unknown) => {
      assert.deepEqual(options, { on: "remote-machine" });
      return [
        { key: "opencode", run: ["opencode", "--fixture"], installed: true },
        { key: "extra", run: ["extra"], installed: true },
      ];
    },
  });

  assert.deepEqual(choices.map((choice: { key: string }) => choice.key), ["opencode"]);
  assert.deepEqual(calls, [[installation.node, [
    installation.coordinator, "agent-menu", "--config", installation.config,
  ], { on: null, timeout: 5000 }]]);
});

test("configured dummy uses the local installed launcher rather than Herdr program detection", async () => {
  const installation = { node: "/node", coordinator: "/package/bin/herdr-orchestrator.js", config: "/config" };
  const load = (machine: string | null) => loadConfiguredChoices({
    appHome: () => "/herdr", machine, readTextFile: async () => JSON.stringify(installation),
    exec: async () => ({ code: 0, stdout: '{"status":"ready","adapters":["opencode","dummy"]}' }),
    knownAgents: async () => [{ key: "opencode", run: ["opencode"], installed: true }],
  });
  const local = await load(null);
  assert.equal(local[1].name, "Dummy");
  assert.equal(local[1].installed, true);
  assert.deepEqual(local[1].run, ["/node", "/package/bin/herdr-orchestrator.js", "dummy"]);
  const remote = await load("remote");
  assert.equal(remote[1].installed, false);
});

test("missing, empty and unreadable menu config never fall back to installed agents or cached choices", async () => {
  const base = {
    appHome: () => "/herdr", machine: null,
    readTextFile: async () => JSON.stringify({ node: "/node", coordinator: "/cli", config: "/config" }),
    exec: async () => ({ code: 0, stdout: '{"status":"ready","adapters":[]}' }),
    knownAgents: async () => { throw new Error("Must not detect agents for an empty config."); },
  };
  for (const overrides of [
    {}, { readTextFile: async () => null }, { readTextFile: async () => "invalid" },
    { exec: async () => ({ code: 1, stdout: "" }) },
    { exec: async () => ({ code: 0, stdout: '{"status":"unavailable","adapters":[]}' }) },
    { exec: async () => ({ code: 0, stdout: "invalid" }) },
  ]) assert.deepEqual(await loadConfiguredChoices({ ...base, ...overrides }), []);
  const unavailable = await loadConfiguredChoices({
    ...base,
    exec: async () => ({ code: 0, stdout: '{"status":"ready","adapters":["opencode"]}' }),
    knownAgents: async () => { throw new Error("Detection unavailable."); },
  });
  assert.equal(unavailable[0].installed, false);
});

test("read-only agent-menu CLI has no runtime/state side effects and accepts explicit JSONC", async () => {
  const directory = await mkdtemp(join(tmpdir(), "orchestrator-menu-cli-"));
  const config = join(directory, "config.jsonc");
  await writeFile(config, '{ "adapters": { "hermes": {} } /* comment */ }');
  const exec = promisify(execFile);
  const cli = resolve("src/cli/coordinator.ts");
  const result = await exec(process.execPath, [cli, "agent-menu", "--config", config], { cwd: directory });
  assert.deepEqual(JSON.parse(result.stdout), { status: "ready", adapters: ["hermes"] });
  const absent = await exec(process.execPath, [cli, "agent-menu"], { cwd: directory });
  assert.deepEqual(JSON.parse(absent.stdout), { status: "missing", adapters: [] });
  await assert.rejects(() => exec(process.execPath, [cli, "agent-menu", "--state", "/invalid/state"]));
  assert.deepEqual(await readdir(directory), ["config.jsonc"]);
});

test("chooser renders non-agent actions with no config and refuses disabled agent clicks", async () => {
  const source = await readFile(resolve("herdr/mods/orchestration-new-menu/main.js"), "utf8");
  const nodes: { id: string | undefined; children: unknown[]; handlers: Record<string, (...args: unknown[]) => void> }[] = [];
  const element = () => {
    const node = { id: undefined as string | undefined, children: [] as unknown[], handlers: {} as Record<string, (...args: unknown[]) => void> };
    nodes.push(node);
    const proxy: unknown = new Proxy({}, {
      get: (_target, key) => (...args: unknown[]) => {
        if (key === "id") node.id = args[0] as string;
        else if (key === "when" && args[0]) (args[1] as (el: unknown) => void)(proxy);
        else if (key === "child") node.children.push(args[0]);
        else if (key === "children") node.children.push(...args[0] as unknown[]);
        else if (key === "on_click" || key === "on_key_down") node.handlers[key] = args[0] as (...args: unknown[]) => void;
        return proxy;
      },
    });
    return proxy;
  };
  const calls: unknown[] = [];
  const overlays: unknown[] = [];
  const Menu = runInNewContext(`${source.replace(/^import .*;\n/gm, "").replace("export default class", "class")}\nNewMenu;`, {
    View: class {}, div: element, svg: element, image: element, h_flex: element, v_flex: element,
    InputState: { new: () => ({ value: () => "" }) }, Input: { new: element },
    checking: () => true, theme: () => ({}), props: () => ({ overlay: "popup" }),
    spaces: () => [{ id: "space-1", active: true, folder: "/original", tabs: [{ id: "tab-1" }] }],
    focused: () => ({ space: "space-1" }),
    panes: () => [{ tab: "tab-1", focused: true, cwd: "/live/repository" }],
    openOverlay: (options: unknown) => overlays.push(options),
    run: (...args: unknown[]) => calls.push(args), closeOverlay: () => {},
    sessionTitle, requestSessionRename: () => { throw new Error("An unnamed space must not request a rename."); },
    readTextFile: () => null, exec: () => null, appHome: () => "/herdr",
  });
  const menu = new Menu();
  menu.init({}, { focus_handle: () => ({ focus() {} }) });
  menu.render();
  assert.ok(nodes.some(node => node.id === "terminal"));
  assert.ok(nodes.some(node => node.id === "new-space"));
  assert.ok(nodes.some(node => node.id === "new-worktree"));
  assert.ok(nodes.some(node => node.id === "open-worktree"));
  assert.ok(!nodes.some(node => node.children.includes("Start an agent")));
  nodes.length = 0;
  menu.agents = configuredChoices(["opencode", "missing"], [
    { key: "opencode", name: "OpenCode", run: ["opencode"], installed: true },
  ]);
  menu.render();
  assert.ok(nodes.some(node => node.children.includes("not installed")));
  nodes.find(node => node.id === "agent-missing")!.handlers.on_click!();
  assert.equal(calls.length, 0);
  nodes.find(node => node.id === "agent-opencode")!.handlers.on_click!();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [["tab.new", { space: "space-1", argv: ["opencode"] }]]);
  for (const [id, action] of [["new-worktree", "new"], ["open-worktree", "open"]]) {
    nodes.find(node => node.id === id)!.handlers.on_click!();
    assert.deepEqual(JSON.parse(JSON.stringify(overlays.at(-1))), {
      mod: "worktree", kind: "dialog", width: action === "new" ? 460 : 560,
      height: action === "new" ? 280 : 480,
      props: { space: "space-1", folder: "/live/repository", action },
    });
  }
});

test("launching an agent titles its session after its space, and '~' or remote spaces pass no name", async () => {
  const source = await readFile(resolve("herdr/mods/orchestration-new-menu/main.js"), "utf8");
  const launch = (space: Record<string, unknown>) => {
    const calls: unknown[] = [];
    const renames: Record<string, unknown>[] = [];
    const Menu = runInNewContext(`${source.replace(/^import .*;\n/gm, "").replace("export default class", "class")}\nNewMenu;`, {
      View: class {}, InputState: { new: () => ({ value: () => "" }) },
      checking: () => true, props: () => ({ overlay: "popup" }),
      spaces: () => [{ active: true, ...space }], focused: () => ({ space: space.id }),
      run: (...args: unknown[]) => calls.push(args), closeOverlay: () => {},
      sessionTitle, requestSessionRename: (request: Record<string, unknown>) => renames.push(request),
      readTextFile: "read-text-file", exec: "exec", appHome: "app-home",
    });
    const menu = new Menu();
    menu.init({}, { focus_handle: () => ({ focus() {} }) });
    menu.start({ key: "opencode", installed: true, run: ["opencode", "--fixture"] });
    return { calls, renames };
  };
  const named = launch({ id: "space-1", name: "Payments" });
  assert.deepEqual(JSON.parse(JSON.stringify(named.calls)), [["tab.new", { space: "space-1", argv: ["opencode", "--fixture"] }]]);
  assert.equal(named.renames.length, 1);
  const request = named.renames[0]!;
  assert.equal((request.space as { id: string }).id, "space-1");
  assert.deepEqual((request.agent as { run: string[] }).run, ["opencode", "--fixture"]);
  assert.equal(typeof request.sinceMs, "number");
  // The generic statement is converted by the installed coordinator, not typed into the terminal.
  assert.equal(request.readTextFile, "read-text-file");
  assert.equal(request.exec, "exec");
  assert.equal(request.appHome, "app-home");
  for (const space of [
    { id: "space-1", name: "~" }, { id: "space-1" },
    { id: "space-1", name: "Payments", machine: "remote-machine" },
  ]) {
    const skipped = launch(space);
    assert.equal(skipped.calls.length, 1);
    assert.deepEqual(skipped.renames, []);
  }
});

test("worktree folder follows terminal focus or selected-space tab membership, not the original folder or another space", async () => {
  const source = await readFile(resolve("herdr/mods/orchestration-new-menu/main.js"), "utf8");
  let focus: { space: string; cwd: string | null } | null = { space: "selected", cwd: "/focused/repository" };
  let allPanes = [
    { tab: "elsewhere", focused: true, cwd: "/wrong/repository" },
    { tab: "selected-tab", focused: false, cwd: "/selected/repository" },
  ];
  const Menu = runInNewContext(`${source.replace(/^import .*;\n/gm, "").replace("export default class", "class")}\nNewMenu;`, {
    View: class {}, focused: () => focus, panes: () => allPanes,
  });
  const menu = new Menu();
  const space = { id: "selected", folder: "/original/non-repo", tabs: [{ id: "selected-tab" }] };
  assert.equal(menu.worktreeFolder(space), "/focused/repository");
  focus = { space: "another-space", cwd: "/other/focused-repository" };
  assert.equal(menu.worktreeFolder(space), "/selected/repository");
  focus = null; // Overlay focus must not force use of the original folder.
  assert.equal(menu.worktreeFolder(space), "/selected/repository");
  allPanes.push({ tab: "selected-tab", focused: true, cwd: "/selected/focused-split" });
  assert.equal(menu.worktreeFolder(space), "/selected/focused-split");
  allPanes = [{ tab: "elsewhere", focused: true, cwd: "/wrong/repository" }];
  assert.equal(menu.worktreeFolder(space), "/original/non-repo");
  assert.equal(menu.worktreeFolder({ id: "empty", tabs: [] }), undefined);
  assert.equal(menu.worktreeFolder(undefined), undefined);
});

test("both + buttons use the config-backed chooser, preserving terminal/space/worktree actions", async () => {
  const layout = JSON.parse(await readFile(resolve("herdr/layouts/orchestration.json"), "utf8"));
  assert.match(JSON.stringify(layout), /orchestration-tabs/);
  const tabs = await readFile(resolve("herdr/mods/orchestration-tabs/main.js"), "utf8");
  const sidebar = await readFile(resolve("herdr/mods/orchestration-agents/new-agent.js"), "utf8");
  assert.match(tabs, /mod: "orchestration-new-menu"/);
  assert.match(sidebar, /mod: "orchestration-new-menu"/);
  const menu = await readFile(resolve("herdr/mods/orchestration-new-menu/main.js"), "utf8");
  for (const label of ["Terminal", "New space", "New worktree", "Open worktree"]) assert.ok(menu.includes(label));
});
