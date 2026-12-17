import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { DummyAdapter } from "../../src/adapters/dummy/index.ts";
import { DummyFleet } from "../../src/adapters/dummy/fleet.ts";
import { DummyParentContext, DummyViewer } from "../../src/adapters/dummy/presentation.ts";
import { FakeViewerTransport, fixtureOwner } from "../helpers/viewer.ts";
import { createCoordinatorRuntime } from "../../src/coordinator/runtime.ts";
import type { OpenTerminalOptions } from "../../src/herdr/types.ts";
import type { Task } from "../../src/coordinator/types.ts";

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "herdr-dummy-"));
  const adapter = new DummyAdapter(join(directory, "dummy.sqlite"));
  const session = await adapter.createSession({ directory, title: "Test", instructions: "Instructions" });
  return { directory, adapter, session };
}

test("dummy persists sessions, exact echoes, receipts, cursors, and renames across instances", async () => {
  const { directory, adapter, session } = await fixture();
  const receipt = await adapter.sendPrompt(session, "Hello, dummy?");
  const other = new DummyAdapter(adapter.path);
  assert.deepEqual(await other.attachSession(session.sessionId, directory), session);
  await other.resumeSession(session);
  assert.equal(await other.getPromptOutcome(session, receipt), "succeeded");
  assert.equal(await other.getPromptOutcome(session, { ...receipt, createdAt: receipt.createdAt + 1 }), "unknown");
  assert.deepEqual(await other.getStatus(session), { state: "idle" });
  const first = await other.getMessages(session, { limit: 2 });
  assert.deepEqual(first.messages.map(message => message.text), ["Instructions", "Hello, dummy?"]);
  assert.ok(first.nextCursor);
  const cursor = first.nextCursor;
  const next = await other.getMessages(session, { cursor });
  assert.deepEqual(next.messages.map(message => message.text), ["Hello, dummy?"]);
  const different = await other.createSession({ directory });
  await assert.rejects(() => other.getMessages(different, { cursor }), /cursor/);
  await assert.rejects(() => other.attachSession(session.sessionId, "/wrong"), /identity/);
  await other.renameSession(session.sessionId, "Renamed");
  assert.equal(await adapter.title(session), "Renamed");
});

test("dummy simulates working, blocking, completion, failure and interruption with exact receipts", async () => {
  const { adapter, session } = await fixture();
  const first = await adapter.sendPrompt(session, "/work\n\nCoordinator report instructions");
  assert.equal((await adapter.getStatus(session)).state, "working");
  assert.equal(await adapter.getPromptOutcome(session, first), "pending");
  await assert.rejects(() => adapter.sendPrompt(session, "overlap"), /already/);
  await adapter.interrupt(session);
  assert.equal(await adapter.getPromptOutcome(session, first), "interrupted");
  const blocked = await adapter.sendPrompt(session, "/block permission");
  assert.deepEqual(await adapter.getStatus(session), { state: "blocked", reason: "permission", message: "Simulated request", pendingRequests: [{ category: "permission", summary: "Simulated request" }] });
  await adapter.complete(session);
  assert.equal(await adapter.getPromptOutcome(session, blocked), "succeeded");
  const failed = await adapter.sendPrompt(session, "/fail");
  assert.equal(await adapter.getPromptOutcome(session, failed), "failed");
  assert.equal((await adapter.getStatus(session)).state, "error");
  const next = await adapter.sendPrompt(session, "recover");
  assert.equal(await adapter.getPromptOutcome(session, next), "succeeded");
  assert.equal(await adapter.getPromptOutcome(session, first), "interrupted");
});

test("event subscribers receive changes from another adapter and can cancel independently", async () => {
  const { adapter, session } = await fixture();
  const controller = new AbortController();
  const events = adapter.watch(session, controller.signal)[Symbol.asyncIterator]();
  assert.equal((await events.next()).value?.type, "status");
  await new DummyAdapter(adapter.path).sendPrompt(session, "watched");
  const received = [];
  for (let i = 0; i < 4; i++) received.push((await events.next()).value);
  assert.deepEqual(received.map(event => event?.type), ["message", "status", "message", "status"]);
  controller.abort();
  assert.equal((await events.next()).done, true);
});

