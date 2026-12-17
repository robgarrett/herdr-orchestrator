/**
 * Assembles OpenCode's adapter, client installation profile, parent verifier,
 * and viewer into a single product integration for the composition registry.
 */

import { OpenCodeAdapter } from "./index.ts";
import { OPENCODE_ID, OPENCODE_RUNTIME_DEPENDENCIES } from "./defaults.ts";
import { openCodeInstallation } from "./installation.ts";
import { OpenCodeParentContext } from "./herdr/parent-context.ts";
import { OpenCodeHerdrViewer } from "./herdr/opencode-viewer.ts";
import type { AgentIntegration } from "../../integrations/types.ts";

/** All OpenCode-specific runtime, presentation and main-client setup are owned here. */
export function createOpenCodeIntegration(): AgentIntegration {
  return {
    id: OPENCODE_ID,
    runtimeDependencies: OPENCODE_RUNTIME_DEPENDENCIES,
    client: openCodeInstallation,
    createAdapter: () => new OpenCodeAdapter(),
    createParentResolver: (transport) => new OpenCodeParentContext(transport),
    createViewer: ({ transport, verifyOwner }) => new OpenCodeHerdrViewer({ transport, verifyOwner, interactive: true }),
  };
}
