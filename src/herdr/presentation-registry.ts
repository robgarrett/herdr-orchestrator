/**
 * Routes viewer providers and parent resolvers by product identity, rechecking
 * native session authority and saved ownership before reusing presentation.
 */

import type { AgentAdapter, AgentSession } from "../adapters/types.ts";
import type { CoordinatorOwner } from "../coordinator/ownership.ts";
import type { HerdrParentBinding } from "../coordinator/ownership.ts";
import { ViewerParentUnavailableError } from "./parent-context.ts";
import type { ParentContextResolver } from "./parent-context.ts";
import type { SessionViewer, ViewerLocation } from "./viewer-types.ts";

/** Route viewer rendering by the worker's product, never the current default adapter. */
export class SessionViewerRegistry {
  private readonly viewers = new Map<string, SessionViewer>();
  constructor(viewers: readonly SessionViewer[] = []) { viewers.forEach((viewer) => this.register(viewer)); }
  register(viewer: SessionViewer): void {
    if (!viewer.adapterId.trim() || this.viewers.has(viewer.adapterId)) throw new Error("Invalid or duplicate viewer adapter ID.");
    this.viewers.set(viewer.adapterId, viewer);
  }
  get(adapterId: string): SessionViewer | undefined { return this.viewers.get(adapterId); }
}

/** Parent identity follows the MAIN agent's product, independently of the worker/viewer. */
export class ParentContextRegistry implements ParentContextResolver {
  private readonly resolvers = new Map<string, ParentContextResolver>();
  private readonly resolveAdapter: (session: AgentSession) => AgentAdapter;

  constructor(resolveAdapter: (session: AgentSession) => AgentAdapter) { this.resolveAdapter = resolveAdapter; }
  register(adapterId: string, resolver: ParentContextResolver): void {
    if (!adapterId.trim() || this.resolvers.has(adapterId)) throw new Error("Invalid or duplicate parent resolver ID.");
    this.resolvers.set(adapterId, resolver);
  }
  async bind(session: AgentSession, location: ViewerLocation): Promise<HerdrParentBinding> {
    this.resolveAdapter(session); // Enforce current adapter policy even on a saved parent.
    const resolver = this.resolvers.get(session.adapterId);
    if (!resolver) throw new ViewerParentUnavailableError();
    return resolver.bind(session, location);
  }
  async verifyOwner(owner: CoordinatorOwner): Promise<void> {
    try {
      if (!owner.id || !owner.presentation) throw new Error("No parent.");
      const adapter = this.resolveAdapter(owner.session);
      if (!adapter.attachSession) throw new Error("No read-only native attachment.");
      const attached = await adapter.attachSession(owner.session.sessionId, owner.session.directory);
      if (attached.adapterId !== owner.session.adapterId || attached.sessionId !== owner.session.sessionId
        || attached.directory !== owner.session.directory || attached.connectionId !== owner.session.connectionId) throw new Error("Wrong authority.");
      const binding = await this.bind(owner.session, owner.presentation);
      if (binding.parentAddress !== owner.presentation.parentAddress || binding.spaceId !== owner.presentation.spaceId
        || binding.fingerprint !== owner.presentation.fingerprint) throw new Error("Parent changed.");
    } catch { throw new ViewerParentUnavailableError(); }
  }
}
