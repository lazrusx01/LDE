import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";

export interface TeamSetupModalRequest {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId | null;
  readonly parentThreadId?: ThreadId | null;
  readonly initialGoal?: string;
}

type TeamSetupListener = (request: TeamSetupModalRequest) => void;

const listeners = new Set<TeamSetupListener>();

export function subscribeTeamSetupModal(listener: TeamSetupListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function openTeamSetupModal(request: TeamSetupModalRequest): void {
  for (const listener of listeners) {
    listener(request);
  }
}
