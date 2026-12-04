import { OpenCodeAdapter } from "./opencode/index.ts";
import { AdapterRegistry } from "./registry.ts";

/** Registration does not launch a process, connect to a server, or load secrets. */
export function createAdapterRegistry(): AdapterRegistry {
  const registry = new AdapterRegistry();
  registry.register(new OpenCodeAdapter());
  return registry;
}
