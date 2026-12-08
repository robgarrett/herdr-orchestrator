/**
 * Tests lazy OpenCode connection discovery and endpoint handling, including
 * concurrent callers, without depending on a running native agent service.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpenCodeConnectionProvider } from "../../src/adapters/opencode/connection.ts";
import { json } from "../helpers/opencode.ts";

test("discovery is lazy and shares one healthy endpoint across concurrent callers", async () => {
  let discoveries = 0;
  const provider = createOpenCodeConnectionProvider({
    discover: async (options) => {
      discoveries++;
      assert.equal(options?.version, undefined, "discovery must accept the installed service without a version filter");
      return { url: "http://127.0.0.1:4096", auth: undefined };
    },
    fetch: async () => { throw new Error("Should not request anything merely to construct a client"); },
  });
  assert.equal(discoveries, 0);
  const [first, second] = await Promise.all([provider(), provider()]);
  assert.equal(first, second);
  assert.equal(discoveries, 1);
});

test("missing services are not started; a later explicit call can retry discovery", async () => {
  let discoveries = 0;
  const provider = createOpenCodeConnectionProvider({ discover: async () => { discoveries++; return undefined; } });
  await assert.rejects(provider, /No running OpenCode service/);
  await assert.rejects(provider, /No running OpenCode service/);
  assert.equal(discoveries, 2);
});

test("explicit endpoints do not discover services and normalize their authority", async () => {
  const first = createOpenCodeConnectionProvider({ baseUrl: "http://localhost:4096", discover: async () => { throw new Error("No discovery"); } });
  const second = createOpenCodeConnectionProvider({ baseUrl: "http://localhost:4096/" });
  assert.equal((await first()).id, (await second()).id);
  assert.notEqual((await first()).id, (await createOpenCodeConnectionProvider({ baseUrl: "https://another.example" })()).id);
});

test("rejects URL credentials, insecure remote endpoints, and unexpected URL parts", async () => {
  for (const baseUrl of ["https://user:secret@example.com", "http://remote.example", "file:///private", "https://example.com?token=x", "https://example.com#token"]) {
    await assert.rejects(createOpenCodeConnectionProvider({ baseUrl }));
  }
});

test("authentication stays in headers and requests never follow redirects", async () => {
  const calls: Request[] = [];
  const provider = createOpenCodeConnectionProvider({
    discover: async () => ({ url: "http://localhost:4096", auth: { type: "basic", username: "fixture", password: "fixture-password" } }),
    headers: { "x-test": "fixture" },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      calls.push(request);
      return json({ data: {} });
    },
  });
  const { client, id } = await provider();
  await client.session.active();
  assert.equal(calls[0]?.headers.get("authorization"), `Basic ${Buffer.from("fixture:fixture-password").toString("base64")}`);
  assert.equal(calls[0]?.headers.get("x-test"), "fixture");
  assert.equal(calls[0]?.redirect, "error");
  assert.ok(!id.includes("fixture-password"));
});
