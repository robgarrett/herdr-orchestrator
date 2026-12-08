/**
 * Declares the JavaScript npm-staging helper's TypeScript interface so build
 * and test tooling can consume it without weakening module type checking.
 */

export function stageNpmPackage(root: string): Promise<string>;
