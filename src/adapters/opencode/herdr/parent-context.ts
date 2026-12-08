/**
 * Verifies an OpenCode coordinator's Herdr parent from native session reports,
 * process identity, and space labels rather than inferring ownership from focus.
 */

import type { AgentSession } from "../../types.ts";
import type { HerdrParentBinding } from "../../../coordinator/ownership.ts";
import type { AgentTerminalTransport } from "../../../herdr/types.ts";
import type { ViewerLocation } from "../../../herdr/viewer-types.ts";
import { parentFingerprint, ViewerParentUnavailableError } from "../../../herdr/parent-context.ts";
import type { ParentContextResolver } from "../../../herdr/parent-context.ts";
import { OPENCODE_ID } from "../defaults.ts";

/** Interpret OpenCode's native session IDs/authorities and its Herdr status records. */
export class OpenCodeParentContext implements ParentContextResolver {
  private readonly transport: AgentTerminalTransport;
  constructor(transport: AgentTerminalTransport) { this.transport = transport; }

  async bind(session: AgentSession, location: ViewerLocation): Promise<HerdrParentBinding> {
    try {
      if (session.adapterId !== OPENCODE_ID || !/^ses_[a-zA-Z0-9]+$/.test(session.sessionId)
        || !/^opencode:[a-f0-9]{64}$/.test(session.connectionId ?? "")
        || !/^t[a-z0-9]+$/.test(location.parentAddress ?? "")) throw new Error("Missing identity.");
      const terminal = await this.transport.getTerminal(location.parentAddress!);
      if (!terminal || terminal.state !== "live" || !terminal.foreground
        || !Number.isFinite(terminal.createdAtMs) || terminal.status?.app !== OPENCODE_ID) throw new Error("Missing process.");
      const records = Object.entries(terminal.records ?? {}).filter(([, record]) => record.app === OPENCODE_ID);
      if (records.length !== 1 || records[0]![0] !== session.sessionId
        || !records[0]![1].title || terminal.status.title !== records[0]![1].title) throw new Error("Ambiguous session.");
      const spaceId = terminal.labels["herdr.space"];
      if (!spaceId || !/^[a-zA-Z0-9_-]{1,128}$/.test(spaceId)
        || (location.spaceId !== undefined && location.spaceId !== spaceId)) throw new Error("Wrong space.");
      return { parentAddress: terminal.address, spaceId, fingerprint: parentFingerprint(terminal) };
    } catch { throw new ViewerParentUnavailableError(); }
  }
}
