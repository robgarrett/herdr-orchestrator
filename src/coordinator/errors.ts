/**
 * Distinguishes coordinator failures from normal scheduling-capacity limits,
 * allowing callers to defer queued work without hiding other errors.
 */

export class CoordinatorError extends Error {}
export class CapacityError extends CoordinatorError {}
