/**
 * Verifies an existing session, then replaces this process with its native
 * OpenCode client. Credentials are passed through the environment, not argv.
 */

import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, join } from "node:path";
import { parseArgs } from "node:util";
import { Service } from "@opencode/client/service";
import { OpenCodeAdapter } from "../index.ts";
import { openCodeAuthority } from "../connection.ts";
import { getOnlyFetch } from "../../../herdr/session-reader.ts";

async function executable(): Promise<string> {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    const path = join(directory, "opencode");
    try {
      await access(path, constants.X_OK);
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT"
        && (error as NodeJS.ErrnoException).code !== "EACCES") throw error;
    }
  }
  throw new Error("OpenCode executable was not found.");
}

try {
  const { values } = parseArgs({
    options: {
      session: { type: "string" }, directory: { type: "string" },
      connection: { type: "string" }, endpoint: { type: "string" },
    },
  });
  if (!values.session || !values.directory || !values.connection || !values.endpoint
    || openCodeAuthority(values.endpoint) !== values.connection) throw new Error("Invalid terminal identity.");
  if (!process.execve) throw new Error("Native terminal launch is unavailable on this platform.");
  const endpoint = await Service.discover();
  if (!endpoint || openCodeAuthority(endpoint.url) !== values.connection
    || (endpoint.auth && endpoint.auth.username !== "opencode")) throw new Error("OpenCode authority is unavailable.");
  const reader = new OpenCodeAdapter({
    baseUrl: endpoint.url,
    headers: Service.headers({ url: endpoint.url, ...(endpoint.auth ? { auth: endpoint.auth } : {}) }),
    fetch: getOnlyFetch(),
  });
  const session = await reader.attachSession(values.session, values.directory);
  if (session.connectionId !== values.connection) throw new Error("OpenCode session identity changed.");
  const program = await executable();
  const environment = { ...process.env };
  delete environment.OPENCODE_ROUTE;
  delete environment.OPENCODE_SERVER_PASSWORD;
  if (endpoint.auth) environment.OPENCODE_PASSWORD = endpoint.auth.password;
  else delete environment.OPENCODE_PASSWORD;
  process.execve(program, [program, "--server", values.endpoint, "-s", values.session], environment);
} catch {
  process.stderr.write("Interactive OpenCode session could not be verified or opened. No prompt was sent; inspect before retrying.\n");
  process.exitCode = 1;
}
