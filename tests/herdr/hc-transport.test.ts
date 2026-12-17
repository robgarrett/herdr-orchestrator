/**
 * Tests the hc transport's literal command arguments, response validation, and
 * local terminal operations using a fake subprocess runner.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { NodeCommandRunner } from "../../src/herdr/command-runner.ts";
import type { CommandResult, CommandRunner } from "../../src/herdr/command-runner.ts";
import { HcTerminalTransport } from "../../src/herdr/hc-transport.ts";

const rawTerminal = (address = "t1") => ({ address, state: "live", argv: ["fixture-agent"], labels: {},
  foreground: { pid: 123, argv: ["fixture-agent"] }, status: { state: "idle", app: "fixture-agent" } });
const result = (value: unknown, exitCode = 0): CommandResult => ({ exitCode, stdout: JSON.stringify(value), stderr: "" });

class FakeRunner implements CommandRunner {
  calls: { executable: string; args: readonly string[] }[] = [];
  responses: CommandResult[] = [];
  async run(executable: string, args: readonly string[]) {
    this.calls.push({ executable, args });
    const response = this.responses.shift();
    if (!response) throw new Error("Unexpected command");
    return response;
  }
}

test("starts a persistent local terminal with labels and literal argv", async () => {
  const runner = new FakeRunner();
  runner.responses.push(result({ address: "t1", state: "live", agent: "fixture-agent", turn: 0 }));
  const transport = new HcTerminalTransport(runner);
  const handle = await transport.openTerminal({
    name: "example", directory: "/project with spaces", argv: ["fixture-agent", "--name=$(not a shell)"],
    spaceId: "space-1", parentAddress: "t9", labels: { "fleet.domain": "example" },
  });
  const args = runner.calls[0]?.args ?? [];
  assert.equal(handle.address, "t1");
  assert.match(handle.tabId ?? "", /^tb[0-9a-f]{32}$/);
  assert.deepEqual(args.slice(0, 9), ["run", "--bg", "--json", "--name", "example", "--cwd", "/project with spaces", "--no-notify", "--parent"]);
  assert.ok(args.includes("--outlive-parent"));
  assert.ok(args.includes("herdr.space=space-1"));
  assert.deepEqual(args.slice(-3), ["--", "fixture-agent", "--name=$(not a shell)"]);
  assert.ok(!args.includes("--rm"));
  assert.ok(!args.includes("--keep"));
});

test("creates a hidden, unparented terminal when no presentation context is supplied", async () => {
  const runner = new FakeRunner();
  runner.responses.push(result(rawTerminal()));
  const handle = await new HcTerminalTransport(runner).openTerminal({ name: "example", directory: "/project", argv: ["fixture-agent"] });
  assert.ok(runner.calls[0]?.args.includes("--no-parent"));
  assert.equal(handle.tabId, undefined);
});

test("finished launch responses remain inspectable and are not silently retried", async () => {
  const runner = new FakeRunner();
  runner.responses.push(result({ ...rawTerminal(), state: "finished" }));
  await assert.rejects(() => new HcTerminalTransport(runner).openTerminal({ name: "example", directory: "/project", argv: ["fixture-agent"] }), /t1/);
  assert.equal(runner.calls.length, 1);
});

test("rejects malformed or nonlocal launch identities", async () => {
  const runner = new FakeRunner();
  runner.responses.push(result({ address: "remote/t1", state: "live" }));
  await assert.rejects(() => new HcTerminalTransport(runner).openTerminal({ name: "example", directory: "/project", argv: ["fixture-agent"] }), /launch response/);
});

test("only not_found is absence; malformed and failed reads stay errors", async () => {
  const runner = new FakeRunner();
  const transport = new HcTerminalTransport(runner);
  runner.responses.push(result({}, 3));
  assert.equal(await transport.getTerminal("t1"), undefined);
  runner.responses.push({ exitCode: 7, stdout: "private prompt", stderr: "private detail" });
  await assert.rejects(() => transport.getTerminal("t1"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /exit 7/);
    assert.ok(!error.message.includes("private"));
    return true;
  });
  runner.responses.push(result({ ...rawTerminal(), status: { state: 42 } }));
  await assert.rejects(() => transport.getTerminal("t1"), /status/);
  runner.responses.push(result(rawTerminal("t2")));
  await assert.rejects(() => transport.getTerminal("t1"), /different terminal/);
  runner.responses.push({ exitCode: 0, stdout: "private prompt, not JSON", stderr: "" });
  await assert.rejects(() => transport.getTerminal("t1"), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /Invalid JSON/);
    assert.ok(!error.message.includes("private prompt"));
    return true;
  });
});

test("lists authoritative local terminal snapshots and skips remote PIDs", async () => {
  const runner = new FakeRunner();
  runner.responses.push(result({ terminals: [{ address: "remote/t2" }, { address: "t1" }, { address: "t3" }] }),
    result(rawTerminal()), result({}, 3));
  const terminals = await new HcTerminalTransport(runner).listTerminals();
  assert.equal(terminals.length, 1);
  assert.equal(terminals[0]?.foreground?.pid, 123);
  assert.equal(runner.calls.length, 3);
});

test("preserves an explicitly reported parent terminal identity", async () => {
  const runner = new FakeRunner();
  runner.responses.push(result({ ...rawTerminal(), parent: "tparent" }));
  const terminal = await new HcTerminalTransport(runner).getTerminal("t1");
  assert.equal(terminal?.parentAddress, "tparent");
});

test("preserves keyed session reports and creation identity for verified parent binding", async () => {
  const runner = new FakeRunner();
  runner.responses.push(result({
    ...rawTerminal(), created_ms: 1000,
    status: { state: "working", app: "opencode", title: "Main" },
    records: { ses_main: { state: "working", app: "opencode", title: "Main" } },
  }));
  const snapshot = await new HcTerminalTransport(runner).getTerminal("t1");
  assert.equal(snapshot?.createdAtMs, 1000);
  assert.equal(snapshot?.records?.ses_main?.title, "Main");
  assert.equal(snapshot?.status?.title, "Main");
  runner.responses.push(result({ ...rawTerminal(), records: { ses_main: { state: 123 } } }));
  await assert.rejects(() => new HcTerminalTransport(runner).getTerminal("t1"), /Invalid hc status record/);
});

test("conditional sends preserve the prompt as one argument and never force input", async () => {
  const runner = new FakeRunner();
  runner.responses.push(result({ turn: 1 }));
  await new HcTerminalTransport(runner).sendText("t1", "--force; $(still text)\nnext line", "idle");
  assert.deepEqual(runner.calls[0]?.args, ["send", "--json", "--if", "idle", "--", "t1", "--force; $(still text)\nnext line"]);
});

test("interrupt reports uncertainty instead of claiming success or killing a process", async () => {
  const runner = new FakeRunner();
  const transport = new HcTerminalTransport(runner);
  for (const outcome of ["stopped", "exited"]) {
    runner.responses.push(result({ outcome }));
    await transport.interrupt("t1");
  }
  for (const outcome of ["still_working", "unknown"]) {
    runner.responses.push(result({ outcome }));
    await assert.rejects(() => transport.interrupt("t1"), /did not confirm/);
  }
  assert.ok(runner.calls.every((call) => call.args[0] === "interrupt"));
});

test("does not execute invalid names, remote addresses, or empty programs", async () => {
  const runner = new FakeRunner();
  const transport = new HcTerminalTransport(runner);
  await assert.rejects(() => transport.getTerminal("remote/t1"), /local/);
  await assert.rejects(() => transport.openTerminal({ name: "bad name", directory: "/project", argv: ["fixture-agent"] }), /valid terminal/);
  await assert.rejects(() => transport.openTerminal({ name: "example", directory: "/project", argv: [] }), /program/);
  await assert.rejects(() => transport.openTerminal({ name: "example", directory: "/project", argv: ["echo command; another-command"] }), /shell syntax/);
  assert.deepEqual(runner.calls, []);
});

test("Node runner uses literal arguments, captures exit status, and redacts spawn errors", async () => {
  const runner = new NodeCommandRunner();
  const literal = "$(not executed); literal text";
  const echoed = await runner.run(process.execPath, ["-e", "process.stdout.write(process.argv[1])", literal]);
  assert.equal(echoed.stdout, literal);
  assert.equal(echoed.exitCode, 0);
  const failed = await runner.run(process.execPath, ["-e", "process.exitCode = 7"]);
  assert.equal(failed.exitCode, 7);
  await assert.rejects(() => runner.run("/nonexistent/herdr-test-executable", ["private prompt"]), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.ok(!error.message.includes("private prompt"));
    return true;
  });
});
