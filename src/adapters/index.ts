/**
 * Composes the integrations shipped with the application and exposes their
 * adapter registry without connecting to services or launching agent processes.
 */

import { createOpenCodeIntegration } from "./opencode/integration.ts";
import { IntegrationRegistry } from "../integrations/registry.ts";
import type { AdapterRegistry } from "./registry.ts";

/** Registration does not launch a process, connect to a server, or load secrets. */
export function createIntegrationRegistry(): IntegrationRegistry {
  const integrations = new IntegrationRegistry();
  integrations.register(createOpenCodeIntegration());
  return integrations;
}

/** Backward-compatible product-independent adapter view of the shipped integrations. */
export function createAdapterRegistry(): AdapterRegistry {
  return createIntegrationRegistry().createAdapters();
}
