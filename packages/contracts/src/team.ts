import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderOptionSelections } from "./model.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export const TeamId = TrimmedNonEmptyString.pipe(Schema.brand("TeamId"));
export type TeamId = typeof TeamId.Type;

export const TeamTaskId = TrimmedNonEmptyString.pipe(Schema.brand("TeamTaskId"));
export type TeamTaskId = typeof TeamTaskId.Type;

export const TeamStatus = Schema.Literals(["active", "completed", "cancelled"]);
export type TeamStatus = typeof TeamStatus.Type;

export const TeamMemberRole = Schema.Literals([
  "implementation",
  "research",
  "review",
  "design",
  "test",
  "general",
]);
export type TeamMemberRole = typeof TeamMemberRole.Type;

export const TeamMemberIsolation = Schema.Literals(["shared", "worktree"]);
export type TeamMemberIsolation = typeof TeamMemberIsolation.Type;

export const TeamMemberStatus = Schema.Literals(["idle", "working", "stopped", "removed"]);
export type TeamMemberStatus = typeof TeamMemberStatus.Type;

export const TeamTaskStatus = Schema.Literals([
  "pending",
  "in_progress",
  "handoff",
  "accepted",
  "rejected",
  "cancelled",
]);
export type TeamTaskStatus = typeof TeamTaskStatus.Type;

export const TeamAcceptanceDecision = Schema.Literals(["accepted", "rejected"]);
export type TeamAcceptanceDecision = typeof TeamAcceptanceDecision.Type;

export const TeamMessageKind = Schema.Literals(["note", "assignment", "handoff", "decision"]);
export type TeamMessageKind = typeof TeamMessageKind.Type;

export const TeamAcceptanceVerdict = Schema.Struct({
  decision: TeamAcceptanceDecision,
  reason: Schema.String,
  judge: Schema.String,
  decidedBy: Schema.String,
  decidedAt: IsoDateTime,
});
export type TeamAcceptanceVerdict = typeof TeamAcceptanceVerdict.Type;

export const TeamTask = Schema.Struct({
  teamId: TeamId,
  id: TeamTaskId,
  title: Schema.String,
  description: Schema.String,
  acceptanceCriteria: Schema.NullOr(Schema.String),
  status: TeamTaskStatus,
  dependsOn: Schema.Array(TeamTaskId),
  blockedBy: Schema.Array(TeamTaskId),
  ready: Schema.Boolean,
  assignee: Schema.NullOr(Schema.String),
  claimedByThreadId: Schema.NullOr(ThreadId),
  handoffSummary: Schema.NullOr(Schema.String),
  handoffArtifacts: Schema.Array(Schema.String),
  acceptanceVerdict: Schema.NullOr(TeamAcceptanceVerdict),
  revision: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  handoffAt: Schema.NullOr(IsoDateTime),
  decidedAt: Schema.NullOr(IsoDateTime),
});
export type TeamTask = typeof TeamTask.Type;

