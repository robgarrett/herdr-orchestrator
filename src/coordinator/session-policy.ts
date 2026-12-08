/**
 * Resolves allowed adapters and model defaults for new tasks, and routes saved
 * sessions by their owning product without performing authorization or agent I/O.
 */

import type { AdapterRegistry } from "../adapters/registry.ts";
import type { AgentAdapter, AgentSession, CreateSessionOptions } from "../adapters/types.ts";
import { parseModelSelection, parseOrchestratorConfig, validateConfigAdapters } from "./config.ts";
import type { OrchestratorConfig } from "./config.ts";

export interface SessionRequest extends CreateSessionOptions {
  readonly adapterId?: string;
}

export interface ResolvedSessionRequest {
  readonly adapter: AgentAdapter;
  readonly options: CreateSessionOptions;
}

/**
 * Resolves policy only; callers must still obtain approval before invoking adapters.
 * No fallback to another product, service discovery, or session mutation occurs here.
 */
export class SessionPolicy {
  private readonly config: OrchestratorConfig;
  private readonly registry: AdapterRegistry;

  constructor(config: OrchestratorConfig, registry: AdapterRegistry) {
    this.config = parseOrchestratorConfig(config);
    validateConfigAdapters(this.config, registry);
    this.registry = registry;
  }

  private allowedAdapter(id: string): AgentAdapter {
    if (!this.config.allowedAdapters.includes(id)) {
      throw new Error(`Adapter ${id} is not allowed by coordinator configuration.`);
    }
    return this.registry.get(id);
  }

  get defaultAdapterId(): string { return this.config.defaultAdapter; }

  resolveCreate(request: SessionRequest): ResolvedSessionRequest {
    const adapter = this.allowedAdapter(request.adapterId ?? this.config.defaultAdapter);
    // A configured model is a default, not a caller override. Check the original
    // request before resolving defaults so disabling overrides still permits it.
    if (request.model !== undefined && !this.config.allowModelOverrides) {
      throw new Error("Task model overrides are disabled by coordinator configuration.");
    }
    const model = request.model === undefined
      ? this.config.adapters[adapter.id]?.model
      : parseModelSelection(request.model);
    // Product selection belongs to policy, not the adapter's create options.
    // Return the resolved model separately so consumers can snapshot it on the
    // task instead of reinterpreting a changed default at dispatch time.
    const { adapterId: _adapterId, model: _model, ...options } = request;
    return { adapter, options: { ...options, ...(model === undefined ? {} : { model }) } };
  }

  /** Existing handles route by their owner, never the configured default. */
  resolveSession(session: AgentSession): AgentAdapter {
    return this.allowedAdapter(session.adapterId);
  }
}
