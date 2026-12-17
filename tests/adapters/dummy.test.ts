import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { DummyAdapter } from "../../src/adapters/dummy/index.ts";
import { DummyParentContext, DummyViewer } from "../../src/adapters/dummy/presentation.ts";
import { FakeViewerTransport, fixtureOwner } from "../helpers/viewer.ts";
import { createCoordinatorRuntime } from "../../src/coordinator/runtime.ts";
import type { OpenTerminalOptions } from "../../src/herdr/types.ts";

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
  `], { env: { ...process.env, XDG_STATE_HOME: directory } });
  assert.match(stdout, /earlier/);
  assert.doesNotMatch(stdout, /\x1b\]7501;state=done:/);
});

test("viewer checks ownership and rejects tampering before launching", async () => {
  const { directory } = await fixture();
  const previous = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = directory;
  try {
    const adapter = new DummyAdapter();
    const session = await adapter.createSession({ directory });
    class ReadyTransport extends FakeViewerTransport {
      override async openTerminal(options: OpenTerminalOptions) {
        const handle = await super.openTerminal(options);
        const terminal = this.terminals.at(-1)!;
        const status = { state: "idle", app: "dummy", title: "Test" };
        this.terminals[this.terminals.length - 1] = {
          ...terminal, status, records: { [session.sessionId]: status },
        };
        return handle;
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
