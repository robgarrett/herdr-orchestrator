import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenCodeHerdrViewer } from "../../src/herdr/opencode-viewer.ts";
import { getOnlyFetch } from "../../src/herdr/opencode-reader.ts";
import { renderSessionViewer, safeTerminalText, statusReport, viewerTitleReport } from "../../src/herdr/viewer-renderer.ts";
import { harness, SESSION_ID } from "../helpers/opencode.ts";
import { FakeViewerTransport } from "../helpers/viewer.ts";
import type { AgentEvent } from "../../src/adapters/types.ts";

const VIEWER_ID = "11111111-1111-4111-8111-111111111111";

test("viewer preparation is read-only and opening only launches the dedicated viewer, not the native CLI", async () => {
  const h = harness();
  const transport = new FakeViewerTransport();
  const viewer = new OpenCodeHerdrViewer({ reader: h.adapter, transport });
  assert.equal(h.calls.length, 0);
  const session = await h.attach();
  const plan = await viewer.prepare(session, { id: "task", title: "Task" }, VIEWER_ID, { spaceId: "space-1" });
  assert.equal(transport.opened.length, 0);
  assert.ok(h.calls.every((call) => call.method === "GET"));
  assert.equal(plan.terminal.argv[0], process.execPath);
  assert.ok(plan.terminal.argv[1]?.endsWith("/src/herdr/opencode-viewer-cli.ts"));
  assert.ok(plan.terminal.argv.includes(`--session=${SESSION_ID}`));
  assert.equal(plan.terminal.labels?.["orchestrator.connection"], session.connectionId);
  await viewer.open(plan);
  await viewer.open(plan);
  assert.equal(transport.opened.length, 1);
  assert.ok(h.calls.every((call) => call.method === "GET"));
});

test("explicit parent is verified and supplies its space; a changed parent is refused", async () => {
  const h = harness();
  const transport = new FakeViewerTransport();
  transport.terminals.push({
    address: "tparent", state: "live", argv: ["main-agent"], labels: { "herdr.space": "space-1" },
    foreground: { pid: 456, argv: ["main-agent"] },
  });
  const viewer = new OpenCodeHerdrViewer({ reader: h.adapter, transport });
  const session = await h.attach();
  const plan = await viewer.prepare(session, { id: "task", title: "Task" }, VIEWER_ID, { parentAddress: "tparent" });
  const original = transport.terminals[0]!;
  assert.equal(plan.terminal.spaceId, "space-1");
  assert.equal(plan.terminal.parentAddress, "tparent");
  transport.terminals[0] = { ...transport.terminals[0]!, foreground: { pid: 999, argv: ["other-agent"] } };
  await assert.rejects(() => viewer.open(plan), /Parent terminal identity/);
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
  const viewer = new OpenCodeHerdrViewer({ reader: h.adapter, transport });
  const session = await h.attach();
  await assert.rejects(() => viewer.prepare(session, { id: "task", title: "Task" }, VIEWER_ID, {}), /space ID/);
  const plan = await viewer.prepare(session, { id: "task", title: "Task" }, VIEWER_ID, { spaceId: "space-1" });
  h.state.getFailure = { status: 404, tag: "SessionNotFoundError" };
  await assert.rejects(() => viewer.open(plan));
  h.state.getFailure = undefined;
  h.state.info.location.directory = "/moved";
  await assert.rejects(() => viewer.open(plan));
  h.state.info.location.directory = "/example";
  await assert.rejects(() => viewer.prepare(
    { ...session, connectionId: `opencode:${"0".repeat(64)}` },
    { id: "task", title: "Task" }, VIEWER_ID, { spaceId: "space-1" },
  ), /different server/);
  assert.equal(transport.opened.length, 0);
  assert.ok(h.calls.every((call) => call.method === "GET"));
});

test("tampered commands and conflicting viewer bindings are refused instead of launching another terminal", async () => {
  const h = harness();
  const transport = new FakeViewerTransport();
  const viewer = new OpenCodeHerdrViewer({ reader: h.adapter, transport });
  const plan = await viewer.prepare(await h.attach(), { id: "task", title: "Task" }, VIEWER_ID, { spaceId: "space-1" });
  await assert.rejects(() => viewer.open({ ...plan, terminal: { ...plan.terminal, argv: ["opencode", "--prompt=No"] } }), /viewer command/);
  await viewer.open(plan);
  transport.terminals[0] = { ...transport.terminals[0]!, foreground: { pid: 456, argv: ["shell"] } };
  await assert.rejects(() => viewer.open(plan), /identity changed/);
  assert.equal(transport.opened.length, 1);
  transport.terminals.push({ ...transport.terminals[0]!, address: "tv2" });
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
  const report = statusReport({ state: "unknown", message: "Not verified\x1b\x07" }, "Title\x1b]0;spoof\x07");
  assert.match(report, /^\x1b\]7501;state=blocked:app=opencode:/);
  assert.ok(report.endsWith("\x1b\\"));
  assert.ok(!report.includes("spoof\x07"));
  assert.match(statusReport({ state: "blocked", reason: "authentication" }, "Task"), /:kind=auth:/);
});

test("viewer terminal titles are readable, bounded, and cannot inject terminal commands", () => {
  assert.equal(viewerTitleReport("Layout Designer"), "\x1b]2;[viewer] Layout Designer\x1b\\");
  assert.equal(viewerTitleReport("  Runtime\n Engineer\t "), "\x1b]2;[viewer] Runtime Engineer\x1b\\");
  assert.equal(viewerTitleReport(" \t\n"), "\x1b]2;[viewer] OpenCode session\x1b\\");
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
