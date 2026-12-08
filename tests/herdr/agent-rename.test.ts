/**
 * Tests launch-time session discovery, adapter-routed renaming, chooser title
 * rules, and CLI validation while refusing ambiguous or unsupported targets.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { renameLaunchedAgent } from "../../src/herdr/agent-rename.ts";
import { ScaffoldAdapter } from "../../src/adapters/scaffold-adapter.ts";
import type { AgentCapabilities, AgentSession } from "../../src/adapters/types.ts";
import type { TerminalSnapshot } from "../../src/herdr/types.ts";

const { sessionTitle, requestSessionRename } = await import(new URL(
  "../../herdr/mods/orchestration-new-menu/rename.js", import.meta.url,
).href);

class RenamableAdapter extends ScaffoldAdapter {
  readonly renames: [string, string][] = [];
  override capabilities(): AgentCapabilities {
    return { ...super.capabilities(), renameSession: true };
  }
  async renameSession(sessionId: string, title: string): Promise<AgentSession> {
    this.renames.push([sessionId, title]);
    return { adapterId: this.id, sessionId, directory: "/example" };
  }
}

function snapshot(overrides: Partial<TerminalSnapshot> = {}): TerminalSnapshot {
  return {
    address: "t1", state: "live", argv: ["opencode"],
    labels: { "herdr.space": "space-1" }, createdAtMs: 1_000,
    status: { state: "working", app: "opencode" },
    records: { ses_new1: { state: "working", app: "opencode", title: "OpenCode" } },
    ...overrides,
  };
}

/** Pages are consumed in order; the last page repeats for later polls. */
const transportOf = (pages: TerminalSnapshot[][]) => ({
  listTerminals: async () => (pages.length > 1 ? pages.shift()! : pages[0]!),
});

const timeOf = () => {
  let now = 0;
  return { clock: () => now, sleep: async (ms: number) => { now += ms; } };
};

test("waits for the launched agent's session report, then renames it through its product adapter", async () => {
  const adapter = new RenamableAdapter("opencode", "OpenCode");
  const resolved: string[] = [];
  const outcome = await renameLaunchedAgent(
    { spaceId: "space-1", title: "Payments", sinceMs: 1_000, program: "opencode" },
    {
      transport: transportOf([[], [snapshot({ records: {} })], [snapshot()]]),
      resolveAdapter: (id) => { resolved.push(id); return adapter; },
      ...timeOf(),
    });
  assert.deepEqual(outcome, { status: "renamed", terminal: "t1" });
  assert.deepEqual(adapter.renames, [["ses_new1", "Payments"]]);
  assert.deepEqual(resolved, ["opencode"]);
});

test("other spaces, pre-launch, finished, non-reporting, and other-program terminals are never renamed", async () => {
  const adapter = new RenamableAdapter("opencode", "OpenCode");
  const { status: _status, ...noStatus } = snapshot({ address: "t4" });
  const { createdAtMs: _created, ...noCreated } = snapshot({ address: "t6" });
  const outcome = await renameLaunchedAgent(
    { spaceId: "space-1", title: "Payments", sinceMs: 1_000, program: "opencode", timeoutMs: 1_000, pollMs: 500 },
    {
      transport: transportOf([[
        snapshot({ labels: { "herdr.space": "space-2" } }),
        snapshot({ address: "t2", createdAtMs: 999 }),
        snapshot({ address: "t3", state: "finished" }),
        noStatus,
        snapshot({ address: "t5", argv: ["another-agent"] }),
        noCreated,
      ]]),
      resolveAdapter: () => adapter, ...timeOf(),
    });
  assert.deepEqual(outcome, { status: "not-found" });
  assert.deepEqual(adapter.renames, []);
});

test("two reporting candidates or two native session records are refused, never guessed", async () => {
  const adapter = new RenamableAdapter("opencode", "OpenCode");
  const context = { resolveAdapter: () => adapter, ...timeOf() };
  const request = { spaceId: "space-1", title: "Payments", sinceMs: 1_000 } as const;
  assert.deepEqual(
    await renameLaunchedAgent(request, { ...context, transport: transportOf([[snapshot(), snapshot({ address: "t2" })]]) }),
    { status: "ambiguous" });
  assert.deepEqual(
    await renameLaunchedAgent(request, {
      ...context,
      transport: transportOf([[snapshot({ records: {
        ses_new1: { state: "working", app: "opencode" }, ses_new2: { state: "idle", app: "opencode" },
      } })]]),
    }),
    { status: "ambiguous", terminal: "t1" });
  assert.deepEqual(adapter.renames, []);
});

