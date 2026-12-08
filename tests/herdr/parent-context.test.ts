/**
 * Tests explicit coordinator-parent verification from session reports and
 * terminal identity rather than current focus or shared-space assumptions.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenCodeParentContext } from "../../src/adapters/opencode/herdr/parent-context.ts";
import { parentFingerprint } from "../../src/herdr/parent-context.ts";
import { OpenCodeHerdrViewer } from "../../src/adapters/opencode/herdr/opencode-viewer.ts";
import { FakeViewerTransport } from "../helpers/viewer.ts";
import type { TerminalSnapshot } from "../../src/herdr/types.ts";
import type { AgentSession } from "../../src/adapters/types.ts";

const main: AgentSession = {
  adapterId: "opencode", sessionId: "ses_main", directory: "/example", connectionId: `opencode:${"a".repeat(64)}`,
};
const terminal = (address = "tparent", sessionId = main.sessionId): TerminalSnapshot => ({
  address, state: "live", argv: ["shell"], createdAtMs: 1000,
  labels: { "herdr.space": "space-1" }, foreground: { pid: 456, argv: ["opencode"] },
  status: { state: "idle", app: "opencode", title: "Main" },
  records: { [sessionId]: { state: "idle", app: "opencode", title: "Main" } },
});

test("parent binding distinguishes two coordinators in the same space without reading focus", async () => {
  const transport = new FakeViewerTransport();
  transport.terminals.push(terminal(), terminal("tother", "ses_other"));
  const resolver = new OpenCodeParentContext(transport);
  const binding = await resolver.bind(main, { parentAddress: "tparent" });
  assert.equal(binding.spaceId, "space-1");
  assert.equal(binding.fingerprint, parentFingerprint(transport.terminals[0]!));
  await assert.rejects(() => resolver.bind(main, { parentAddress: "tother" }), /Parent needs rebinding/);
  await assert.rejects(() => resolver.bind(main, { spaceId: "space-1" }), /Parent needs rebinding/);
  await assert.rejects(() => resolver.bind(main, { parentAddress: "remote/tparent" }), /Parent needs rebinding/);
});

test("stale, ambiguous, missing and root-mismatched session reports fail closed with the same foreground PID", async () => {
  const transport = new FakeViewerTransport();
  const resolver = new OpenCodeParentContext(transport);
  const original = terminal();
  const variants: TerminalSnapshot[] = [
    { ...original, records: { ses_other: { app: "opencode", state: "idle", title: "Main" } } },
    { ...original, records: { ...original.records, ses_other: { app: "opencode", state: "idle", title: "Main" } } },
    { ...original, records: {} },
    { ...original, status: { app: "opencode", state: "idle", title: "Another session" } },
    { ...original, status: { app: "another-product", state: "idle", title: "Main" } },
    { ...original, state: "finished" },
  ];
  const { foreground: _fg, ...noForeground } = original;
  const { createdAtMs: _created, ...noCreation } = original;
  variants.push(noForeground, noCreation);
  for (const candidate of variants) {
    transport.terminals.splice(0, transport.terminals.length, candidate);
    await assert.rejects(() => resolver.bind(main, { parentAddress: "tparent" }), /Parent needs rebinding/);
  }
  transport.terminals.splice(0, transport.terminals.length, original);
  await assert.rejects(() => resolver.bind(main, { parentAddress: "tparent", spaceId: "space-2" }), /Parent needs rebinding/);
  assert.equal(transport.opened.length, 0);
});

test("binding ignores normal status/title changes but captures process, creation and space changes", async () => {
  const first = terminal();
  const second = {
    ...first, status: { app: "opencode", state: "working", title: "Renamed" },
    records: { ses_main: { app: "opencode", state: "working", title: "Renamed" } },
  };
  assert.equal(parentFingerprint(first), parentFingerprint(second));
  assert.notEqual(parentFingerprint(first), parentFingerprint({ ...first, createdAtMs: 2000 }));
  assert.notEqual(parentFingerprint(first), parentFingerprint({ ...first, foreground: { pid: 789, argv: ["opencode"] } }));
  assert.notEqual(parentFingerprint(first), parentFingerprint({ ...first, labels: { "herdr.space": "space-2" } }));
});

test("viewer revalidates owner session after planning and again after terminal enumeration before launch", async () => {
  const transport = new FakeViewerTransport();
  transport.terminals.push(terminal());
  const binding = await new OpenCodeParentContext(transport).bind(main, { parentAddress: "tparent" });
  const owner = { id: "main-owner", session: main, presentation: binding };
  const worker = { ...main, sessionId: "ses_worker" };
  let attaches = 0;
  const viewer = new OpenCodeHerdrViewer({
    transport, reader: { attachSession: async (sessionId, directory) => {
      attaches++;
      return { ...main, sessionId, directory };
    } },
  });
  const plan = await viewer.prepare(worker, { id: "task", title: "Worker", owner },
    "11111111-1111-4111-8111-111111111111", {});
  transport.terminals[0] = terminal("tparent", "ses_other");
  await assert.rejects(() => viewer.open(plan), /Parent needs rebinding/);
  assert.equal(transport.opened.length, 0);
  transport.terminals[0] = terminal();
  transport.listTerminals = async () => {
    const beforeSwitch = structuredClone(transport.terminals);
    transport.terminals[0] = terminal("tparent", "ses_other");
    return beforeSwitch;
  };
  await assert.rejects(() => viewer.open(plan), /Parent needs rebinding/);
  assert.equal(transport.opened.length, 0);
  assert.ok(attaches > 0); // All native access in this test is the read-only attach stub.
});
