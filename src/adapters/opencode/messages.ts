/**
 * Projects native OpenCode messages into generic conversational text and encodes
 * pagination cursors bound to their originating session and server identity.
 */

import type { SessionMessageInfo } from "@opencode/client";
import type { AgentMessage, AgentSession } from "../types.ts";

export function projectMessage(message: SessionMessageInfo): AgentMessage | undefined {
  let role: AgentMessage["role"];
  let text: string;
  switch (message.type) {
    case "assistant":
      role = "assistant";
      text = message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
      break;
    case "user":
      role = "user";
      text = message.text;
      break;
    case "system":
    case "synthetic":
      role = "system";
      text = message.text;
      break;
    default:
      // No reasoning, tool inputs/results, shell output, binary attachments, or control records.
      return undefined;
  }
  if (!text) return undefined;
  if (!message.id || !Number.isFinite(message.time.created)) throw new Error("Invalid OpenCode message identity or timestamp.");
  return { id: message.id, role, text, createdAt: new Date(message.time.created).toISOString() };
}

export function encodeCursor(nativeCursor: string, session: AgentSession): string {
  return Buffer.from(JSON.stringify({
    sessionId: session.sessionId, connectionId: session.connectionId, nativeCursor,
  })).toString("base64url");
}

export function decodeCursor(cursor: string, session: AgentSession): string {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object" ||
        !("sessionId" in parsed) || parsed.sessionId !== session.sessionId ||
        !("connectionId" in parsed) || parsed.connectionId !== session.connectionId ||
        !("nativeCursor" in parsed) || typeof parsed.nativeCursor !== "string" || !parsed.nativeCursor) {
      throw new Error("Invalid cursor.");
    }
    return parsed.nativeCursor;
  } catch {
    throw new Error("Invalid message cursor for this OpenCode session and server.");
  }
}
