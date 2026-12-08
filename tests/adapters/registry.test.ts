/**
 * Tests shipped adapter registration and explicit product lookup, ensuring
 * capability inspection does not connect to native services.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { AdapterNotImplementedError } from "../../src/adapters/errors.ts";
import { createAdapterRegistry } from "../../src/adapters/index.ts";
import { AdapterRegistry } from "../../src/adapters/registry.ts";
import { ScaffoldAdapter } from "../../src/adapters/scaffold-adapter.ts";

test("registers only the shipped OpenCode adapter without connecting", () => {
  const registry = createAdapterRegistry();
  assert.deepEqual(registry.list().map((adapter) => adapter.id), [
    "opencode",
  ]);
  for (const adapter of registry.list()) {
    assert.equal(adapter.capabilities().createSession, true);
    assert.equal(adapter.capabilities().events, adapter.id === "opencode");
    assert.equal(typeof adapter.watch, adapter.id === "opencode" ? "function" : "undefined");
  }
});

test("accepts future products without extending a hard-coded product union", () => {
  const registry = new AdapterRegistry();
  const adapter = new ScaffoldAdapter("another-agent", "Another agent");
  registry.register(adapter);
  assert.equal(registry.get("another-agent"), adapter);
});

test("refuses duplicate, empty, and missing adapter registrations", () => {
  const registry = createAdapterRegistry();
  assert.throws(() => registry.register(new ScaffoldAdapter("opencode", "Duplicate")), /already registered/);
  assert.throws(() => registry.register(new ScaffoldAdapter(" ", "Empty")), /non-empty/);
  assert.throws(() => registry.get("missing"), /No adapter/);
});

test("all placeholder lifecycle operations reject rather than simulate success", async () => {
  for (const adapter of [new ScaffoldAdapter("future", "Future")]) {
    const session = { adapterId: adapter.id, sessionId: "native-session", directory: "/example" };
    const operations = [
      () => adapter.createSession({ directory: "/example" }),
      () => adapter.resumeSession(session),
      () => adapter.sendPrompt(session, "Example task"),
      () => adapter.getStatus(session),
      () => adapter.getMessages(session),
      () => adapter.interrupt(session),
    ];
    for (const operation of operations) {
      await assert.rejects(operation, (error: unknown) => {
        assert.ok(error instanceof AdapterNotImplementedError);
        assert.equal(error.adapterId, adapter.id);
        return true;
      });
    }
  }
});
