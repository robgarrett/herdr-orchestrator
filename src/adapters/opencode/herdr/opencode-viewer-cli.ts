/**
 * Runs the terminal-based viewer for one existing, server-bound OpenCode session.
 * Handles input, cancellation, and terminal cleanup without forwarding prompts.
 */

import { parseArgs } from "node:util";
import { createOpenCodeSessionReader } from "./opencode-reader.ts";
import { renderSessionViewer, statusReport, viewerTitleReport } from "../../../herdr/viewer-renderer.ts";

const controller = new AbortController();
const disconnect = (): void => controller.abort();
const onInput = (data: Buffer): void => {
  if (/[q\x03\x04]/i.test(data.toString("utf8"))) disconnect();
};
const raw = process.stdin.isRaw;
let title = "OpenCode session";
try {
  const { values } = parseArgs({
    options: {
      session: { type: "string" }, directory: { type: "string" },
      connection: { type: "string" }, title: { type: "string" },
    },
  });
  title = values.title ?? title;
  if (!values.session || !values.directory || !/^opencode:[a-f0-9]{64}$/.test(values.connection ?? "")) {
    throw new Error("An existing server-bound session and directory are required.");
  }
  for (const event of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(event, disconnect);
  process.stdin.on("data", onInput);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  const reader = createOpenCodeSessionReader();
  const session = await reader.attachSession(values.session, values.directory);
  if (session.connectionId !== values.connection) throw new Error("Viewer authority changed.");
  await renderSessionViewer({
    reader, session, title, appId: "opencode", displayName: "OpenCode", signal: controller.signal,
    write: (text) => { process.stdout.write(text); },
  });
} catch {
  if (!controller.signal.aborted) {
    process.stdout.write(viewerTitleReport(title));
    process.stdout.write(statusReport({ state: "error", message: "Read-only viewer could not verify/read this session. Native execution was not changed." }, title, "opencode"));
    process.stdout.write("\nViewer connection failed. No session was created or prompt sent.\n");
    process.exitCode = 1;
  }
} finally {
  controller.abort();
  for (const event of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.off(event, disconnect);
  process.stdin.off("data", onInput);
  if (process.stdin.isTTY) process.stdin.setRawMode(raw ?? false);
  process.stdin.pause();
}