export const TeamMember = Schema.Struct({
  teamId: TeamId,
  name: Schema.String,
  role: TeamMemberRole,
  threadId: Schema.NullOr(ThreadId),
  modelSelection: Schema.NullOr(ModelSelection),
  isolation: TeamMemberIsolation,
  status: TeamMemberStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type TeamMember = typeof TeamMember.Type;

export const TeamMessage = Schema.Struct({
  id: Schema.String,
  teamId: TeamId,
  taskId: Schema.NullOr(TeamTaskId),
  from: Schema.String,
  to: Schema.NullOr(Schema.String),
  kind: TeamMessageKind,
  body: Schema.String,
  createdAt: IsoDateTime,
});
export type TeamMessage = typeof TeamMessage.Type;

export const TeamRun = Schema.Struct({
  id: TeamId,
  title: Schema.String,
  goal: Schema.String,
  projectId: ProjectId,
  orchestratorThreadId: Schema.NullOr(ThreadId),
  status: TeamStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  mergedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
});
export type TeamRun = typeof TeamRun.Type;

export const TeamTaskCounts = Schema.Struct({
  total: NonNegativeInt,
  pending: NonNegativeInt,
  inProgress: NonNegativeInt,
  handoff: NonNegativeInt,
  accepted: NonNegativeInt,
  rejected: NonNegativeInt,
  cancelled: NonNegativeInt,
  ready: NonNegativeInt,
});
export type TeamTaskCounts = typeof TeamTaskCounts.Type;

export const TeamSummary = Schema.Struct({
  team: TeamRun,
  counts: TeamTaskCounts,
  memberCount: NonNegativeInt,
  activeMemberCount: NonNegativeInt,
  workerThreadIds: Schema.Array(ThreadId),
});
export type TeamSummary = typeof TeamSummary.Type;

export const TeamDetail = Schema.Struct({
  team: TeamRun,
  members: Schema.Array(TeamMember),
  tasks: Schema.Array(TeamTask),
  messages: Schema.Array(TeamMessage),
});
export type TeamDetail = typeof TeamDetail.Type;

export const TeamsSnapshot = Schema.Struct({
  teams: Schema.Array(TeamSummary),
});
export type TeamsSnapshot = typeof TeamsSnapshot.Type;

export const TeamsSubscribeInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
});
export type TeamsSubscribeInput = typeof TeamsSubscribeInput.Type;

export const TeamGetInput = Schema.Struct({
  teamId: TeamId,
});
export type TeamGetInput = typeof TeamGetInput.Type;

export const TeamReviewTaskInput = Schema.Struct({
  teamId: TeamId,
  taskId: TeamTaskId,
  decision: TeamAcceptanceDecision,
  reason: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
});
export type TeamReviewTaskInput = typeof TeamReviewTaskInput.Type;

export const TeamCompleteInput = Schema.Struct({
  teamId: TeamId,
});
export type TeamCompleteInput = typeof TeamCompleteInput.Type;

export const TeamCancelInput = Schema.Struct({
  teamId: TeamId,
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
});
export type TeamCancelInput = typeof TeamCancelInput.Type;

export const TeamDeleteInput = Schema.Struct({
  teamId: TeamId,
});
export type TeamDeleteInput = typeof TeamDeleteInput.Type;

export const TeamDeleteResult = Schema.Struct({
  teamId: TeamId,
  deleted: Schema.Boolean,
});
export type TeamDeleteResult = typeof TeamDeleteResult.Type;

export const TeamCreateTaskSeed = Schema.Struct({
  id: Schema.optional(TeamTaskId),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(400)),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(8_000))),
  acceptanceCriteria: Schema.optional(Schema.String.check(Schema.isMaxLength(4_000))),
  dependsOn: Schema.optional(Schema.Array(TeamTaskId)),
  assignee: Schema.optional(TrimmedNonEmptyString),
});
export type TeamCreateTaskSeed = typeof TeamCreateTaskSeed.Type;

export const TeamTargetSelection = Schema.Struct({
  providerInstanceId: Schema.optional(ProviderInstanceId),
  model: Schema.optional(TrimmedNonEmptyString),
  options: Schema.optional(ProviderOptionSelections),
});
export type TeamTargetSelection = typeof TeamTargetSelection.Type;

export const TeamCreateRpcInput = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(240)),
  goal: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  startOrchestrator: Schema.optional(Schema.Boolean),
  target: Schema.optional(TeamTargetSelection),
  tasks: Schema.optional(Schema.Array(TeamCreateTaskSeed)),
});
export type TeamCreateRpcInput = typeof TeamCreateRpcInput.Type;

export const TeamAddTaskRpcInput = Schema.Struct({
  teamId: TeamId,
  id: Schema.optional(TeamTaskId),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(400)),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(8_000))),
  acceptanceCriteria: Schema.optional(Schema.String.check(Schema.isMaxLength(4_000))),
  dependsOn: Schema.optional(Schema.Array(TeamTaskId)),
  assignee: Schema.optional(TrimmedNonEmptyString),
});
export type TeamAddTaskRpcInput = typeof TeamAddTaskRpcInput.Type;

