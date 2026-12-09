import {
  OrchestratorMcpFailure,
  OrchestratorMcpTargetOptions,
  ProjectId,
  ProviderInstanceId,
  TeamId,
  TeamMember,
  TeamMemberIsolation,
  TeamMemberRole,
  TeamMergeResult,
  TeamMessage,
  TeamProposedMember,
  TeamRun,
  TeamStatus,
  TeamSummary,
  TeamTask,
  TeamTaskId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TeamService from "../../../teams/TeamService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const TEAM_READ_ACTIONS = ["list", "read"] as const;

const TeamTaskSeed = Schema.Struct({
  id: Schema.optional(TeamTaskId),
  title: TrimmedNonEmptyString,
  description: Schema.optional(Schema.String),
  acceptanceCriteria: Schema.optional(Schema.String),
  dependsOn: Schema.optional(Schema.Array(TeamTaskId)),
  assignee: Schema.optional(TrimmedNonEmptyString),
});

const TeamSpawnTarget = Schema.Struct({
  providerInstanceId: Schema.optional(ProviderInstanceId),
  model: Schema.optional(TrimmedNonEmptyString),
  options: Schema.optional(OrchestratorMcpTargetOptions),
});

const TeamTool = Tool.make("lde_team", {
  description:
    "Coordinate multi-agent teams with a shared dependency task graph, member roster, worktree workers, and acceptance gating. Default choice when splitting work into parallel workers or specialized roles (e.g. UI + backend, multi-file streams). create: start a team (`title`, `goal`, optional `tasks`). list/read: inspect teams or one team's tasks (`ready`, `blockedBy`), members, and messages. add_task: add a task with optional `dependsOn` and `acceptanceCriteria`. propose_roster: ask the user to configure provider/model/isolation for planned coworkers (`members`) and launch them. add_member / spawn_member / update_member: add, launch, or reconfigure a worker (`member`, `role`, `isolation`: 'shared'|'worktree', optional `taskId`, `target`). dispatch_member: send a turn (`member`, `prompt`). claim / handoff: worker claims a ready task and hands off with `summary` and `artifacts`. accept / reject: orchestrator gates a handoff with `reason`. cancel_task / note / complete / cancel / merge_branches.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...TEAM_READ_ACTIONS,
      "create",
      "add_task",
      "propose_roster",
      "add_member",
      "spawn_member",
      "update_member",
      "dispatch_member",
      "claim",
      "handoff",
      "accept",
      "reject",
      "cancel_task",
      "note",
      "complete",
      "cancel",
      "merge_branches",
    ]),
    teamId: Schema.optional(TeamId),
    projectId: Schema.optional(ProjectId),
    title: Schema.optional(TrimmedNonEmptyString),
    goal: Schema.optional(TrimmedNonEmptyString),
    description: Schema.optional(Schema.String),
    acceptanceCriteria: Schema.optional(Schema.String),
    tasks: Schema.optional(Schema.Array(TeamTaskSeed)),
    members: Schema.optional(Schema.Array(TeamProposedMember)),
    taskId: Schema.optional(TeamTaskId),
    dependsOn: Schema.optional(Schema.Array(TeamTaskId)),
    member: Schema.optional(TrimmedNonEmptyString),
    role: Schema.optional(TeamMemberRole),
    isolation: Schema.optional(TeamMemberIsolation),
    target: Schema.optional(TeamSpawnTarget),
    prompt: Schema.optional(Schema.String),
    summary: Schema.optional(Schema.String),
    artifacts: Schema.optional(Schema.Array(Schema.String)),
    reason: Schema.optional(Schema.String),
    body: Schema.optional(Schema.String),
    status: Schema.optional(TeamStatus),
    commitDirtyWorkers: Schema.optional(Schema.Boolean),
    cleanupBranches: Schema.optional(Schema.Boolean),
    createPullRequest: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    team: Schema.optional(TeamRun),
    members: Schema.optional(Schema.Array(TeamMember)),
    tasks: Schema.optional(Schema.Array(TeamTask)),
    messages: Schema.optional(Schema.Array(TeamMessage)),
    teams: Schema.optional(Schema.Array(TeamSummary)),
    newlyReadyTaskIds: Schema.optional(Schema.Array(TeamTaskId)),
    allTasksAccepted: Schema.optional(Schema.Boolean),
    mergeResult: Schema.optional(TeamMergeResult),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    TeamService.TeamService,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Coordinate an agent team")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

export const TeamToolkit = Toolkit.make(TeamTool);