test("interactive CLI echoes input and persists it for a separate process", async () => {
  const directory = await mkdtemp(join(tmpdir(), "herdr-dummy-cli-"));
  const cli = resolve("src/cli/coordinator.ts");
  const run = promisify(execFile);
  const { stdout } = await run(process.execPath, ["--input-type=module", "-e", `
    import { spawn } from "node:child_process";
    const child = spawn(process.execPath, [${JSON.stringify(cli)}, "dummy"], { stdio: ["pipe", "pipe", "inherit"], cwd: ${JSON.stringify(directory)} });
    child.stdout.pipe(process.stdout);
    child.stdin.end("hello from terminal\\n/q\\n");
    child.on("exit", code => { process.exitCode = code; });
  `], { env: { ...process.env, XDG_STATE_HOME: directory } });
  assert.match(stdout, /hello from terminal/);
  const sessionId = stdout.match(/Dummy session (dummy_[a-f0-9]+)/)?.[1];
  assert.ok(sessionId);
  const adapter = new DummyAdapter(join(directory, "herdr-orchestrator/dummy.sqlite"));
  const session = await adapter.attachSession(sessionId, await realpath(directory));
  assert.deepEqual((await adapter.getMessages(session)).messages.map(message => message.text), ["hello from terminal", "hello from terminal"]);
});

test("worker commands report missing Herdr identity without breaking the interactive session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "herdr-dummy-no-parent-"));
  const run = promisify(execFile);
  const { stdout, stderr } = await run(process.execPath, ["--input-type=module", "-e", `
    import { spawn } from "node:child_process";
    const child = spawn(process.execPath, [${JSON.stringify(resolve("src/cli/coordinator.ts"))}, "dummy"], { stdio: ["pipe", "pipe", "pipe"] });
    child.stdout.pipe(process.stdout);
    child.stderr.pipe(process.stderr);
    child.stdin.end("/spawn /work\\nhello afterwards\\n/q\\n");
    child.on("exit", code => { process.exitCode = code; });
  `], { env: { ...process.env, XDG_STATE_HOME: directory, HC_TERMINAL_ID: "" } });
  assert.match(stderr, /require a local Herdr terminal/);
  assert.match(stdout, /hello afterwards/);
});

test("terminal reports completed turns once without changing the adapter's idle state", { timeout: 10000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "herdr-dummy-done-"));
  const child = spawn(process.execPath, [resolve("src/cli/coordinator.ts"), "dummy"], {
    cwd: directory, env: { ...process.env, XDG_STATE_HOME: directory }, stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { errors += chunk; });
  while (!output.includes("Dummy session ")) await once(child.stdout, "data");
  child.stdin.write("hello\n");
  await sleep(500);
  child.stdin.write("/work\n");
  await sleep(300);
  child.stdin.write("/done\n");
  await sleep(500);
  child.stdin.end("/q\n");
  const [code] = await once(child, "close");
  assert.equal(code, 0, errors);
  const rootStates = [...output.matchAll(/\x1b\]7501;state=([^:]+):app=dummy:[^\x1b]*\x1b\\/g)]
    .map(match => match[0]!.includes(":id=") ? undefined : match[1]).filter(Boolean);
  assert.deepEqual(rootStates, ["idle", "done", "working", "done"]);
  const sessionId = output.match(/Dummy session (dummy_[a-f0-9]+)/)?.[1];
  assert.ok(sessionId);
  const adapter = new DummyAdapter(join(directory, "herdr-orchestrator/dummy.sqlite"));
  const session = await adapter.attachSession(sessionId, await realpath(directory));
  assert.deepEqual(await adapter.getStatus(session), { state: "idle" });
});

test("opening existing dummy history does not report an old turn as newly done", async () => {
  const directory = await mkdtemp(join(tmpdir(), "herdr-dummy-history-"));
  const adapter = new DummyAdapter(join(directory, "herdr-orchestrator/dummy.sqlite"));
  const session = await adapter.createSession({ directory });
  await adapter.sendPrompt(session, "earlier");
  const cli = resolve("src/adapters/dummy/terminal-cli.ts");
  const run = promisify(execFile);
  const { stdout } = await run(process.execPath, ["--input-type=module", "-e", `
    import { spawn } from "node:child_process";
    const child = spawn(process.execPath, ${JSON.stringify([cli, `--session=${session.sessionId}`, `--directory=${directory}`, `--connection=${session.connectionId}`])}, { stdio: ["pipe", "pipe", "inherit"] });
    child.stdout.pipe(process.stdout);
    child.stdin.end("/q\\n");
    child.on("exit", code => { process.exitCode = code; });
  `], { env: { ...process.env, XDG_STATE_HOME: join(directory, "different-state-home") } });
  assert.match(stdout, /earlier/);
  assert.doesNotMatch(stdout, /\x1b\]7501;state=done:/);
});

