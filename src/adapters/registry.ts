/**
 * Registers product adapters under unique identifiers and resolves them
 * explicitly, without silently falling back to another agent integration.
 */

import type { AdapterId, AgentAdapter } from "./types.ts";

export class AdapterRegistry {
  private readonly adapters = new Map<AdapterId, AgentAdapter>();

  register(adapter: AgentAdapter): void {
    if (!adapter.id.trim()) {
      throw new Error("An adapter must have a non-empty ID.");
    }
    if (this.adapters.has(adapter.id)) {
      throw new Error(`An adapter is already registered as ${adapter.id}.`);
    }
    this.adapters.set(adapter.id, adapter);
  }

  get(id: AdapterId): AgentAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      throw new Error(`No adapter is registered as ${id}.`);
    }
    return adapter;
  }

  list(): readonly AgentAdapter[] {
    return [...this.adapters.values()];
  }
}