export const TeamSpawnMemberRpcInput = Schema.Struct({
  teamId: TeamId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  role: Schema.optional(TeamMemberRole),
  taskId: Schema.optional(TeamTaskId),
  prompt: Schema.optional(Schema.String.check(Schema.isMaxLength(16_000))),
  isolation: Schema.optional(TeamMemberIsolation),
  runtimeMode: Schema.optional(RuntimeMode),
  target: Schema.optional(TeamTargetSelection),
});
export type TeamSpawnMemberRpcInput = typeof TeamSpawnMemberRpcInput.Type;

export const TeamDispatchMemberRpcInput = Schema.Struct({
  teamId: TeamId,
  member: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(16_000)),
  taskId: Schema.optional(TeamTaskId),
});
export type TeamDispatchMemberRpcInput = typeof TeamDispatchMemberRpcInput.Type;

export const TeamPromptOrchestratorRpcInput = Schema.Struct({
  teamId: TeamId,
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(16_000)),
  target: Schema.optional(TeamTargetSelection),
});
export type TeamPromptOrchestratorRpcInput = typeof TeamPromptOrchestratorRpcInput.Type;

export const TeamStopMemberRpcInput = Schema.Struct({
  teamId: TeamId,
  member: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
});
export type TeamStopMemberRpcInput = typeof TeamStopMemberRpcInput.Type;

export const TeamCancelTaskRpcInput = Schema.Struct({
  teamId: TeamId,
  taskId: TeamTaskId,
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
});
export type TeamCancelTaskRpcInput = typeof TeamCancelTaskRpcInput.Type;

export const TeamPostNoteRpcInput = Schema.Struct({
  teamId: TeamId,
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(8_000)),
  to: Schema.optional(TrimmedNonEmptyString),
  taskId: Schema.optional(TeamTaskId),
});
export type TeamPostNoteRpcInput = typeof TeamPostNoteRpcInput.Type;

export const TeamUpdateMemberRpcInput = Schema.Struct({
  teamId: TeamId,
  member: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  role: Schema.optional(TeamMemberRole),
  isolation: Schema.optional(TeamMemberIsolation),
  target: Schema.optional(TeamTargetSelection),
});
export type TeamUpdateMemberRpcInput = typeof TeamUpdateMemberRpcInput.Type;

export const TeamSetupRequestId = TrimmedNonEmptyString.pipe(Schema.brand("TeamSetupRequestId"));
export type TeamSetupRequestId = typeof TeamSetupRequestId.Type;

export const TeamProposedMember = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  role: TeamMemberRole,
  taskId: Schema.optional(TeamTaskId),
  taskTitle: Schema.optional(Schema.String.check(Schema.isMaxLength(400))),
  prompt: Schema.optional(Schema.String.check(Schema.isMaxLength(16_000))),
  isolation: TeamMemberIsolation,
  target: Schema.optional(TeamTargetSelection),
});
export type TeamProposedMember = typeof TeamProposedMember.Type;

export const TeamSetupRequest = Schema.Struct({
  requestId: TeamSetupRequestId,
  teamId: TeamId,
  projectId: ProjectId,
  teamTitle: TrimmedNonEmptyString.check(Schema.isMaxLength(240)),
  parentThreadId: Schema.NullOr(ThreadId),
  members: Schema.Array(TeamProposedMember),
  createdAt: IsoDateTime,
});
export type TeamSetupRequest = typeof TeamSetupRequest.Type;

export const TeamSetupRequestsSnapshot = Schema.Struct({
  requests: Schema.Array(TeamSetupRequest),
});
export type TeamSetupRequestsSnapshot = typeof TeamSetupRequestsSnapshot.Type;

export const TeamSetupMemberDecision = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  role: TeamMemberRole,
  taskId: Schema.optional(TeamTaskId),
  prompt: Schema.optional(Schema.String.check(Schema.isMaxLength(16_000))),
  isolation: TeamMemberIsolation,
  runtimeMode: Schema.optional(RuntimeMode),
  target: Schema.optional(TeamTargetSelection),
});
export type TeamSetupMemberDecision = typeof TeamSetupMemberDecision.Type;

