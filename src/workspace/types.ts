/**
 * Defines generic workspace lifecycle and inspection contracts, including the
 * evidence required to refuse cleanup when repository or process state is unknown.
 */

export interface Workspace {
  readonly id: string;
  readonly taskId: string;
  readonly repository: string;
  readonly directory: string;
  readonly branch: string;
}

export interface CreateWorkspaceOptions {
  readonly taskId: string;
  readonly repository: string;
  readonly directory: string;
  readonly branch: string;
  readonly base?: string;
}

export interface WorkspaceInspection {
  readonly hasUncommittedChanges: boolean;
  readonly hasUnpublishedCommits: boolean;
  readonly activeTerminalAddresses: readonly string[];
  readonly runningProcessIds: readonly number[];
  readonly warnings: readonly string[];
}

/** Contract only. Inspection must fail closed if Git or process state is unknown. */
export interface WorkspaceManager {
  create(options: CreateWorkspaceOptions): Promise<Workspace>;
  inspect(workspace: Workspace): Promise<WorkspaceInspection>;
  /** Preserve the branch and task artifacts; still requires authorization. */
  park(workspace: Workspace): Promise<void>;
  /** Requires explicit user approval for these exact resources and a fresh inspection. */
  remove(workspace: Workspace): Promise<void>;
}
