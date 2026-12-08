/**
 * Defines the explicit failure used by adapters whose product operations have
 * not been implemented, keeping unavailable integrations from appearing usable.
 */

export class AdapterNotImplementedError extends Error {
  readonly adapterId: string;
  readonly operation: string;

  constructor(adapterId: string, operation: string) {
    super(`The ${adapterId} adapter has not implemented ${operation}.`);
    this.name = "AdapterNotImplementedError";
    this.adapterId = adapterId;
    this.operation = operation;
  }
}
