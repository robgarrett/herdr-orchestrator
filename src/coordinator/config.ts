/**
 * Loads and strictly validates JSON/JSONC coordinator settings, adapter choices,
 * and model selections without discovering services or performing agent work.
 */

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AdapterRegistry } from "../adapters/registry.ts";
import type { ModelSelection } from "../adapters/types.ts";
import { DEFAULT_INTEGRATION_ID } from "../integrations/defaults.ts";
import { parseJsonc } from "./jsonc.ts";

export function parseOrchestratorConfigText(content: string, path: string): OrchestratorConfig {
  let value: unknown;
  try {
    value = path.endsWith(".jsonc") ? parseJsonc(content) : JSON.parse(content);
  } catch {
    // Never echo file contents: a misconfigured file might contain credentials.
    throw new Error(`Invalid JSON/JSONC in coordinator configuration at ${path}.`);
  }
  return parseOrchestratorConfig(value);
}

export interface AdapterConfig {
  readonly model?: ModelSelection;
}

export interface OrchestratorConfig {
  readonly defaultAdapter: string;
  readonly allowedAdapters: readonly string[];
  readonly allowModelOverrides: boolean;
  readonly adapters: Readonly<Record<string, AdapterConfig>>;
  readonly coordinator: {
    readonly domain: string;
    readonly maxWorkingDelegates: number;
    readonly approvalMode: "automatic" | "manual";
    readonly watchIntervalMs: number;
  };
}

export interface LoadedConfig {
  readonly config: OrchestratorConfig;
  /** Undefined when the optional project file is absent and built-in defaults apply. */
  readonly path?: string;
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function keys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new Error(`${label} contains unsupported settings.`);
  }
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new Error(`${label} must be a non-empty string without surrounding whitespace.`);
  }
  return value;
}

export function parseModelSelection(value: unknown): ModelSelection {
  const model = object(value, "model");
  keys(model, ["modelId", "variant"], "model");
  const modelId = text(model.modelId, "model.modelId");
  return Object.freeze({
    modelId,
    ...(model.variant === undefined ? {} : { variant: text(model.variant, "model.variant") }),
  });
}

/** Strict validation: typos and unsupported settings never silently become defaults. */
export function parseOrchestratorConfig(value: unknown): OrchestratorConfig {
  const input = object(value, "Coordinator configuration");
  keys(input, ["defaultAdapter", "allowedAdapters", "allowModelOverrides", "adapters", "coordinator"], "Coordinator configuration");
  const defaultAdapter = text(input.defaultAdapter === undefined ? DEFAULT_INTEGRATION_ID : input.defaultAdapter, "defaultAdapter");
  const allowed = input.allowedAdapters === undefined ? [DEFAULT_INTEGRATION_ID] : input.allowedAdapters;
  if (!Array.isArray(allowed) || allowed.length === 0) {
    throw new Error("allowedAdapters must be a non-empty array.");
  }
  const allowedAdapters = allowed.map((id) => text(id, "allowedAdapters entry"));
  if (new Set(allowedAdapters).size !== allowedAdapters.length) {
    throw new Error("allowedAdapters must not contain duplicates.");
  }
  if (!allowedAdapters.includes(defaultAdapter)) {
    throw new Error("defaultAdapter must be included in allowedAdapters.");
  }
  const allowModelOverrides = input.allowModelOverrides === undefined ? true : input.allowModelOverrides;
  if (typeof allowModelOverrides !== "boolean") {
    throw new Error("allowModelOverrides must be a boolean.");
  }
  const entries = object(input.adapters === undefined ? {} : input.adapters, "adapters");
  const adapters = Object.fromEntries(Object.entries(entries).map(([id, entry]) => {
    text(id, "Adapter ID");
    const settings = object(entry, "Adapter settings");
    keys(settings, ["model"], "Adapter settings");
    return [id, Object.freeze({
      ...(settings.model === undefined ? {} : { model: parseModelSelection(settings.model) }),
    })];
  }));
  const coordinator = object(input.coordinator === undefined ? {} : input.coordinator, "coordinator");
  keys(coordinator, ["domain", "maxWorkingDelegates", "approvalMode", "watchIntervalMs"], "coordinator");
  const domain = text(coordinator.domain === undefined ? "default" : coordinator.domain, "coordinator.domain");
  const maxWorkingDelegates = coordinator.maxWorkingDelegates === undefined ? 2 : coordinator.maxWorkingDelegates;
  if (typeof maxWorkingDelegates !== "number" || !Number.isSafeInteger(maxWorkingDelegates) || maxWorkingDelegates < 1) {
    throw new Error("coordinator.maxWorkingDelegates must be a positive integer.");
  }
  const approvalMode = coordinator.approvalMode ?? "automatic";
  if (approvalMode !== "automatic" && approvalMode !== "manual") throw new Error("coordinator.approvalMode must be automatic or manual.");
  const watchIntervalMs = coordinator.watchIntervalMs ?? 2000;
  if (typeof watchIntervalMs !== "number" || !Number.isSafeInteger(watchIntervalMs) || watchIntervalMs < 100 || watchIntervalMs > 60_000) {
    throw new Error("coordinator.watchIntervalMs must be an integer from 100 to 60000.");
  }
  return Object.freeze({
    defaultAdapter,
    allowedAdapters: Object.freeze(allowedAdapters),
    allowModelOverrides,
    adapters: Object.freeze(adapters),
    coordinator: Object.freeze({ domain, maxWorkingDelegates, approvalMode, watchIntervalMs }),
  });
}

/** Inspecting registrations/capabilities does not discover services or launch processes. */
export function validateConfigAdapters(config: OrchestratorConfig, registry: AdapterRegistry): void {
  for (const id of new Set([...config.allowedAdapters, ...Object.keys(config.adapters)])) {
    registry.get(id);
  }
  for (const id of config.allowedAdapters) {
    if (!registry.get(id).capabilities().createSession) {
      throw new Error(`Allowed adapter ${id} does not implement session creation.`);
    }
  }
}

export async function loadOrchestratorConfig(options: {
  readonly directory?: string;
  /** Explicit paths are required to exist; the default project file is optional. */
  readonly path?: string;
} = {}): Promise<LoadedConfig> {
  let path = resolve(options.directory ?? process.cwd(), options.path ?? "orchestrator.jsonc");
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    if (options.path === undefined && (error as NodeJS.ErrnoException).code === "ENOENT") {
      path = resolve(options.directory ?? process.cwd(), "orchestrator.json");
      try {
        content = await readFile(path, "utf8");
      } catch (fallbackError) {
        if ((fallbackError as NodeJS.ErrnoException).code === "ENOENT") return { config: parseOrchestratorConfig({}) };
        throw new Error(`Cannot read coordinator configuration at ${path}.`);
      }
    } else {
      throw new Error(`Cannot read coordinator configuration at ${path}.`);
    }
  }
  return { config: parseOrchestratorConfigText(content, path), path };
}
