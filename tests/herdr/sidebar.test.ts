import assert from "node:assert/strict";
import { test } from "node:test";

// Herdr's pure JS helpers can be tested without loading its UI/runtime modules.
const { reportedStatus } = await import(new URL("../../herdr/mods/orchestration-agents/waiting.js", import.meta.url).href);
const { title } = await import(new URL("../../herdr/mods/orchestration-agents/tab-names.js", import.meta.url).href);

test("sidebar uses reported states without treating background-command messages as idle", () => {
  const terminal = {
    address: "t1", status: "working", report: { msg: "1 shell still running" },
    records: { task: { state: "working" } }, labels: { "fleet.waiting.task": "1" },
  };
  assert.equal(reportedStatus(terminal, new Map()), "working");
  assert.equal(reportedStatus(terminal, new Map([["t1", "blocked"]])), "blocked");
  assert.equal(reportedStatus(undefined, new Map()), undefined);
});

test("sidebar cleans generic status glyphs but preserves bracketed titles", () => {
  const tab = { name: "Automatic", named: false };
  assert.equal(title(tab, { title: "✦  Useful task", program: { name: "Agent" } }), "Useful task");
  assert.equal(title(tab, { title: "[ ! ] Useful task", program: { name: "Agent" } }), "[ ! ] Useful task");
  assert.equal(title(tab, { title: "[web] login", program: { name: "Agent" } }), "[web] login");
});
