#!/usr/bin/env node
import { existsSync } from "node:fs";
const compiled = new URL("../build/npm/src/cli/coordinator.js", import.meta.url);
await import(existsSync(compiled) ? compiled.href : new URL("../src/cli/coordinator.ts", import.meta.url).href);