export const TeamAnswerSetupRequestInput = Schema.Struct({
  requestId: TeamSetupRequestId,
  decision: Schema.Literals(["approve", "reject"]),
  members: Schema.optional(Schema.Array(TeamSetupMemberDecision)),
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
});
export type TeamAnswerSetupRequestInput = typeof TeamAnswerSetupRequestInput.Type;

export class TeamRequestError extends Schema.TaggedError<TeamRequestError>()("TeamRequestError", {
  message: Schema.String,
}) {}

export const TeamWorkerBranchStatus = Schema.Literals([
  "ready",
  "dirty",
  "conflict",
  "no_changes",
  "already_merged",
  "merged",
  "cleaned",
  "missing",
]);
export type TeamWorkerBranchStatus = typeof TeamWorkerBranchStatus.Type;

export const TeamMergeWorkerPreview = Schema.Struct({
  member: Schema.String,
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  aheadCount: NonNegativeInt,
  dirtyFileCount: NonNegativeInt,
  wouldConflict: Schema.Boolean,
  conflictFiles: Schema.Array(Schema.String),
  changedFiles: Schema.optional(Schema.Array(Schema.String)),
  status: TeamWorkerBranchStatus,
  detail: Schema.NullOr(Schema.String),
});
export type TeamMergeWorkerPreview = typeof TeamMergeWorkerPreview.Type;

export const TeamMergePreviewInput = Schema.Struct({
  teamId: TeamId,
});
export type TeamMergePreviewInput = typeof TeamMergePreviewInput.Type;

export const TeamMergePreview = Schema.Struct({
  teamId: TeamId,
  targetBranch: Schema.NullOr(Schema.String),
  targetCwd: Schema.String,
  targetDirty: Schema.Boolean,
  targetHasRemote: Schema.Boolean,
  targetIsDefaultBranch: Schema.Boolean,
  mergeInProgress: Schema.Boolean,
  activeConflictFiles: Schema.Array(Schema.String),
  workers: Schema.Array(TeamMergeWorkerPreview),
});
export type TeamMergePreview = typeof TeamMergePreview.Type;

export const TeamMergeRpcInput = Schema.Struct({
  teamId: TeamId,
  commitDirtyWorkers: Schema.optional(Schema.Boolean),
  cleanupBranches: Schema.optional(Schema.Boolean),
  createPullRequest: Schema.optional(Schema.Boolean),
  pullRequestTitle: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(240))),
  pullRequestBody: Schema.optional(Schema.String.check(Schema.isMaxLength(8_000))),
  abortInProgressMerge: Schema.optional(Schema.Boolean),
  askOrchestratorToResolve: Schema.optional(Schema.Boolean),
});
export type TeamMergeRpcInput = typeof TeamMergeRpcInput.Type;

export const TeamMergeWorkerResultStatus = Schema.Literals([
  "merged",
  "already_merged",
  "no_changes",
  "conflicted",
  "skipped",
  "error",
]);
export type TeamMergeWorkerResultStatus = typeof TeamMergeWorkerResultStatus.Type;

export const TeamMergeWorkerResult = Schema.Struct({
  member: Schema.String,
  branch: Schema.NullOr(Schema.String),
  status: TeamMergeWorkerResultStatus,
  cleanedUp: Schema.Boolean,
  conflictFiles: Schema.Array(Schema.String),
  detail: Schema.NullOr(Schema.String),
});
export type TeamMergeWorkerResult = typeof TeamMergeWorkerResult.Type;

export const TeamMergeResult = Schema.Struct({
  teamId: TeamId,
  status: Schema.Literals(["merged", "conflicted", "no_changes", "aborted"]),
  targetBranch: Schema.NullOr(Schema.String),
  workers: Schema.Array(TeamMergeWorkerResult),
  conflictFiles: Schema.Array(Schema.String),
  orchestratorWoken: Schema.Boolean,
  pullRequestUrl: Schema.NullOr(Schema.String),
  pullRequestNumber: Schema.NullOr(NonNegativeInt),
  pullRequestError: Schema.NullOr(Schema.String),
  detail: TeamDetail,
});
export type TeamMergeResult = typeof TeamMergeResult.Type;