test("Dummy fleet uses stdio MCP, verified parent ownership, isolated state, and nested workers", { timeout: 30000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "herdr-dummy-mcp-"));
  const previous = { xdg: process.env.XDG_STATE_HOME, path: process.env.PATH, terminal: process.env.HC_TERMINAL_ID };
  process.env.XDG_STATE_HOME = directory;
  process.env.PATH = `${directory}:${previous.path ?? ""}`;
  process.env.HC_TERMINAL_ID = "tmain";
  const adapter = new DummyAdapter();
  const main = await adapter.createSession({ directory });
  const status = { state: "idle", app: "dummy", title: "Dummy" };
  const argv = [process.execPath, resolve("bin/herdr-orchestrator.js"), "dummy"];
  const terminals = join(directory, "terminals.json");
  await writeFile(terminals, JSON.stringify([{
    address: "tmain", state: "live", argv, foreground: { pid: process.pid, argv }, created_ms: 1,
    labels: { "herdr.space": "test-space" }, status, records: { [main.sessionId]: status },
  }]));
  const hc = join(directory, "hc");
  await writeFile(hc, `#!${process.execPath}
import { readFileSync, writeFileSync } from "node:fs";
const path = ${JSON.stringify(terminals)};
const terminals = JSON.parse(readFileSync(path, "utf8"));
const args = process.argv.slice(2);
if (args[0] === "get") {
  const terminal = terminals.find(item => item.address === args.at(-1));
  if (!terminal) process.exit(3);
  console.log(JSON.stringify(terminal));
} else if (args[0] === "ls") {
  console.log(JSON.stringify({ terminals }));
} else if (args[0] === "run") {
  const labels = {};
  for (let i = 0; i < args.indexOf("--"); i++) if (args[i] === "--label") {
    const label = args[++i], split = label.indexOf("=");
    labels[label.slice(0, split)] = label.slice(split + 1);
  }
  const argv = args.slice(args.indexOf("--") + 1);
  const session = argv.find(item => item.startsWith("--session=")).slice("--session=".length);
  const status = { state: "idle", app: "dummy", title: "Worker" };
  const terminal = { address: "tworker" + terminals.length, state: "live", argv, foreground: { pid: 4321, argv },
    parent: args[args.indexOf("--parent") + 1], labels, status, records: { [session]: status }, created_ms: 2 };
  terminals.push(terminal);
  writeFileSync(path, JSON.stringify(terminals));
  console.log(JSON.stringify(terminal));
} else process.exit(2);
`);
  await chmod(hc, 0o700);
  const otherConfig = join(directory, "other-config.json");
  await writeFile(otherConfig, JSON.stringify({ defaultAdapter: "dummy", allowedAdapters: ["dummy"] }));
  const other = await createCoordinatorRuntime({ configPath: otherConfig, statePath: join(directory, "other.sqlite") });
  const unrelated = await other.engine.submit({ directory, title: "Unrelated", brief: "/work" });
  const fleet = new DummyFleet(main);
  try {
    const parent = JSON.parse(await readFile(terminals, "utf8")) as { foreground: { pid: number } }[];
    parent[0]!.foreground.pid = process.pid + 1;
    await writeFile(terminals, JSON.stringify(parent));
    await assert.rejects(() => new DummyFleet(main).start(), /foreground process/);
    parent[0]!.foreground.pid = process.pid;
    await writeFile(terminals, JSON.stringify(parent));
    await fleet.start();
    const submit = async () => await fleet.call("coordinator_submit", {
      directory, title: "Worker", brief: "/work", adapterId: "dummy", coordinatorSessionId: main.sessionId, worktree: false,
    }) as Task;
    const first = await submit();
    await fleet.call("coordinator_tick");
    const opened = await fleet.call("coordinator_get", { taskId: first.id }) as Task;
    assert.equal(opened.viewer?.phase, "open");
    assert.equal(opened.viewer?.plan.terminal.parentAddress, "tmain");
    assert.equal(opened.viewer?.plan.terminal.spaceId, "test-space");
    assert.equal(opened.owner?.session.sessionId, main.sessionId);
    assert.equal(opened.worktree, undefined);
    assert.ok(opened.session);
    assert.equal((await adapter.getStatus(opened.session)).state, "working");
    const second = await submit();
    await fleet.call("coordinator_tick");
    const third = await submit();
    await fleet.call("coordinator_tick");
    assert.equal((await fleet.call("coordinator_get", { taskId: third.id }) as Task).status, "queued");
    await adapter.complete(opened.session);
    await fleet.call("coordinator_fleet_tick");
    assert.equal((await fleet.call("coordinator_get", { taskId: first.id }) as Task).status, "review");
    assert.ok((await fleet.call("coordinator_get", { taskId: third.id }) as Task).session);
    assert.ok((await fleet.call("coordinator_get", { taskId: second.id }) as Task).session);
    assert.equal((await other.engine.getTask(unrelated.id))?.status, "queued");
    assert.equal((await other.engine.getTask(unrelated.id))?.session, undefined);
    const snapshots = JSON.parse(await readFile(terminals, "utf8")) as { parent?: string; labels: Record<string, string> }[];
    assert.equal(snapshots.filter(item => item.parent === "tmain").length, 3);
    assert.ok(snapshots.slice(1).every(item => item.labels["herdr.space"] === "test-space"));
  } finally {
    await fleet.close();
    other.store.close();
    if (previous.xdg === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = previous.xdg;
    if (previous.path === undefined) delete process.env.PATH; else process.env.PATH = previous.path;
    if (previous.terminal === undefined) delete process.env.HC_TERMINAL_ID; else process.env.HC_TERMINAL_ID = previous.terminal;
  }
});

