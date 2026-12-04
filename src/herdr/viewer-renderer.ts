import type { AgentMessage, AgentSession, AgentStatus } from "../adapters/types.ts";
import type { OpenCodeSessionReader } from "./opencode-reader.ts";

/** Prevent transcript content from emitting terminal commands, status reports, or forged titles. */
export function safeTerminalText(text: string): string {
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
}

function limited(text: string, bytes: number): string {
  let result = "";
  for (const char of text) {
    if (Buffer.byteLength(result + char) > bytes) break;
    result += char;
  }
  return result;
}

function viewerTitle(title: string): string {
  const text = safeTerminalText(title).replace(/\s+/g, " ").trim() || "OpenCode session";
  return limited(`[viewer] ${text}`, 192);
}

/** Herdr's unnamed tabs/sidebar follow the terminal's OSC title, not OSC 7501 status text. */
export function viewerTitleReport(title: string): string {
  return `\x1b]2;${viewerTitle(title)}\x1b\\`;
}

/** OSC 7501 is colon-separated key/value fields; human text is base64, never raw JSON. */
export function statusReport(status: AgentStatus, title: string): string {
  const state = status.state === "unknown" ? "blocked" : status.state;
  const reason = status.state === "blocked" ? status.reason : undefined;
  const kind = reason === "authentication" ? "auth" : reason === "permission" || reason === "question" ? reason : undefined;
  const message = "message" in status ? status.message ?? "" : `Read-only viewer: ${status.state}`;
  return `\x1b]7501;state=${state}:app=opencode:title=${Buffer.from(viewerTitle(title)).toString("base64")}`
    + `${kind ? `:kind=${kind}` : ""}:msg=${Buffer.from(limited(safeTerminalText(message).replace(/\s+/g, " "), 2_048)).toString("base64")}\x1b\\`;
}

/** Consumes read-only history and live events. Cancellation affects only this subscription. */
export async function renderSessionViewer(options: {
  reader: Pick<OpenCodeSessionReader, "getMessages" | "getStatus" | "watch">;
  session: AgentSession;
  title: string;
  signal: AbortSignal;
  write: (text: string) => void;
}): Promise<void> {
  const { reader, session, title, signal, write } = options;
  const seen = new Map<string, string>();
  const message = (item: AgentMessage): void => {
    if (signal.aborted || seen.get(item.id) === item.text) return;
    const updated = seen.has(item.id);
    seen.set(item.id, item.text);
    if (seen.size > 1_000) seen.delete(seen.keys().next().value!);
    write(`\n--- ${item.role}${updated ? " (updated)" : ""} ---\n${safeTerminalText(item.text)}\n`);
  };
  const history = async (): Promise<void> => {
    let cursor: string | undefined;
    const cursors = new Set<string>();
    for (let page = 0; page < 20 && !signal.aborted; page++) {
      const result = await reader.getMessages(session, { limit: 50, ...(cursor ? { cursor } : {}) });
      result.messages.forEach(message);
      cursor = result.nextCursor;
      if (!cursor) return;
      if (cursors.has(cursor)) throw new Error("Viewer history cursor repeated.");
      cursors.add(cursor);
    }
    if (!signal.aborted) write("\n[History display capped at 20 pages; use coordinator_results for additional pages.]\n");
  };
  signal.throwIfAborted();
  write(viewerTitleReport(title));
  write(`Read-only OpenCode viewer: ${safeTerminalText(title)}\nSession: ${safeTerminalText(session.sessionId)}\n`
    + "No chat input. q / Ctrl+C disconnects this viewer only.\n");
  write(statusReport(await reader.getStatus(session), title));
  await history();
  let connected = false;
  for await (const event of reader.watch(session, signal)) {
    if (signal.aborted) return;
    // Resnapshot after subscribing to close the gap between initial history and live events.
    if (!connected) { connected = true; await history(); }
    if (event.type === "status") write(statusReport(event.status, title));
    else if (event.type === "message") message(event.message);
    else if (event.type === "compacted") write("\n[Session compacted; displayed history is a projection.]\n");
  }
  if (!signal.aborted) {
    write(statusReport({ state: "unknown", message: "Viewer event subscription ended; native execution was not stopped." }, title));
    write("\n[Disconnected. No session was created, resumed, prompted, or interrupted.]\n");
  }
}
