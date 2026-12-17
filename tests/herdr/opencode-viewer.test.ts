/**
 * Tests OpenCode viewer identity, parent binding, read-only rendering, and
 * cancellation, including rejection of tampered launches and terminal controls.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenCodeHerdrViewer } from "../../src/adapters/opencode/herdr/opencode-viewer.ts";
import { getOnlyFetch } from "../../src/herdr/session-reader.ts";
import { renderSessionViewer, safeTerminalText, statusReport, viewerTitleReport } from "../../src/herdr/viewer-renderer.ts";
import { harness, SESSION_ID } from "../helpers/opencode.ts";
import { FakeViewerTransport } from "../helpers/viewer.ts";
import type { AgentEvent } from "../../src/adapters/types.ts";
import { createHash } from "node:crypto";
import type { TerminalSnapshot } from "../../src/herdr/types.ts";
import { parentFingerprint } from "../../src/herdr/parent-context.ts";

const VIEWER_ID = "11111111-1111-4111-8111-111111111111";
const parent: TerminalSnapshot = {
  address: "tparent", state: "live", argv: ["main-agent"], createdAtMs: 1000,
  labels: { "herdr.space": "space-1" }, foreground: { pid: 456, argv: ["main-agent"] },
  status: { app: "opencode", state: "idle", title: "Coordinator" },
  records: { ses_main: { app: "opencode", state: "idle", title: "Coordinator" } },
};
const task = {
  id: "task", title: "Task", owner: {
    id: "owner-main",
    session: {
      adapterId: "opencode", sessionId: "ses_main", directory: "/example",
      connectionId: `opencode:${createHash("sha256").update("http://127.0.0.1:4096").digest("hex")}`,
    },
    presentation: { parentAddress: "tparent", spaceId: "space-1", fingerprint: parentFingerprint(parent) },
  },
};

function viewerFor(h: ReturnType<typeof harness>, transport: FakeViewerTransport) {
  if (!transport.terminals.some((terminal) => terminal.address === parent.address)) transport.terminals.push(structuredClone(parent));
  return new OpenCodeHerdrViewer({
    transport,
    reader: {
      attachSession: (id, directory) => id === "ses_main"
        ? Promise.resolve({ ...task.owner.session, directory }) : h.adapter.attachSession(id, directory),
    },
  });
}

test("viewer preparation is read-only and opening only launches the dedicated viewer, not the native CLI", async () => {
  const h = harness();
  const transport = new FakeViewerTransport();
  const viewer = viewerFor(h, transport);
  assert.equal(h.calls.length, 0);
  const session = await h.attach();
  const plan = await viewer.prepare(session, task, VIEWER_ID, {});
  assert.equal(transport.opened.length, 0);
  assert.ok(h.calls.every((call) => call.method === "GET"));
  assert.equal(plan.terminal.argv[0], process.execPath);
  assert.ok(plan.terminal.argv[1]?.endsWith("/src/adapters/opencode/herdr/opencode-viewer-cli.ts"));
  assert.ok(plan.terminal.argv.includes(`--session=${SESSION_ID}`));
  assert.equal(plan.terminal.labels?.["orchestrator.connection"], session.connectionId);
  await viewer.open(plan);
  await viewer.open(plan);
  assert.equal(transport.opened.length, 1);
  assert.ok(h.calls.every((call) => call.method === "GET"));
});

test("interactive presentation targets the existing session and authenticated server without sending work", async () => {
  const h = harness();
  class ReadyTransport extends FakeViewerTransport {
    override async openTerminal(options: Parameters<FakeViewerTransport["openTerminal"]>[0]) {
      const handle = await super.openTerminal(options);
      const terminal = this.terminals[0]!;
      this.terminals[0] = {
        ...terminal, status: { app: "opencode", state: "idle" },
        foreground: { pid: 123, argv: ["/opt/bin/opencode", "--server", "http://127.0.0.1:4096", "-s", SESSION_ID] },
      };
      return handle;
    }
  }
  const transport = new ReadyTransport();
  const viewer = new OpenCodeHerdrViewer({
    transport, reader: h.adapter, interactive: true,
    verifyOwner: async () => {},
    discover: async () => ({
      url: "http://127.0.0.1:4096",
      auth: { type: "basic", username: "opencode", password: "synthetic-secret" },
    }),
  });
  const session = await h.attach();
  const plan = await viewer.prepare(session, task, VIEWER_ID, {});
  assert.equal(plan.mode, "interactive");
  assert.ok(plan.terminal.argv[1]?.endsWith("/opencode-terminal-cli.ts"));
  assert.ok(plan.terminal.argv.includes(`--session=${SESSION_ID}`));
  assert.ok(plan.terminal.argv.includes("--endpoint=http://127.0.0.1:4096"));
  assert.ok(!JSON.stringify(plan).includes("synthetic-secret"));
  await viewer.open(plan);
  await viewer.open(plan);
  assert.equal(transport.opened.length, 1);
  assert.ok(h.calls.every((call) => call.method === "GET"));
  assert.equal(h.calls.some((call) => call.url.pathname.endsWith("/prompt")), false);
  transport.terminals[0] = {
    ...transport.terminals[0]!,
    records: { ses_other: { app: "opencode", state: "idle" } },
  };
  await assert.rejects(() => viewer.find(plan), /identity changed/);
});

test("interactive presentation refuses a different server before creating a terminal", async () => {
  const h = harness();
  const transport = new FakeViewerTransport();
  const viewer = new OpenCodeHerdrViewer({
    transport, reader: h.adapter, interactive: true, verifyOwner: async () => {},
    discover: async () => ({ url: "http://127.0.0.1:4097", auth: undefined }),
  });
  const session = await h.attach();
  await assert.rejects(() => viewer.prepare(session, task, VIEWER_ID, {}), /cannot verify this server/);
  assert.equal(transport.opened.length, 0);
});

test("interactive launch is not acknowledged when the native terminal exits before readiness", async () => {
  class ExitedTransport extends FakeViewerTransport {
    override async openTerminal(options: Parameters<FakeViewerTransport["openTerminal"]>[0]) {
      const handle = await super.openTerminal(options);
      this.terminals[0] = { ...this.terminals[0]!, state: "finished" };
      return handle;
    }
  }
  const h = harness();
  const transport = new ExitedTransport();
  const viewer = new OpenCodeHerdrViewer({
    transport, reader: h.adapter, interactive: true, verifyOwner: async () => {},
    discover: async () => ({ url: "http://127.0.0.1:4096", auth: undefined }),
  });
  const plan = await viewer.prepare(await h.attach(), task, VIEWER_ID, {});
  await assert.rejects(() => viewer.open(plan), /exited before readiness/);
  assert.equal(transport.opened.length, 1);
});

test("saved legacy viewer plans remain inspectable but cannot relaunch obsolete entrypoints", async () => {
  const h = harness();
  const transport = new FakeViewerTransport();
  const viewer = viewerFor(h, transport);
  const plan = await viewer.prepare(await h.attach(), task, VIEWER_ID, {});
  const legacy = { ...plan, terminal: {
    ...plan.terminal, argv: plan.terminal.argv.map((arg, index) => index === 1
      ? arg.replace("/adapters/opencode/herdr/", "/herdr/") : arg),
  } };
  const handle = await transport.openTerminal(legacy.terminal); // Synthetic terminal, no process launched.
  assert.deepEqual(await viewer.find(legacy, handle), handle);
  await assert.rejects(() => viewer.open(legacy), /not the approved/);
  assert.equal(transport.opened.length, 1);
});

test("an OpenCode worker can nest under a separately verified coordinator product", async () => {
  const h = harness();
  const transport = new FakeViewerTransport();
  const owner = { ...task.owner, session: {
    adapterId: "fixture", sessionId: "fixture-main", directory: "/example", connectionId: "fixture-server",
  } };
  let checks = 0;
  const viewer = new OpenCodeHerdrViewer({
    transport, reader: h.adapter,
    verifyOwner: async (actual) => { assert.deepEqual(actual, owner); checks++; },
  });
  const plan = await viewer.prepare(await h.attach(), { ...task, owner }, VIEWER_ID, {});
  await viewer.open(plan);
  assert.equal(transport.opened[0]?.parentAddress, "tparent");
  assert.equal(checks, 3);
});

test("explicit parent is verified and supplies its space; a changed parent is refused", async () => {
  const h = harness();
  const transport = new FakeViewerTransport();
  transport.terminals.push(structuredClone(parent));
  const viewer = viewerFor(h, transport);
  const session = await h.attach();
  const plan = await viewer.prepare(session, task, VIEWER_ID, { parentAddress: "tparent" });
  const original = transport.terminals[0]!;
  assert.equal(plan.terminal.spaceId, "space-1");
  assert.equal(plan.terminal.parentAddress, "tparent");
  transport.terminals[0] = { ...transport.terminals[0]!, foreground: { pid: 999, argv: ["other-agent"] } };
  await assert.rejects(() => viewer.open(plan), /Parent needs rebinding/);
  assert.equal(transport.opened.length, 0);
  transport.terminals[0] = original;
  await viewer.open(plan);
  await viewer.open(plan);
  assert.equal(transport.opened.length, 1);
  assert.equal(transport.opened[0]?.parentAddress, "tparent");
  assert.equal(transport.opened[0]?.spaceId, "space-1");
});

test("viewer refuses missing sessions, moved directories, wrong authorities, and unspecified locations", async () => {
  const h = harness();
  const transport = new FakeViewerTransport();
  const viewer = viewerFor(h, transport);
  const session = await h.attach();
  await assert.rejects(() => viewer.prepare(session, { id: "task", title: "Task" }, VIEWER_ID, {}), /Parent needs rebinding/);
  const plan = await viewer.prepare(session, task, VIEWER_ID, { spaceId: "space-1" });
  h.state.getFailure = { status: 404, tag: "SessionNotFoundError" };
  await assert.rejects(() => viewer.open(plan));
  h.state.getFailure = undefined;
  h.state.info.location.directory = "/moved";
  await assert.rejects(() => viewer.open(plan));
  h.state.info.location.directory = "/example";
  await assert.rejects(() => viewer.prepare(
    { ...session, connectionId: `opencode:${"0".repeat(64)}` },
    task, VIEWER_ID, { spaceId: "space-1" },
  ), /different server/);
  assert.equal(transport.opened.length, 0);
  assert.ok(h.calls.every((call) => call.method === "GET"));
});

test("tampered commands and conflicting viewer bindings are refused instead of launching another terminal", async () => {
  const h = harness();
  const transport = new FakeViewerTransport();
  const viewer = viewerFor(h, transport);
  const plan = await viewer.prepare(await h.attach(), task, VIEWER_ID, { spaceId: "space-1" });
  await assert.rejects(() => viewer.open({ ...plan, terminal: { ...plan.terminal, argv: ["opencode", "--prompt=No"] } }), /viewer command/);
  await viewer.open(plan);
  transport.terminals[1] = { ...transport.terminals[1]!, foreground: { pid: 456, argv: ["shell"] } };
  await assert.rejects(() => viewer.open(plan), /identity changed/);
  assert.equal(transport.opened.length, 1);
  transport.terminals.push({ ...transport.terminals[1]!, address: "tv2" });
  await assert.rejects(() => viewer.find(plan), /Multiple terminals/);
});

test("viewer HTTP transport rejects all mutations before they reach the upstream service", async () => {
  let requests = 0;
  const readonly = getOnlyFetch(async (input) => {
    const request = new Request(input);
    requests++;
    assert.equal(request.method, "GET");
    assert.equal(request.redirect, "error");
    return new Response("{}");
  });
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    await assert.rejects(() => readonly("http://localhost/api/session", { method }), /GET requests only/);
  }
  assert.equal(requests, 0);
  await readonly("http://localhost/api/session/existing", { redirect: "error" });
  assert.equal(requests, 1);
});

test("viewer renders projected history/events using GET only, without creating sessions or resending prompts", async () => {
  const h = harness();
  h.state.events = [
    { type: "server.connected", id: "connected", data: {} },
    {
      type: "session.text.ended", id: "text", created: 3_000,
      data: { sessionID: SESSION_ID, assistantMessageID: "msg_updated", ordinal: 0, text: "Updated" },
    },
  ];
  const output: string[] = [];
  await renderSessionViewer({
    reader: h.adapter, session: await h.attach(), title: "Task",
    signal: new AbortController().signal, write: (text) => output.push(text),
  });
  assert.ok(h.calls.every((call) => call.method === "GET"));
  assert.equal(output[0], "\x1b]2;[viewer] Task\x1b\\");
  assert.ok(output.join("").includes("An example answer"));
  assert.ok(output.join("").includes("Disconnected"));
  assert.equal(h.calls.some((call) => call.url.pathname.endsWith("/prompt")), false);
  assert.equal(h.calls.some((call) => call.url.pathname.endsWith("/interrupt")), false);
});

test("disconnecting the viewer cancels only the event subscription and preserves the native session", async () => {
  const h = harness();
  h.state.events = [{ type: "server.connected", id: "connected", data: {} }];
  h.state.keepEventStreamOpen = true;
  const controller = new AbortController();
  const reader = {
    getStatus: h.adapter.getStatus.bind(h.adapter),
    getMessages: h.adapter.getMessages.bind(h.adapter),
    async *watch(session: Parameters<typeof h.adapter.watch>[0], signal: AbortSignal): AsyncIterable<AgentEvent> {
      for await (const event of h.adapter.watch(session, signal)) {
        yield event;
        controller.abort(); // Synthetic viewer close after observing its initial event.
      }
    },
  };
  await renderSessionViewer({ reader, session: await h.attach(), title: "Task", signal: controller.signal, write: () => {} });
  assert.equal(h.calls.find((call) => call.url.pathname === "/api/event")?.signal.aborted, true);
  assert.ok(h.calls.every((call) => call.method === "GET"));
  assert.equal((await h.adapter.getStatus(await h.attach())).state, "idle");
});

test("transcript text cannot inject terminal controls; unknown state is never reported as idle", () => {
  assert.equal(safeTerminalText("Text\x1b]7501;state=idle\x07\r\nNext"), "Text]7501;state=idle\nNext");
  const report = statusReport({ state: "unknown", message: "Not verified\x1b\x07" }, "Title\x1b]0;spoof\x07", "opencode");
  assert.match(report, /^\x1b\]7501;state=blocked:app=opencode:/);
  assert.ok(report.endsWith("\x1b\\"));
  assert.ok(!report.includes("spoof\x07"));
  assert.match(statusReport({ state: "blocked", reason: "authentication" }, "Task"), /:kind=auth:/);
});

test("viewer terminal titles are readable, bounded, and cannot inject terminal commands", () => {
  assert.equal(viewerTitleReport("Layout Designer"), "\x1b]2;[viewer] Layout Designer\x1b\\");
  assert.equal(viewerTitleReport("  Runtime\n Engineer\t "), "\x1b]2;[viewer] Runtime Engineer\x1b\\");
  assert.equal(viewerTitleReport(" \t\n"), "\x1b]2;[viewer] Agent session\x1b\\");
  const malicious = "Name\x07\x1b\\\x1b]2;spoof\x07\r\n\u202e";
  const title = viewerTitleReport(malicious);
  assert.equal((title.match(/\x1b/g) ?? []).length, 2);
  assert.ok(!title.includes("\x07"));
  assert.ok(!title.includes("\r"));
  assert.ok(!title.includes("\n"));
  assert.ok(!title.includes("\u202e"));
  const longTitle = viewerTitleReport("😀".repeat(200)).slice("\x1b]2;".length, -2);
  assert.ok(Buffer.byteLength(longTitle) <= 192);
  assert.ok(!longTitle.includes("\uFFFD"));
  const report = statusReport({ state: "idle" }, "Layout Designer");
  const encodedTitle = report.match(/:title=([^:]+)/)![1]!;
  assert.equal(Buffer.from(encodedTitle, "base64").toString(), "[viewer] Layout Designer");
});
