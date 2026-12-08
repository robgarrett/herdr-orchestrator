/**
 * Composes configuration, SQLite state, policy, approvals, scheduling, fleet,
 * worktrees, and presentation services into the standard coordinator runtime.
 */

import { dirname, resolve } from "node:path";
import { createIntegrationRegistry } from "../adapters/index.ts";
import { SqliteStateStore } from "../state/sqlite-store.ts";
import { loadOrchestratorConfig, validateConfigAdapters } from "./config.ts";
import { DurableApprovalGate } from "./durable-approval.ts";
import { CoordinatorEngine } from "./engine.ts";
import { SessionPolicy } from "./session-policy.ts";
import { FleetManager } from "../fleet/manager.ts";
import { GitWorktrees } from "../workspace/git-worktrees.ts";
import { FleetSweep } from "../workspace/sweep.ts";
import { HcTerminalTransport } from "../herdr/hc-transport.ts";
import type { IntegrationRegistry } from "../integrations/registry.ts";

/** Local runtime initialization opens state, but never discovers/starts an agent service. */
export async function createCoordinatorRuntime(options: {
  directory?: string;
  configPath?: string;
  statePath?: string;
  integrations?: IntegrationRegistry;
} = {}) {
  const directory = resolve(options.directory ?? process.cwd());
  const loaded = await loadOrchestratorConfig({
    directory, ...(options.configPath === undefined ? {} : { path: options.configPath }),
  });
  const integrations = options.integrations ?? createIntegrationRegistry();
  const registry = integrations.createAdapters();
  validateConfigAdapters(loaded.config, registry);
  const project = loaded.path ? dirname(loaded.path) : directory;
  const statePath = resolve(project, options.statePath ?? ".orchestrator/state.sqlite");
  const store = await SqliteStateStore.open(statePath);
  const approvals = new DurableApprovalGate(store, undefined, loaded.config.coordinator.approvalMode);
  const policy = new SessionPolicy(loaded.config, registry);
  const workspaces = new GitWorktrees();
  const transport = new HcTerminalTransport();
  const { parents, viewers } = integrations.createPresentation(transport, (session) => policy.resolveSession(session));
  const engine = new CoordinatorEngine({
    store, approvals, policy, workspaces, coordinator: loaded.config.coordinator,
    viewers,
  });
  const fleet = new FleetManager({
    engine, store, approvals, policy, domain: loaded.config.coordinator.domain,
    parents,
  });
  const sweep = new FleetSweep({ store, policy, workspaces, domain: loaded.config.coordinator.domain });
  return { engine, store, approvals, statePath, config: loaded.config, registry, fleet, workspaces, sweep };
}
