/**
 * Registers the shipped main-client installation profiles for setup tooling
 * without requiring runtime service discovery or agent execution.
 */

import { openCodeInstallation } from "../adapters/opencode/installation.ts";
import { ClientInstallationRegistry } from "./client-types.ts";

/** Installer metadata must work before runtime dependencies have been installed. */
export function createClientInstallationRegistry(): ClientInstallationRegistry {
  const clients = new ClientInstallationRegistry();
  clients.register(openCodeInstallation);
  return clients;
}
