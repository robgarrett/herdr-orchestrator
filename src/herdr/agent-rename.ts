/**
 * Finds a newly launched agent's unambiguous Herdr session report and routes a
 * generic title to its product adapter, without typing commands into terminals
 * or guessing between concurrent launches.
 */

import type { AgentAdapter } from "../adapters/types.ts";
import type { AgentTerminalTransport } from "./types.ts";

export interface AgentRenameRequest {
  /** The Herdr space the agent was started in; terminals elsewhere are never touched. */
  readonly spaceId: string;
  /** The generic title; each adapter converts it to its product-specific rename. */
  readonly title: string;
  /** Only terminals created at/after this launch instant are considered. */
  readonly sinceMs: number;
  /** Optional literal program (argv[0]) the chooser launched, to exclude other tabs. */
  readonly program?: string;
  readonly timeoutMs?: number;
  readonly pollMs?: number;
}

export interface AgentRenameOutcome {
  readonly status: "renamed" | "not-found" | "ambiguous" | "unsupported";
  readonly terminal?: string;
}

export interface AgentRenameContext {
  readonly transport: Pick<AgentTerminalTransport, "listTerminals">;
  /** Resolves only explicitly configured adapters; unknown products are unsupported. */
  readonly resolveAdapter: (adapterId: string) => AgentAdapter | undefined;
  readonly clock?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wait for the one agent terminal the chooser just launched, then rename its
 * native session through the adapter abstraction. Ambiguity is refused, never
 * guessed; nothing is created, prompted, interrupted, or deleted here.
 */
export async function renameLaunchedAgent(request: AgentRenameRequest, context: AgentRenameContext): Promise<AgentRenameOutcome> {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(request.spaceId)) throw new Error("A valid Herdr space ID is required.");
  if (!request.title.trim() || /[\x00-\x1f\x7f]/.test(request.title)) throw new Error("A printable, non-empty session title is required.");
  if (!Number.isSafeInteger(request.sinceMs) || request.sinceMs < 0) throw new Error("A launch timestamp in milliseconds is required.");
  const timeoutMs = request.timeoutMs ?? 45_000;
  const pollMs = request.pollMs ?? 500;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) throw new Error("Rename timeout must be 1-600000 milliseconds.");
  if (!Number.isSafeInteger(pollMs) || pollMs < 1) throw new Error("Rename poll interval must be a positive integer.");
  const clock = context.clock ?? Date.now;
  const sleep = context.sleep ?? wait;
  // Startup and the first native session report are asynchronous. Use one
  // deadline for the entire search rather than restarting it on each report.
  const deadline = clock() + timeoutMs;
  for (;;) {
    const terminals = await context.transport.listTerminals();
    // Narrow the launch window using presentation identity, not current focus:
    // the user may have switched tabs while the new agent was starting. Missing
    // creation timestamps cannot establish that a terminal belongs to this launch.
    const candidates = terminals.filter((terminal) => terminal.state === "live"
      && terminal.labels["herdr.space"] === request.spaceId
      && typeof terminal.createdAtMs === "number" && terminal.createdAtMs >= request.sinceMs
      && typeof terminal.status?.app === "string" && terminal.status.app.length > 0
      && (request.program === undefined || terminal.argv[0] === request.program));
    // A matching program and timestamp do not distinguish simultaneous launches.
    // Refuse the rename rather than selecting whichever terminal appears first.
    if (candidates.length > 1) return { status: "ambiguous" };
    if (candidates.length === 1) {
      const terminal = candidates[0]!;
      const app = terminal.status!.app!;
      // Record keys are native session IDs. Interpret only records reported by
      // this product; unrelated status producers can share the same terminal.
      const records = Object.entries(terminal.records ?? {}).filter(([, record]) => record.app === app);
      if (records.length > 1) return { status: "ambiguous", terminal: terminal.address };
      if (records.length === 1) {
        // Route by the observed product, not the configured default adapter.
        // The resolver enforces explicit configuration; the capability and
        // optional method together establish that native renaming is supported.
        const adapter = context.resolveAdapter(app);
        if (!adapter?.renameSession || !adapter.capabilities().renameSession) {
          return { status: "unsupported", terminal: terminal.address };
        }
        // Keep product-specific APIs and native identifier validation behind
        // the adapter boundary. This path never types a command into the TUI.
        await adapter.renameSession(records[0]![0], request.title);
        return { status: "renamed", terminal: terminal.address };
      }
      // The agent has not reported its session yet; keep polling until the deadline.
    }
    if (clock() >= deadline) return { status: "not-found" };
    await sleep(pollMs);
  }
}