test("viewer checks ownership and rejects tampering before launching", async () => {
  const { directory } = await fixture();
  const previous = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = directory;
  try {
    const adapter = new DummyAdapter();
    const session = await adapter.createSession({ directory });
    class ReadyTransport extends FakeViewerTransport {
      missingForeground = true;
      override async openTerminal(options: OpenTerminalOptions) {
        const handle = await super.openTerminal(options);
        const terminal = this.terminals.at(-1)!;
        const status = { state: "idle", app: "dummy", title: "Test" };
        this.terminals[this.terminals.length - 1] = {
          ...terminal, status, records: { [session.sessionId]: status },
        };
        return handle;
      }
      override async getTerminal(address: string) {
        const terminal = await super.getTerminal(address);
        if (terminal && this.missingForeground) {
          this.missingForeground = false;
          const { foreground: _foreground, ...withoutForeground } = terminal;
          return withoutForeground;
        }
        return terminal;
      }
    }
    const transport = new ReadyTransport();
    let verifies = 0;
    const viewer = new DummyViewer(transport, async () => { verifies++; });
    const plan = await viewer.prepare(session, { id: "task", title: "Task", owner: fixtureOwner }, "01234567-89ab-cdef-0123-456789abcdef", {});
    assert.equal(plan.mode, "interactive");
    await assert.rejects(() => viewer.open({ ...plan, terminal: { ...plan.terminal, argv: ["different"] } }), /plan/);
    await assert.rejects(() => viewer.prepare(session, { id: "task", title: "Task", owner: fixtureOwner }, plan.id, { parentAddress: "tother" }), /conflicts/);
    assert.equal(transport.opened.length, 0);
    assert.equal(verifies, 1);
    const handle = await viewer.open(plan);
    assert.deepEqual(await viewer.find(plan, handle), handle);
    assert.deepEqual(await viewer.open(plan), handle);
    assert.equal(transport.opened.length, 1);
    const parentStatus = { state: "idle", app: "dummy", title: "Main" };
    const argv = [process.execPath, resolve("bin/herdr-orchestrator.js"), "dummy"];
    transport.terminals.push({
      address: "tmain", state: "live", argv, foreground: { pid: 123, argv }, createdAtMs: 1,
      labels: { "herdr.space": "space-1" }, status: parentStatus, records: { [session.sessionId]: parentStatus },
    });
    const binding = await new DummyParentContext(transport).bind(session, { parentAddress: "tmain" });
    assert.equal(binding.spaceId, "space-1");
    await assert.rejects(() => new DummyParentContext(transport).bind(session, { parentAddress: "tmissing" }), /Parent needs rebinding/);
  } finally {
    if (previous === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previous;
  }
});

test("coordinator dispatches, refreshes and interrupts dummy workers without a model", async () => {
  const directory = await mkdtemp(join(tmpdir(), "herdr-dummy-engine-"));
  const configPath = join(directory, "orchestrator.json");
  await writeFile(configPath, JSON.stringify({
    defaultAdapter: "dummy", allowedAdapters: ["dummy"], adapters: { dummy: {} },
  }));
  const previous = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = directory;
  try {
    const runtime = await createCoordinatorRuntime({ configPath, statePath: join(directory, "coordinator.sqlite") });
    try {
      const task = await runtime.engine.submit({ title: "Echo", brief: "hello worker", directory });
      await runtime.engine.dispatch(task.id);
      const completed = await runtime.engine.refresh(task.id);
      assert.equal(completed.status, "review");
      const messages = await runtime.engine.getMessages(task.id);
      assert.ok(messages.messages.some(message => message.role === "assistant" && message.text.startsWith("hello worker")));
      const pending = await runtime.engine.submit({ title: "Blocked", brief: "/block question", directory });
      await runtime.engine.dispatch(pending.id);
      const blocked = await runtime.engine.refresh(pending.id);
      assert.equal(blocked.status, "waiting-for-user");
      const interrupted = await runtime.engine.interrupt(pending.id);
      assert.equal(interrupted.interruptRequested, true);
      assert.equal((await runtime.engine.refresh(pending.id)).status, "review");
    } finally { runtime.store.close(); }
  } finally {
    if (previous === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previous;
  }
});
