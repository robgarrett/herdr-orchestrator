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
