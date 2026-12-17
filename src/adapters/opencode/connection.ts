/**
 * Lazily discovers or connects to an OpenCode service and binds API access to
 * its endpoint identity without taking ownership of the service's lifecycle.
 */

import { createHash } from "node:crypto";
import { OpenCode } from "@opencode/client";
import type { OpenCodeClient } from "@opencode/client";
import { Service } from "@opencode/client/service";

/** Only expose the API operations this integration needs. */
export interface OpenCodeApiClient {
  readonly session: Pick<OpenCodeClient["session"], "create" | "get" | "active" | "prompt" | "interrupt" | "update"> & {
    readonly form: Pick<OpenCodeClient["session"]["form"], "list">;
    readonly message: Pick<OpenCodeClient["session"]["message"], "get">;
    readonly inbox: Pick<OpenCodeClient["session"]["inbox"], "list">;
  };
  readonly permission: Pick<OpenCodeClient["permission"], "list">;
  readonly message: Pick<OpenCodeClient["message"], "list">;
  readonly event: OpenCodeClient["event"];
  readonly experimental: {
    readonly session: {
      readonly instructions: {
        readonly entry: Pick<OpenCodeClient["experimental"]["session"]["instructions"]["entry"], "put">;
      };
    };
  };
}

export interface OpenCodeConnection {
  readonly id: string;
  readonly client: OpenCodeApiClient;
}

export interface OpenCodeConnectionOptions {
  readonly baseUrl?: string;
  readonly headers?: RequestInit["headers"];
  readonly fetch?: typeof globalThis.fetch;
  readonly discover?: typeof Service.discover;
}

function endpointUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("OpenCode endpoint URLs must not contain credentials, query parameters, or fragments.");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("OpenCode requires HTTPS, except for a local loopback endpoint.");
  }
  return url.href.replace(/\/+$/, "");
}

export function openCodeAuthority(baseUrl: string): string {
  return `opencode:${createHash("sha256").update(endpointUrl(baseUrl)).digest("hex")}`;
}

/** Lazy, endpoint-affine connection; never calls Service.ensure/stop or runs a CLI. */
export function createOpenCodeConnectionProvider(
  options: OpenCodeConnectionOptions = {},
): () => Promise<OpenCodeConnection> {
  let pending: Promise<OpenCodeConnection> | undefined;
  const connect = async (): Promise<OpenCodeConnection> => {
    const endpoint = options.baseUrl === undefined
      ? await (options.discover ?? Service.discover)()
      : undefined;
    if (options.baseUrl === undefined && !endpoint) {
      throw new Error("No running OpenCode service was found. Start it explicitly or provide an endpoint.");
    }
    const baseUrl = endpointUrl(options.baseUrl ?? endpoint!.url);
    const headers = new Headers(endpoint ? Service.headers({
      url: endpoint.url, ...(endpoint.auth ? { auth: endpoint.auth } : {}),
    }) : undefined);
    new Headers(options.headers).forEach((value, key) => headers.set(key, value));
    const fetcher = options.fetch ?? globalThis.fetch;
    const client = OpenCode.make({
      baseUrl,
      headers,
      // Do not forward credentials or private request bodies through a redirect.
      fetch: (input, init) => fetcher(input, { ...init, redirect: "error" }),
    });
    return {
      id: openCodeAuthority(baseUrl),
      client,
    };
  };
  return async () => {
    pending ??= connect();
    try {
      return await pending;
    } catch (error) {
      pending = undefined;
      throw error;
    }
  };
}
