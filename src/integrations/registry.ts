/**
 * Composes registered products into adapter, installation, and presentation
 * registries without starting services or accessing runtime credentials.
 */

import { AdapterRegistry } from "../adapters/registry.ts";
import type { AgentAdapter, AgentSession } from "../adapters/types.ts";
import { ClientInstallationRegistry } from "../distribution/client-types.ts";
import { ParentContextRegistry, SessionViewerRegistry } from "../herdr/presentation-registry.ts";
import type { AgentTerminalTransport } from "../herdr/types.ts";
import type { AgentIntegration } from "./types.ts";

/** Composition only; construction does no service discovery, credential access or process launching. */
export class IntegrationRegistry {
  private readonly integrations = new Map<string, AgentIntegration>();
  register(integration: AgentIntegration): void {
    if (!integration.id.trim() || this.integrations.has(integration.id)) throw new Error("Invalid or duplicate integration ID.");
    this.integrations.set(integration.id, integration);
  }
  createAdapters(): AdapterRegistry {
    const adapters = new AdapterRegistry();
    for (const integration of this.integrations.values()) {
      const adapter = integration.createAdapter();
      if (adapter.id !== integration.id) throw new Error("Adapter identity does not match its integration.");
      adapters.register(adapter);
    }
    return adapters;
  }
  createClients(): ClientInstallationRegistry {
    const clients = new ClientInstallationRegistry();
    for (const integration of this.integrations.values()) if (integration.client) clients.register(integration.client);
    return clients;
  }
  runtimeDependencies(): readonly string[] {
    return [...new Set([...this.integrations.values()].flatMap((integration) => integration.runtimeDependencies ?? []))];
  }
  createPresentation(transport: AgentTerminalTransport, resolveAdapter: (session: AgentSession) => AgentAdapter) {
    const parents = new ParentContextRegistry(resolveAdapter);
    const viewers = new SessionViewerRegistry();
    for (const integration of this.integrations.values()) {
      const resolver = integration.createParentResolver?.(transport);
      if (resolver) parents.register(integration.id, resolver);
    }
    for (const integration of this.integrations.values()) {
      const viewer = integration.createViewer?.({ transport, verifyOwner: (owner) => parents.verifyOwner(owner) });
      if (viewer) {
        if (viewer.adapterId !== integration.id) throw new Error("Viewer identity does not match its integration.");
        viewers.register(viewer);
      }
    }
    return { parents, viewers };
  }
}