test("unconfigured products and adapters without rename support are unsupported, not errors", async () => {
  const request = { spaceId: "space-1", title: "Payments", sinceMs: 1_000 } as const;
  assert.deepEqual(
    await renameLaunchedAgent(request, { transport: transportOf([[snapshot()]]), resolveAdapter: () => undefined, ...timeOf() }),
    { status: "unsupported", terminal: "t1" });
  assert.deepEqual(
    await renameLaunchedAgent(request, {
      transport: transportOf([[snapshot()]]),
      resolveAdapter: () => new ScaffoldAdapter("opencode", "OpenCode"), ...timeOf(),
    }),
    { status: "unsupported", terminal: "t1" });
});

test("invalid rename requests are rejected before any terminal listing", async () => {
  const transport = { listTerminals: async (): Promise<readonly TerminalSnapshot[]> => { throw new Error("Must not list terminals."); } };
  const context = { transport, resolveAdapter: () => undefined, ...timeOf() };
  const valid = { spaceId: "space-1", title: "Payments", sinceMs: 1_000 };
  for (const request of [
    { ...valid, spaceId: "bad space!" }, { ...valid, title: " " }, { ...valid, title: "bad\u001btitle" },
    { ...valid, sinceMs: -1 }, { ...valid, sinceMs: 1.5 },
    { ...valid, timeoutMs: 0 }, { ...valid, timeoutMs: 700_000 }, { ...valid, pollMs: 0 },
  ]) await assert.rejects(() => renameLaunchedAgent(request, context));
});

test("the session is titled after its space, and '~', unnamed, or remote spaces pass no name", () => {
  assert.equal(sessionTitle({ id: "s", name: "Payments" }), "Payments");
  assert.equal(sessionTitle({ id: "s", name: " Payments " }), "Payments");
  assert.equal(sessionTitle({ id: "s", name: "~" }), null);
  assert.equal(sessionTitle({ id: "s", name: "" }), null);
  assert.equal(sessionTitle({ id: "s" }), null);
  assert.equal(sessionTitle(undefined), null);
  assert.equal(sessionTitle({ id: "s", name: "Payments", machine: "remote-machine" }), null);
});

test("the rename request uses the explicit installation config and literal argv", async () => {
  const calls: unknown[] = [];
  const installation = { node: "/local node", coordinator: "/source/bin/herdr-orchestrator.js", config: "/config/path with spaces.jsonc" };
  await requestSessionRename({
    appHome: () => "/herdr",
    readTextFile: async (path: string) => {
      assert.equal(path, "/herdr/mods/orchestration-new-menu/installation.json");
      return JSON.stringify(installation);
    },
    exec: async (...args: unknown[]) => { calls.push(args); return { code: 0, stdout: "" }; },
    space: { id: "space-1", name: "Payments" },
    agent: { key: "opencode", run: ["opencode", "--fixture"] },
    sinceMs: 1234,
  });
  assert.deepEqual(calls, [[installation.node, [
    installation.coordinator, "agent-rename", "--config", installation.config,
    "--space", "space-1", "--title", "Payments", "--since", "1234", "--program", "opencode",
  ], { on: null, timeout: 60000 }]]);
});

test("skipped titles, missing/invalid installation, and command failures never run or throw", async () => {
  const base = {
    appHome: () => "/herdr",
    readTextFile: async () => JSON.stringify({ node: "/node", coordinator: "/cli", config: "/config" }),
    exec: async () => { throw new Error("Must not run the coordinator."); },
    agent: { key: "opencode", run: ["opencode"] },
    sinceMs: 1234,
  };
  await requestSessionRename({ ...base, space: { id: "space-1", name: "~" } });
  await requestSessionRename({ ...base, space: { id: "space-1", name: "Payments" }, readTextFile: async () => null });
  await requestSessionRename({ ...base, space: { id: "space-1", name: "Payments" }, readTextFile: async () => "invalid" });
  await requestSessionRename({
    ...base, space: { id: "space-1", name: "Payments" },
    readTextFile: async () => JSON.stringify({ node: "relative/node", coordinator: "/cli", config: "/config" }),
  });
  // A rejected launch is swallowed: renaming is best-effort presentation.
  await requestSessionRename({ ...base, space: { id: "space-1", name: "Payments" } });
});

test("agent-rename CLI validates arguments and creates no state before terminal or adapter I/O", async () => {
  const directory = await mkdtemp(join(tmpdir(), "orchestrator-rename-cli-"));
  const config = join(directory, "config.jsonc");
  await writeFile(config, '{ "adapters": { "opencode": {} } }');
  const exec = promisify(execFile);
  const cli = resolve("src/cli/coordinator.ts");
  const run = (args: string[]) => exec(process.execPath, [cli, "agent-rename", "--config", config, ...args], { cwd: directory });
  await assert.rejects(() => run(["--title", "Payments", "--since", "0"]), /requires/);
  await assert.rejects(() => run(["--space", "space-1", "--title", "Payments", "--since", "0", "--state", "/invalid"]), /accepts only/);
  await assert.rejects(() => run(["--space", "space-1", "--title", "Payments", "--since", "not-a-number"]), /timestamp/);
  assert.deepEqual(await readdir(directory), ["config.jsonc"]);
});
