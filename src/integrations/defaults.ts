/**
 * Exposes the shipped product and dependency defaults at the composition boundary
 * so generic coordinator policy does not hard-code a particular agent product.
 */

/** Shipped product selection lives at this composition boundary, not in coordinator policy. */
export { OPENCODE_ID as DEFAULT_INTEGRATION_ID } from "../adapters/opencode/defaults.ts";
export { OPENCODE_RUNTIME_DEPENDENCIES as DEFAULT_RUNTIME_DEPENDENCIES } from "../adapters/opencode/defaults.ts";
