/**
 * Defines Herdr terminal handles, launch options, status snapshots, and transport
 * contracts, keeping terminal presentation separate from native session history.
 */

export interface TerminalHandle {
  readonly address: string;
  readonly machine?: string;
  readonly tabId?: string;
}

export interface OpenTerminalOptions {
  readonly name: string;
  readonly directory: string;
  readonly argv: readonly string[];
  readonly spaceId?: string;
  readonly parentAddress?: string;
  readonly labels?: Readonly<Record<string, string>>;
}

/**
 * Herdr manages presentation and terminal processes, not agent session history.
 * Implement with argument arrays rather than interpolated shell commands.
 * The coordinator must authorize mutations before calling this transport.
 */
export interface HerdrClient {
  openTerminal(options: OpenTerminalOptions): Promise<TerminalHandle>;
  focusTerminal(terminal: TerminalHandle): Promise<void>;
  readTerminal(terminal: TerminalHandle): Promise<string>;
  closeTerminal(terminal: TerminalHandle): Promise<void>;
}

export interface TerminalStatusReport {
  readonly state: string;
  readonly app?: string;
  readonly kind?: string;
  readonly message?: string;
  readonly title?: string;
}

export interface TerminalSnapshot {
  readonly address: string;
  readonly parentAddress?: string;
  readonly state: "live" | "finished";
  readonly argv: readonly string[];
  readonly labels: Readonly<Record<string, string>>;
  readonly status?: TerminalStatusReport;
  readonly records?: Readonly<Record<string, TerminalStatusReport>>;
  readonly createdAtMs?: number;
  readonly foreground?: {
    readonly pid: number;
    readonly argv: readonly string[];
  };
}

/** Readiness-checked agent I/O, separate from destructive terminal cleanup. */
export interface AgentTerminalTransport {
  openTerminal(options: OpenTerminalOptions): Promise<TerminalHandle>;
  listTerminals(): Promise<readonly TerminalSnapshot[]>;
  getTerminal(address: string): Promise<TerminalSnapshot | undefined>;
  sendText(address: string, text: string, expectedStatus: "idle" | "working"): Promise<void>;
  interrupt(address: string): Promise<void>;
}
