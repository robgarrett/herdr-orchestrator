/**
 * Tests sidebar status interpretation and title selection for agents and nested
 * helpers, preserving useful user-facing names and fallback labels.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

// Herdr's pure JS helpers can be tested without loading its UI/runtime modules.
const { reportedStatus } = await import(new URL("../../herdr/mods/orchestration-agents/waiting.js", import.meta.url).href);
const { title, subAgentTitle } = await import(new URL("../../herdr/mods/orchestration-agents/tab-names.js", import.meta.url).href);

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

test("nested viewer rows match tab titles instead of internal UUID run names", () => {
  for (const name of ["Layout Designer", "Runtime Engineer", "Release Reviewer"]) {
    const terminal = {
      address: "tchild", name: "viewer-123456", title: `[viewer] ${name}`,
      program: { name: "OpenCode", key: "opencode" },
    };
    const displayedTab = title({ name: "OpenCode", named: false }, terminal);
    assert.equal(subAgentTitle(terminal, displayedTab), displayedTab);
    assert.equal(subAgentTitle(terminal), `[viewer] ${name}`);
    assert.equal(subAgentTitle(terminal, "My custom tab"), "My custom tab");
  }
});

test("nested helpers without useful titles preserve name/template/program/address fallbacks", () => {
  assert.equal(subAgentTitle({ address: "t1", name: "helper" }), "helper");
  assert.equal(subAgentTitle({ address: "t1", template: "reviewer" }), "reviewer");
  assert.equal(subAgentTitle({ address: "t1", program: { name: "OpenCode" } }), "OpenCode");
  assert.equal(subAgentTitle({ address: "t1" }), "t1");
});
