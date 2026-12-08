/**
 * Defines the product integration bundle connecting an adapter with optional
 * client setup, dependencies, parent verification, and viewer factories.
 */

import type { AgentAdapter } from "../adapters/types.ts";
import type { AgentTerminalTransport } from "../herdr/types.ts";
import type { ParentContextResolver } from "../herdr/parent-context.ts";
import type { SessionViewer } from "../herdr/viewer-types.ts";
import type { CoordinatorOwner } from "../coordinator/ownership.ts";
import type { ClientInstallation } from "../distribution/client-types.ts";

export interface AgentIntegration {
  readonly id: string;
  readonly runtimeDependencies?: readonly string[];
  readonly client?: ClientInstallation;
  createAdapter(): AgentAdapter;
  createParentResolver?(transport: AgentTerminalTransport): ParentContextResolver;
  createViewer?(context: {
    transport: AgentTerminalTransport;
    verifyOwner: (owner: CoordinatorOwner) => Promise<void>;
  }): SessionViewer;
}
