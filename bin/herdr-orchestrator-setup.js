#!/usr/bin/env node
import { existsSync } from "node:fs";
const compiled = new URL("../build/npm/scripts/install.js", import.meta.url);
await import(existsSync(compiled) ? compiled.href : new URL("../scripts/install.ts", import.meta.url).href);
