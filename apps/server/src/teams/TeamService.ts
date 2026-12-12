import {
  CommandId,
  MessageId,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  type ProviderInteractionMode,
  type RuntimeMode,
  TeamAcceptanceDecision,
  type TeamAcceptanceVerdict,
  type TeamAnswerSetupRequestInput,
  TeamDetail,
  TeamId,
  TeamMember,
  TeamMemberIsolation,
  TeamMemberRole,
  TeamMemberStatus,
  TeamMergePreview,
  TeamMergeResult,
  type TeamMergeRpcInput,
  TeamMessage,
  TeamMessageKind,
  type TeamProposedMember,
  TeamRun,
  type TeamSetupMemberDecision,
  type TeamSetupRequest,
  TeamSetupRequestId,
  type TeamSetupRequestsSnapshot,
  TeamsSnapshot,
  TeamStatus,
  type TeamSummary,
  TeamTask,
  TeamTaskId,
  TeamTaskStatus,
  ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as AcceptanceJudge from "./AcceptanceJudge.ts";
import { makeTeamMerge } from "./TeamMerge.ts";

export class TeamError extends Schema.TaggedError<TeamError>()("TeamError", {
  category: Schema.Literals([
    "not_found",
    "invalid_request",
    "conflict",
    "state_error",
    "persistence_error",
    "dispatch_error",
  ]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface CreateTeamTaskInput {
  readonly id?: TeamTaskId | undefined;
  readonly title: string;
  readonly description?: string | undefined;
  readonly acceptanceCriteria?: string | undefined;
  readonly dependsOn?: ReadonlyArray<TeamTaskId> | undefined;
  readonly assignee?: string | undefined;
}

export interface CreateTeamMemberInput {
  readonly name: string;
  readonly role?: TeamMemberRole | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  readonly isolation?: TeamMemberIsolation | undefined;
}

export interface CreateTeamInput {
  readonly title: string;
  readonly goal: string;
  readonly projectId: ProjectId;
  readonly orchestratorThreadId?: ThreadId | undefined;
  readonly startOrchestrator?: boolean | undefined;
  readonly target?: SpawnMemberTargetInput | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly tasks?: ReadonlyArray<CreateTeamTaskInput> | undefined;
  readonly members?: ReadonlyArray<CreateTeamMemberInput> | undefined;
}

export interface PromptOrchestratorInput {
  readonly teamId: TeamId;
  readonly prompt: string;
  readonly target?: SpawnMemberTargetInput | undefined;
}

export interface StopMemberInput {
  readonly teamId: TeamId;
  readonly member: string;
  readonly reason?: string | undefined;
}

export interface UpdateMemberInput {
  readonly teamId: TeamId;
  readonly member: string;
  readonly role?: TeamMemberRole | undefined;
  readonly isolation?: TeamMemberIsolation | undefined;
  readonly target?: SpawnMemberTargetInput | undefined;
}

export interface SpawnMemberTargetInput {
  readonly providerInstanceId?: ProviderInstanceId | undefined;
  readonly model?: string | undefined;
  readonly options?: ModelSelection["options"] | undefined;
}

export interface SpawnMemberInput {
  readonly teamId: TeamId;
  readonly name: string;
  readonly role?: TeamMemberRole | undefined;
  readonly taskId?: TeamTaskId | undefined;
  readonly prompt?: string | undefined;
  readonly isolation?: TeamMemberIsolation | undefined;
  readonly target?: SpawnMemberTargetInput | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly interactive?: boolean | undefined;
}

export interface RequestInteractiveSetupInput {
  readonly teamId: TeamId;
  readonly members: ReadonlyArray<TeamProposedMember>;
  readonly autoApproveWithoutUi?: boolean | undefined;
}

export interface DispatchMemberInput {
  readonly teamId: TeamId;
  readonly name: string;
  readonly prompt: string;
  readonly taskId?: TeamTaskId | undefined;
}

export interface ClaimTaskInput {
  readonly teamId: TeamId;
  readonly taskId: TeamTaskId;
  readonly member: string;
  readonly threadId?: ThreadId | undefined;
  readonly reassign?: boolean | undefined;
}

export interface HandoffTaskInput {
  readonly teamId: TeamId;
  readonly taskId: TeamTaskId;
  readonly member: string;
  readonly summary: string;
  readonly artifacts?: ReadonlyArray<string> | undefined;
  readonly callerThreadId?: ThreadId | undefined;
}

export interface ReviewTaskInput {
  readonly teamId: TeamId;
  readonly taskId: TeamTaskId;
  readonly decision: TeamAcceptanceDecision;
  readonly reason: string;
  readonly decidedBy: string;
}

export interface ReviewTaskResult {
  readonly detail: TeamDetail;
  readonly verdict: TeamAcceptanceVerdict;
  readonly newlyReadyTaskIds: ReadonlyArray<TeamTaskId>;
  readonly allTasksAccepted: boolean;
}

export interface PostMessageInput {
  readonly teamId: TeamId;
  readonly from: string;
  readonly to?: string | undefined;
  readonly taskId?: TeamTaskId | undefined;
  readonly kind?: TeamMessageKind | undefined;
  readonly body: string;
}

interface TeamRow {
  readonly team_id: string;
  readonly title: string;
  readonly goal: string;
  readonly project_id: string;
  readonly orchestrator_thread_id: string | null;
  readonly status: TeamStatus;
  readonly created_at: string;
  readonly updated_at: string;
  readonly ended_at: string | null;
  readonly merged_at: string | null;
}

interface TeamMemberRow {
  readonly team_id: string;
  readonly name: string;
  readonly role: TeamMemberRole;
  readonly thread_id: string | null;
  readonly model_selection_json: string | null;
  readonly isolation: TeamMemberIsolation;
  readonly status: TeamMemberStatus;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TeamTaskRow {
  readonly team_id: string;
  readonly task_id: string;
  readonly title: string;
  readonly description: string;
  readonly acceptance_criteria: string | null;
  readonly status: TeamTaskStatus;
  readonly depends_on_json: string;
  readonly assignee: string | null;
  readonly claimed_by_thread_id: string | null;
  readonly handoff_summary: string | null;
  readonly handoff_artifacts_json: string;
  readonly acceptance_verdict_json: string | null;
  readonly revision: number | bigint;
  readonly created_at: string;
  readonly updated_at: string;
  readonly handoff_at: string | null;
  readonly decided_at: string | null;
}

interface TeamMessageRow {
  readonly id: string;
  readonly team_id: string;
  readonly task_id: string | null;
  readonly sender: string;
  readonly recipient: string | null;
  readonly kind: TeamMessageKind;
  readonly body: string;
  readonly created_at: string;
}

const StringArrayJson = Schema.fromJsonString(Schema.Array(Schema.String));
const TaskIdArrayJson = Schema.fromJsonString(Schema.Array(TeamTaskId));
const ModelSelectionJson = Schema.fromJsonString(ModelSelection);
const AcceptanceVerdictJson = Schema.fromJsonString(
  Schema.Struct({
    decision: TeamAcceptanceDecision,
    reason: Schema.String,
    judge: Schema.String,
    decidedBy: Schema.String,
    decidedAt: Schema.String,
  }),
);

const encodeStringArray = Schema.encodeSync(StringArrayJson);
const decodeStringArray = Schema.decodeUnknownOption(StringArrayJson);
const encodeTaskIdArray = Schema.encodeSync(TaskIdArrayJson);
const decodeTaskIdArray = Schema.decodeUnknownOption(TaskIdArrayJson);
const encodeModelSelection = Schema.encodeSync(ModelSelectionJson);
const decodeModelSelection = Schema.decodeUnknownOption(ModelSelectionJson);
const encodeAcceptanceVerdict = Schema.encodeSync(AcceptanceVerdictJson);
const decodeAcceptanceVerdict = Schema.decodeUnknownOption(AcceptanceVerdictJson);

const isTeamError = Schema.is(TeamError);

const teamErr = (category: TeamError["category"], message: string, cause?: unknown): TeamError =>
  new TeamError({ category, message, ...(cause === undefined ? {} : { cause }) });

const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));

const MESSAGES_LIMIT = 100;

function decodeTeamRun(row: TeamRow): TeamRun {
  return {
    id: TeamId.make(row.team_id),
    title: row.title,
    goal: row.goal,
    projectId: ProjectId.make(row.project_id),
    orchestratorThreadId:
      row.orchestrator_thread_id === null ? null : ThreadId.make(row.orchestrator_thread_id),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
    mergedAt: row.merged_at,
  };
}

function decodeTeamMember(row: TeamMemberRow): TeamMember {
  const modelSelection =
    row.model_selection_json === null
      ? null
      : Option.getOrNull(decodeModelSelection(row.model_selection_json));
  return {
    teamId: TeamId.make(row.team_id),
    name: row.name,
    role: row.role,
    threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
    modelSelection,
    isolation: row.isolation,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function decodeTeamTasks(rows: ReadonlyArray<TeamTaskRow>): Array<TeamTask> {
  const statusById = new Map<string, TeamTaskStatus>(rows.map((row) => [row.task_id, row.status]));
  return rows.map((row) => {
    const dependsOn = Option.getOrElse(decodeTaskIdArray(row.depends_on_json), () => []);
    const blockedBy = dependsOn.filter((depId) => statusById.get(depId) !== "accepted");
    const handoffArtifacts = Option.getOrElse(
      decodeStringArray(row.handoff_artifacts_json),
      () => [],
    );
    const acceptanceVerdict =
      row.acceptance_verdict_json === null
        ? null
        : Option.getOrNull(decodeAcceptanceVerdict(row.acceptance_verdict_json));
    return {
      teamId: TeamId.make(row.team_id),
      id: TeamTaskId.make(row.task_id),
      title: row.title,
      description: row.description,
      acceptanceCriteria: row.acceptance_criteria,
      status: row.status,
      dependsOn,
      blockedBy,
      ready: row.status === "pending" && blockedBy.length === 0,
      assignee: row.assignee,
      claimedByThreadId:
        row.claimed_by_thread_id === null ? null : ThreadId.make(row.claimed_by_thread_id),
      handoffSummary: row.handoff_summary,
      handoffArtifacts,
      acceptanceVerdict,
      revision: Number(row.revision),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      handoffAt: row.handoff_at,
      decidedAt: row.decided_at,
    };
  });
}

function decodeTeamMessage(row: TeamMessageRow): TeamMessage {
  return {
    id: row.id,
    teamId: TeamId.make(row.team_id),
    taskId: row.task_id === null ? null : TeamTaskId.make(row.task_id),
    from: row.sender,
    to: row.recipient,
    kind: row.kind,
    body: row.body,
    createdAt: row.created_at,
  };
}

function summarizeTeam(
  team: TeamRun,
  members: ReadonlyArray<TeamMember>,
  tasks: ReadonlyArray<TeamTask>,
): TeamSummary {
  const counts = {
    total: tasks.length,
    pending: 0,
    inProgress: 0,
    handoff: 0,
    accepted: 0,
    rejected: 0,
    cancelled: 0,
    ready: 0,
  };
  for (const task of tasks) {
    if (task.ready) counts.ready += 1;
    switch (task.status) {
      case "pending":
        counts.pending += 1;
        break;
      case "in_progress":
        counts.inProgress += 1;
        break;
      case "handoff":
        counts.handoff += 1;
        break;
      case "accepted":
        counts.accepted += 1;
        break;
      case "rejected":
        counts.rejected += 1;
        break;
      case "cancelled":
        counts.cancelled += 1;
        break;
    }
  }
  const activeMembers = members.filter((member) => member.status !== "removed");
  return {
    team,
    counts,
    memberCount: activeMembers.length,
    activeMemberCount: activeMembers.filter((member) => member.status === "working").length,
    workerThreadIds: activeMembers.flatMap((member) =>
      member.threadId === null ? [] : [member.threadId],
    ),
  };
}

function validateTaskGraph(
  tasks: ReadonlyArray<{ readonly id: TeamTaskId; readonly dependsOn: ReadonlyArray<TeamTaskId> }>,
): string | null {
  const byId = new Map(tasks.map((task) => [task.id, task.dependsOn]));
  for (const task of tasks) {
    for (const depId of task.dependsOn) {
      if (depId === task.id) {
        return `Task ${task.id} cannot depend on itself.`;
      }
      if (!byId.has(depId)) {
        return `Task ${task.id} depends on unknown task ${depId}.`;
      }
    }
  }
  const state = new Map<TeamTaskId, "visiting" | "visited">();
  const visit = (id: TeamTaskId): string | null => {
    const current = state.get(id);
    if (current === "visiting") return `Dependency cycle involving task ${id}.`;
    if (current === "visited") return null;
    state.set(id, "visiting");
    for (const depId of byId.get(id) ?? []) {
      const cycle = visit(depId);
      if (cycle !== null) return cycle;
    }
    state.set(id, "visited");
    return null;
  };
  for (const task of tasks) {
    const cycle = visit(task.id);
    if (cycle !== null) return cycle;
  }
  return null;
}

function nextGeneratedTaskId(existingIds: ReadonlySet<string>): TeamTaskId {
  let index = existingIds.size + 1;
  while (existingIds.has(`T${index}`)) {
    index += 1;
  }
  return TeamTaskId.make(`T${index}`);
}

function formatWorkerInitialPrompt(input: {
  readonly team: TeamRun;
  readonly memberName: string;
  readonly role: TeamMemberRole;
  readonly task: TeamTask | undefined;
  readonly readyTasks: ReadonlyArray<TeamTask>;
  readonly extraPrompt: string | undefined;
}): string {
  const lines = [
    `You are member "${input.memberName}" (role: ${input.role}) on team "${input.team.title}" (${input.team.id}).`,
    `Team goal: ${input.team.goal}`,
    "",
  ];
  if (input.task !== undefined) {
    lines.push(
      `Assigned task ${input.task.id}: ${input.task.title} (already claimed for you)`,
      ...(input.task.description ? [`Description: ${input.task.description}`] : []),
      ...(input.task.acceptanceCriteria
        ? [`Acceptance criteria: ${input.task.acceptanceCriteria}`]
        : []),
      "",
    );
  } else if (input.readyTasks.length > 0) {
    lines.push("Ready tasks you may claim:");
    for (const task of input.readyTasks) {
      lines.push(`- ${task.id}: ${task.title}`);
    }
    lines.push("");
  }
  if (input.extraPrompt !== undefined && input.extraPrompt.trim().length > 0) {
    lines.push(input.extraPrompt.trim(), "");
  }
  lines.push(
    "Use the `lde_team` MCP tool (call `tool_search` for `lde_team` if not already loaded) to coordinate:",
    `- Read the board: lde_team({ action: "read", teamId: "${input.team.id}" })`,
    ...(input.task === undefined
      ? [
          `- Claim a task before starting: lde_team({ action: "claim", teamId: "${input.team.id}", taskId: "<taskId>", member: "${input.memberName}" })`,
        ]
      : []),
    `- Hand off when ready for review: lde_team({ action: "handoff", teamId: "${input.team.id}", taskId: "${input.task?.id ?? "<taskId>"}", member: "${input.memberName}", summary: "...", artifacts: [...] })`,
    `- Post a progress note if blocked: lde_team({ action: "note", teamId: "${input.team.id}", member: "${input.memberName}", body: "..." })`,
  );
  return lines.join("\n");
}

function formatOrchestratorInitialPrompt(input: {
  readonly teamId: TeamId;
  readonly title: string;
  readonly goal: string;
  readonly tasks: ReadonlyArray<{ readonly id: TeamTaskId; readonly title: string }>;
  readonly extraPrompt?: string | undefined;
}): string {
  const lines = [
    `You are the orchestrator for team "${input.title}" (${input.teamId}).`,
    `Goal: ${input.goal}`,
    "",
  ];
  if (input.tasks.length > 0) {
    lines.push("Initial tasks:");
    for (const task of input.tasks) {
      lines.push(`- ${task.id}: ${task.title}`);
    }
    lines.push("");
  }
  if (input.extraPrompt !== undefined && input.extraPrompt.trim().length > 0) {
    lines.push(input.extraPrompt.trim(), "");
  }
  lines.push(
    "Coordinate using the `lde_team` MCP tool (call `tool_search` for `lde_team` if not already loaded):",
    `- Inspect board state: lde_team({ action: "read", teamId: "${input.teamId}" })`,
    `- Add tasks with optional dependencies: lde_team({ action: "add_task", teamId: "${input.teamId}", title: "...", dependsOn: [...] })`,
    `- Propose coworkers for the user to pick providers/models and confirm setup before spawning: lde_team({ action: "propose_roster", teamId: "${input.teamId}", members: [{ name: "worker-name", role: "implementation", isolation: "worktree", taskId: "...", prompt: "..." }] })`,
    `- Spawn or relaunch a single worker (prefer isolation: "worktree" for writers): lde_team({ action: "spawn_member", teamId: "${input.teamId}", member: "worker-name", isolation: "worktree", taskId: "..." })`,
    `- Review handoffs: lde_team({ action: "accept" | "reject", teamId: "${input.teamId}", taskId: "...", reason: "..." })`,
    `- Finish when all tasks pass: lde_team({ action: "complete", teamId: "${input.teamId}" })`,
  );
  return lines.join("\n");
}

export class TeamService extends Context.Service<
  TeamService,
  {
    readonly createTeam: (input: CreateTeamInput) => Effect.Effect<TeamDetail, TeamError>;
    readonly getTeam: (teamId: TeamId) => Effect.Effect<TeamDetail, TeamError>;
    readonly listTeams: (filter?: {
      readonly projectId?: ProjectId | undefined;
      readonly status?: TeamStatus | undefined;
      readonly orchestratorThreadId?: ThreadId | undefined;
    }) => Effect.Effect<ReadonlyArray<TeamSummary>, TeamError>;
    readonly findTeamForThread: (threadId: ThreadId) => Effect.Effect<TeamDetail | null, TeamError>;
    readonly addTask: (
      teamId: TeamId,
      input: CreateTeamTaskInput,
    ) => Effect.Effect<TeamDetail, TeamError>;
    readonly addMember: (
      teamId: TeamId,
      input: CreateTeamMemberInput,
    ) => Effect.Effect<TeamDetail, TeamError>;
    readonly spawnMember: (input: SpawnMemberInput) => Effect.Effect<TeamDetail, TeamError>;
    readonly dispatchMember: (input: DispatchMemberInput) => Effect.Effect<TeamDetail, TeamError>;
    readonly promptOrchestrator: (
      input: PromptOrchestratorInput,
    ) => Effect.Effect<TeamDetail, TeamError>;
    readonly stopMember: (input: StopMemberInput) => Effect.Effect<TeamDetail, TeamError>;
    readonly updateMember: (input: UpdateMemberInput) => Effect.Effect<TeamDetail, TeamError>;
    readonly claimTask: (input: ClaimTaskInput) => Effect.Effect<TeamDetail, TeamError>;
    readonly handoffTask: (input: HandoffTaskInput) => Effect.Effect<TeamDetail, TeamError>;
    readonly reviewTask: (input: ReviewTaskInput) => Effect.Effect<ReviewTaskResult, TeamError>;
    readonly cancelTask: (input: {
      readonly teamId: TeamId;
      readonly taskId: TeamTaskId;
      readonly reason?: string | undefined;
      readonly actor?: string | undefined;
    }) => Effect.Effect<TeamDetail, TeamError>;
    readonly postNote: (input: PostMessageInput) => Effect.Effect<TeamDetail, TeamError>;
    readonly completeTeam: (teamId: TeamId) => Effect.Effect<TeamDetail, TeamError>;
    readonly cancelTeam: (input: {
      readonly teamId: TeamId;
      readonly reason?: string | undefined;
    }) => Effect.Effect<TeamDetail, TeamError>;
    readonly deleteTeam: (
      teamId: TeamId,
    ) => Effect.Effect<{ readonly teamId: TeamId; readonly deleted: boolean }, TeamError>;
    readonly getMergePreview: (teamId: TeamId) => Effect.Effect<TeamMergePreview, TeamError>;
    readonly mergeTeamBranches: (
      input: TeamMergeRpcInput,
    ) => Effect.Effect<TeamMergeResult, TeamError>;
    readonly requestInteractiveSetup: (
      input: RequestInteractiveSetupInput,
    ) => Effect.Effect<TeamDetail, TeamError>;
    readonly answerSetupRequest: (
      input: TeamAnswerSetupRequestInput,
    ) => Effect.Effect<{ readonly accepted: boolean }, TeamError>;
    readonly subscribeSetupRequests: (input?: {
      readonly projectId?: ProjectId | undefined;
    }) => Stream.Stream<TeamSetupRequestsSnapshot, TeamError>;
    readonly subscribe: (input?: {
      readonly projectId?: ProjectId | undefined;
    }) => Stream.Stream<TeamsSnapshot, TeamError>;
  }
>()("lde/teams/TeamService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const judge = yield* AcceptanceJudge.AcceptanceJudge;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const gitWorkflow = Option.getOrUndefined(
    yield* Effect.serviceOption(GitWorkflowService.GitWorkflowService),
  );
  const taskFolders = Option.getOrUndefined(yield* Effect.serviceOption(TaskFolders.TaskFolders));
  const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const updates = yield* PubSub.unbounded<void>();
  const setupUpdates = yield* PubSub.unbounded<void>();
  let setupSubscriberCount = 0;
  const pendingSetupRequests = new Map<
    TeamSetupRequestId,
    {
      readonly request: TeamSetupRequest;
      readonly deferred: Deferred.Deferred<
        | { readonly approved: true; readonly members: ReadonlyArray<TeamSetupMemberDecision> }
        | { readonly approved: false; readonly reason?: string | undefined }
      >;
    }
  >();
  const setupSnapshot = (projectId?: ProjectId): TeamSetupRequestsSnapshot => ({
    requests: [...pendingSetupRequests.values()]
      .map((entry) => entry.request)
      .filter((req) => projectId === undefined || req.projectId === projectId),
  });
  const notifySetupSubscribers = PubSub.publish(setupUpdates, undefined).pipe(Effect.asVoid);

  // Archive any legacy worker threads from already-completed/cancelled teams so they stay out of the sidebar.
  yield* sql<{ readonly thread_id: string }>`
    SELECT DISTINCT m.thread_id
    FROM team_members m
    JOIN teams t ON t.team_id = m.team_id
    WHERE m.thread_id IS NOT NULL
      AND t.status IN ('completed', 'cancelled')
      AND (t.orchestrator_thread_id IS NULL OR m.thread_id != t.orchestrator_thread_id)
  `.pipe(
    Effect.flatMap((rows) =>
      Effect.forEach(rows, (row) => {
        const threadId = ThreadId.make(row.thread_id);
        return threads.getThreadShell(threadId).pipe(
          Effect.flatMap((shell) =>
            shell !== null && shell.archivedAt === null
              ? threads
                  .dispatch({
                    type: "thread.archive",
                    commandId: CommandId.make(`team:reconcile:${threadId}`),
                    threadId,
                  })
                  .pipe(Effect.ignore)
              : Effect.void,
          ),
          Effect.ignore,
        );
      }),
    ),
    Effect.ignore,
  );

  const mapPersistence = (operation: string) => (cause: unknown) =>
    teamErr("persistence_error", `Team storage error during ${operation}.`, cause);
  const catchPersistence = (operation: string) =>
    Effect.mapError((error: unknown) =>
      isTeamError(error) ? error : mapPersistence(operation)(error),
    );

  const loadTeamRow = Effect.fn("TeamService.loadTeamRow")(function* (teamId: TeamId) {
    const rows = yield* sql<TeamRow>`
      SELECT team_id, title, goal, project_id, orchestrator_thread_id, status, created_at, updated_at, ended_at, merged_at
      FROM teams
      WHERE team_id = ${teamId}
    `.pipe(Effect.mapError(mapPersistence("loadTeamRow")));
    const row = rows[0];
    if (row === undefined) {
      return yield* teamErr("not_found", `Team ${teamId} was not found.`);
    }
    return row;
  });

  const loadDetailInSql = Effect.fn("TeamService.loadDetailInSql")(function* (teamId: TeamId) {
    const teamRow = yield* loadTeamRow(teamId);
    const memberRows = yield* sql<TeamMemberRow>`
      SELECT team_id, name, role, thread_id, model_selection_json, isolation, status, created_at, updated_at
      FROM team_members
      WHERE team_id = ${teamId}
      ORDER BY created_at ASC, name ASC
    `.pipe(Effect.mapError(mapPersistence("loadMembers")));
    const taskRows = yield* sql<TeamTaskRow>`
      SELECT team_id, task_id, title, description, acceptance_criteria, status, depends_on_json,
             assignee, claimed_by_thread_id, handoff_summary, handoff_artifacts_json,
             acceptance_verdict_json, revision, created_at, updated_at, handoff_at, decided_at
      FROM team_tasks
      WHERE team_id = ${teamId}
      ORDER BY created_at ASC, task_id ASC
    `.pipe(Effect.mapError(mapPersistence("loadTasks")));
    const messageRows = yield* sql<TeamMessageRow>`
      SELECT id, team_id, task_id, sender, recipient, kind, body, created_at
      FROM team_messages
      WHERE team_id = ${teamId}
      ORDER BY created_at DESC, id DESC
      LIMIT ${MESSAGES_LIMIT}
    `.pipe(Effect.mapError(mapPersistence("loadMessages")));
    return {
      team: decodeTeamRun(teamRow),
      members: memberRows.map(decodeTeamMember),
      tasks: decodeTeamTasks(taskRows),
      messages: messageRows.toReversed().map(decodeTeamMessage),
    } satisfies TeamDetail;
  });

  const notifySubscribers = PubSub.publish(updates, undefined).pipe(Effect.asVoid, Effect.ignore);

  const insertMessage = Effect.fn("TeamService.insertMessage")(function* (input: {
    readonly teamId: TeamId;
    readonly taskId: TeamTaskId | null;
    readonly sender: string;
    readonly recipient: string | null;
    readonly kind: TeamMessageKind;
    readonly body: string;
    readonly createdAt: string;
  }) {
    const id = `tmsg:${yield* random.uuidV4()}`;
    yield* sql`
      INSERT INTO team_messages (id, team_id, task_id, sender, recipient, kind, body, created_at)
      VALUES (
        ${id},
        ${input.teamId},
        ${input.taskId},
        ${input.sender},
        ${input.recipient},
        ${input.kind},
        ${input.body},
        ${input.createdAt}
      )
    `.pipe(Effect.mapError(mapPersistence("insertMessage")));
  });

  const listTeams = Effect.fn("TeamService.listTeams")(function* (filter?: {
    readonly projectId?: ProjectId | undefined;
    readonly status?: TeamStatus | undefined;
    readonly orchestratorThreadId?: ThreadId | undefined;
  }) {
    const rows = yield* sql<TeamRow>`
      SELECT team_id, title, goal, project_id, orchestrator_thread_id, status, created_at, updated_at, ended_at, merged_at
      FROM teams
      ORDER BY updated_at DESC, created_at DESC
    `.pipe(Effect.mapError(mapPersistence("listTeams")));
    const filtered = rows.filter((row) => {
      if (filter?.projectId !== undefined && row.project_id !== filter.projectId) return false;
      if (filter?.status !== undefined && row.status !== filter.status) return false;
      if (
        filter?.orchestratorThreadId !== undefined &&
        row.orchestrator_thread_id !== filter.orchestratorThreadId
      ) {
        return false;
      }
      return true;
    });
    const summaries: Array<TeamSummary> = [];
    for (const row of filtered) {
      const teamId = TeamId.make(row.team_id);
      const memberRows = yield* sql<TeamMemberRow>`
        SELECT team_id, name, role, thread_id, model_selection_json, isolation, status, created_at, updated_at
        FROM team_members
        WHERE team_id = ${teamId}
      `.pipe(Effect.mapError(mapPersistence("listTeamMembers")));
      const taskRows = yield* sql<TeamTaskRow>`
        SELECT team_id, task_id, title, description, acceptance_criteria, status, depends_on_json,
               assignee, claimed_by_thread_id, handoff_summary, handoff_artifacts_json,
               acceptance_verdict_json, revision, created_at, updated_at, handoff_at, decided_at
        FROM team_tasks
        WHERE team_id = ${teamId}
      `.pipe(Effect.mapError(mapPersistence("listTeamTasks")));
      summaries.push(
        summarizeTeam(
          decodeTeamRun(row),
          memberRows.map(decodeTeamMember),
          decodeTeamTasks(taskRows),
        ),
      );
    }
    return summaries;
  });

  const getTeam = Effect.fn("TeamService.getTeam")(function* (teamId: TeamId) {
    return yield* loadDetailInSql(teamId);
  });

  const findTeamForThread = Effect.fn("TeamService.findTeamForThread")(function* (
    threadId: ThreadId,
  ) {
    const orchestratorRows = yield* sql<TeamRow>`
      SELECT team_id, title, goal, project_id, orchestrator_thread_id, status, created_at, updated_at, ended_at, merged_at
      FROM teams
      WHERE orchestrator_thread_id = ${threadId}
      ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, updated_at DESC
      LIMIT 1
    `.pipe(Effect.mapError(mapPersistence("findTeamByOrchestrator")));
    if (orchestratorRows[0] !== undefined) {
      return yield* loadDetailInSql(TeamId.make(orchestratorRows[0].team_id));
    }
    const memberRows = yield* sql<{ readonly team_id: string }>`
      SELECT m.team_id
      FROM team_members m
      JOIN teams t ON t.team_id = m.team_id
      WHERE m.thread_id = ${threadId} AND m.status != 'removed'
      ORDER BY CASE WHEN t.status = 'active' THEN 0 ELSE 1 END, t.updated_at DESC
      LIMIT 1
    `.pipe(Effect.mapError(mapPersistence("findTeamByMember")));
    if (memberRows[0] !== undefined) {
      return yield* loadDetailInSql(TeamId.make(memberRows[0].team_id));
    }
    return null;
  });

  const createTeam = Effect.fn("TeamService.createTeam")(function* (input: CreateTeamInput) {
    const now = yield* isoNow;
    const teamId = TeamId.make(`team:${yield* random.uuidV4()}`);
    const members = input.members ?? [];
    const seenMembers = new Set<string>();
    for (const member of members) {
      if (seenMembers.has(member.name)) {
        return yield* teamErr("invalid_request", `Duplicate member name "${member.name}".`);
      }
      seenMembers.add(member.name);
    }
    const assignedTaskIds = new Set<string>();
    const normalizedTasks: Array<{
      readonly id: TeamTaskId;
      readonly title: string;
      readonly description: string;
      readonly acceptanceCriteria: string | null;
      readonly dependsOn: ReadonlyArray<TeamTaskId>;
      readonly assignee: string | null;
    }> = [];
    for (const task of input.tasks ?? []) {
      const id = task.id ?? nextGeneratedTaskId(assignedTaskIds);
      if (assignedTaskIds.has(id)) {
        return yield* teamErr("invalid_request", `Duplicate task id "${id}".`);
      }
      assignedTaskIds.add(id);
      if (task.assignee !== undefined && !seenMembers.has(task.assignee)) {
        return yield* teamErr(
          "invalid_request",
          `Task ${id} is assigned to unknown member "${task.assignee}".`,
        );
      }
      normalizedTasks.push({
        id,
        title: task.title,
        description: task.description ?? "",
        acceptanceCriteria: task.acceptanceCriteria ?? null,
        dependsOn: [...new Set(task.dependsOn ?? [])],
        assignee: task.assignee ?? null,
      });
    }
    const graphError = validateTaskGraph(normalizedTasks);
    if (graphError !== null) {
      return yield* teamErr("invalid_request", graphError);
    }

    let launchOrchestratorConfig:
      | {
          readonly threadId: ThreadId;
          readonly modelSelection: ModelSelection;
          readonly runtimeMode: RuntimeMode;
          readonly interactionMode: ProviderInteractionMode;
        }
      | undefined;
    if (input.orchestratorThreadId === undefined && input.startOrchestrator === true) {
      const resolved = yield* resolveLaunchConfig({
        projectId: input.projectId,
        orchestratorThreadId: null,
        target: input.target,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        isolation: "shared",
      });
      launchOrchestratorConfig = {
        threadId: ThreadId.make(`mcp:team:orch:${yield* random.uuidV4()}`),
        modelSelection: resolved.modelSelection,
        runtimeMode: resolved.runtimeMode,
        interactionMode: resolved.interactionMode,
      };
    }

    const orchestratorThreadId =
      input.orchestratorThreadId ?? launchOrchestratorConfig?.threadId ?? null;

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO teams (
              team_id, title, goal, project_id, orchestrator_thread_id, status, created_at, updated_at, ended_at, merged_at
            ) VALUES (
              ${teamId},
              ${input.title},
              ${input.goal},
              ${input.projectId},
              ${orchestratorThreadId},
              ${"active"},
              ${now},
              ${now},
              ${null},
              ${null}
            )
          `;
          for (const member of members) {
            yield* sql`
              INSERT INTO team_members (
                team_id, name, role, thread_id, model_selection_json, isolation, status, created_at, updated_at
              ) VALUES (
                ${teamId},
                ${member.name},
                ${member.role ?? "general"},
                ${member.threadId ?? null},
                ${member.modelSelection === undefined ? null : encodeModelSelection(member.modelSelection)},
                ${member.isolation ?? "shared"},
                ${member.threadId === undefined ? "idle" : "working"},
                ${now},
                ${now}
              )
            `;
          }
          for (const task of normalizedTasks) {
            yield* sql`
              INSERT INTO team_tasks (
                team_id, task_id, title, description, acceptance_criteria, status, depends_on_json,
                assignee, claimed_by_thread_id, handoff_summary, handoff_artifacts_json,
                acceptance_verdict_json, revision, created_at, updated_at, handoff_at, decided_at
              ) VALUES (
                ${teamId},
                ${task.id},
                ${task.title},
                ${task.description},
                ${task.acceptanceCriteria},
                ${"pending"},
                ${encodeTaskIdArray(task.dependsOn)},
                ${task.assignee},
                ${null},
                ${null},
                ${"[]"},
                ${null},
                ${1},
                ${now},
                ${now},
                ${null},
                ${null}
              )
            `;
          }
        }),
      )
      .pipe(Effect.mapError(mapPersistence("createTeam")));

    if (launchOrchestratorConfig !== undefined) {
      const commandId = CommandId.make(`team:orch-spawn:${yield* random.uuidV4()}`);
      const messageId = MessageId.make(`team:orch-msg:${yield* random.uuidV4()}`);
      yield* launches
        .launch({
          commandId,
          threadId: launchOrchestratorConfig.threadId,
          projectId: input.projectId,
          title: input.title,
          titleRenamed: true,
          modelSelection: launchOrchestratorConfig.modelSelection,
          runtimeMode: launchOrchestratorConfig.runtimeMode,
          interactionMode: launchOrchestratorConfig.interactionMode,
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId,
            text: formatOrchestratorInitialPrompt({
              teamId,
              title: input.title,
              goal: input.goal,
              tasks: normalizedTasks,
            }),
            attachments: [],
          },
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.tapError(() =>
            sql`UPDATE teams SET orchestrator_thread_id = ${null} WHERE team_id = ${teamId}`.pipe(
              Effect.ignore,
            ),
          ),
          Effect.mapError((cause) =>
            teamErr("dispatch_error", "Failed to launch orchestrator thread for team.", cause),
          ),
        );
    }

    yield* notifySubscribers;
    return yield* loadDetailInSql(teamId);
  });

  const addTask = Effect.fn("TeamService.addTask")(function* (
    teamId: TeamId,
    input: CreateTeamTaskInput,
  ) {
    const now = yield* isoNow;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const teamRow = yield* loadTeamRow(teamId);
          if (teamRow.status !== "active") {
            return yield* teamErr("state_error", `Team ${teamId} is ${teamRow.status}.`);
          }
          const existingRows = yield* sql<TeamTaskRow>`
            SELECT team_id, task_id, title, description, acceptance_criteria, status, depends_on_json,
                   assignee, claimed_by_thread_id, handoff_summary, handoff_artifacts_json,
                   acceptance_verdict_json, revision, created_at, updated_at, handoff_at, decided_at
            FROM team_tasks
            WHERE team_id = ${teamId}
          `;
          const existingIds = new Set(existingRows.map((row) => row.task_id));
          const id = input.id ?? nextGeneratedTaskId(existingIds);
          if (existingIds.has(id)) {
            return yield* teamErr("conflict", `Task ${id} already exists in team ${teamId}.`);
          }
          if (input.assignee !== undefined) {
            const members = yield* sql<{ readonly name: string }>`
              SELECT name FROM team_members WHERE team_id = ${teamId} AND name = ${input.assignee} AND status != 'removed'
            `;
            if (members.length === 0) {
              return yield* teamErr(
                "invalid_request",
                `Assignee "${input.assignee}" is not an active member of team ${teamId}.`,
              );
            }
          }
          const existingTasks = decodeTeamTasks(existingRows);
          const dependsOn = [...new Set(input.dependsOn ?? [])];
          const graphError = validateTaskGraph([
            ...existingTasks.map((task) => ({ id: task.id, dependsOn: task.dependsOn })),
            { id, dependsOn },
          ]);
          if (graphError !== null) {
            return yield* teamErr("invalid_request", graphError);
          }
          yield* sql`
            INSERT INTO team_tasks (
              team_id, task_id, title, description, acceptance_criteria, status, depends_on_json,
              assignee, claimed_by_thread_id, handoff_summary, handoff_artifacts_json,
              acceptance_verdict_json, revision, created_at, updated_at, handoff_at, decided_at
            ) VALUES (
              ${teamId},
              ${id},
              ${input.title},
              ${input.description ?? ""},
              ${input.acceptanceCriteria ?? null},
              ${"pending"},
              ${encodeTaskIdArray(dependsOn)},
              ${input.assignee ?? null},
              ${null},
              ${null},
              ${"[]"},
              ${null},
              ${1},
              ${now},
              ${now},
              ${null},
              ${null}
            )
          `;
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${teamId}`;
        }),
      )
      .pipe(catchPersistence("addTask"));
    yield* notifySubscribers;
    return yield* loadDetailInSql(teamId);
  });

  const addMember = Effect.fn("TeamService.addMember")(function* (
    teamId: TeamId,
    input: CreateTeamMemberInput,
  ) {
    const now = yield* isoNow;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const teamRow = yield* loadTeamRow(teamId);
          if (teamRow.status !== "active") {
            return yield* teamErr("state_error", `Team ${teamId} is ${teamRow.status}.`);
          }
          const existing = yield* sql<TeamMemberRow>`
            SELECT team_id, name, role, thread_id, model_selection_json, isolation, status, created_at, updated_at
            FROM team_members
            WHERE team_id = ${teamId} AND name = ${input.name}
          `;
          if (existing[0] !== undefined && existing[0].status !== "removed") {
            return yield* teamErr(
              "conflict",
              `Member "${input.name}" already exists in team ${teamId}.`,
            );
          }
          if (existing[0] === undefined) {
            yield* sql`
              INSERT INTO team_members (
                team_id, name, role, thread_id, model_selection_json, isolation, status, created_at, updated_at
              ) VALUES (
                ${teamId},
                ${input.name},
                ${input.role ?? "general"},
                ${input.threadId ?? null},
                ${input.modelSelection === undefined ? null : encodeModelSelection(input.modelSelection)},
                ${input.isolation ?? "shared"},
                ${input.threadId === undefined ? "idle" : "working"},
                ${now},
                ${now}
              )
            `;
          } else {
            yield* sql`
              UPDATE team_members
              SET role = ${input.role ?? existing[0].role},
                  thread_id = ${input.threadId ?? null},
                  model_selection_json = ${input.modelSelection === undefined ? null : encodeModelSelection(input.modelSelection)},
                  isolation = ${input.isolation ?? existing[0].isolation},
                  status = ${input.threadId === undefined ? "idle" : "working"},
                  updated_at = ${now}
              WHERE team_id = ${teamId} AND name = ${input.name}
            `;
          }
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${teamId}`;
        }),
      )
      .pipe(catchPersistence("addMember"));
    yield* notifySubscribers;
    return yield* loadDetailInSql(teamId);
  });

  const resolveLaunchConfig = Effect.fn("TeamService.resolveLaunchConfig")(function* (input: {
    readonly projectId: ProjectId;
    readonly orchestratorThreadId: ThreadId | null;
    readonly target?: SpawnMemberTargetInput | undefined;
    readonly isolation?: TeamMemberIsolation | undefined;
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly interactionMode?: ProviderInteractionMode | undefined;
  }) {
    const projectOption = yield* projects
      .getById(input.projectId)
      .pipe(
        Effect.mapError((cause) => teamErr("dispatch_error", "Failed to read project.", cause)),
      );
    if (Option.isNone(projectOption)) {
      return yield* teamErr("not_found", `Project ${input.projectId} was not found.`);
    }
    const project = projectOption.value;
    const currentSettings = yield* settings.getSettings.pipe(
      Effect.mapError((cause) => teamErr("dispatch_error", "Failed to read settings.", cause)),
    );
    const resolvedSettings = resolveProjectSettings(
      currentSettings,
      input.projectId,
      project,
    ).settings;
    const orchestratorShell =
      input.orchestratorThreadId === null
        ? null
        : yield* threads
            .getThreadShell(input.orchestratorThreadId)
            .pipe(Effect.orElseSucceed(() => null));

    let modelSelection: ModelSelection | undefined;
    if (input.target?.providerInstanceId !== undefined && input.target.model !== undefined) {
      modelSelection = {
        instanceId: input.target.providerInstanceId,
        model: input.target.model,
        ...(input.target.options === undefined ? {} : { options: input.target.options }),
      };
    } else if (orchestratorShell !== null) {
      modelSelection = {
        instanceId: input.target?.providerInstanceId ?? orchestratorShell.modelSelection.instanceId,
        model: input.target?.model ?? orchestratorShell.modelSelection.model,
        ...(input.target?.options !== undefined
          ? { options: input.target.options }
          : orchestratorShell.modelSelection.options !== undefined
            ? { options: orchestratorShell.modelSelection.options }
            : {}),
      };
    } else {
      const availableProviders = yield* providers.getProviders.pipe(
        Effect.mapError((cause) => teamErr("dispatch_error", "Failed to list providers.", cause)),
      );
      modelSelection =
        resolveNewThreadModelSelection({
          defaultSelection: resolvedSettings.defaultModelSelection,
          fallbackSelection: resolvedSettings.fallbackModelSelection,
          providers: availableProviders,
          settings: resolvedSettings,
          projectId: input.projectId,
          now: DateTime.toEpochMillis(yield* DateTime.now),
        }).selection ?? undefined;
      if (modelSelection !== undefined && input.target !== undefined) {
        modelSelection = {
          instanceId: input.target.providerInstanceId ?? modelSelection.instanceId,
          model: input.target.model ?? modelSelection.model,
          ...(input.target.options !== undefined
            ? { options: input.target.options }
            : modelSelection.options !== undefined
              ? { options: modelSelection.options }
              : {}),
        };
      }
    }
    if (modelSelection === undefined) {
      return yield* teamErr(
        "invalid_request",
        "No default model is configured for this project. Pass target.providerInstanceId and target.model.",
      );
    }

    const isolation = input.isolation ?? "shared";
    const workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy =
      isolation === "worktree"
        ? {
            type: "worktree",
            baseRef: orchestratorShell?.branch ?? "HEAD",
            startFromOrigin: false,
          }
        : orchestratorShell?.worktreePath !== null && orchestratorShell?.worktreePath !== undefined
          ? {
              type: "existing_worktree",
              worktreePath: orchestratorShell.worktreePath,
              ...(orchestratorShell.branch === null ? {} : { branch: orchestratorShell.branch }),
            }
          : { type: "root" };

    return {
      modelSelection,
      runtimeMode:
        input.runtimeMode ?? orchestratorShell?.runtimeMode ?? resolvedSettings.defaultRuntimeMode,
      interactionMode:
        input.interactionMode ?? orchestratorShell?.interactionMode ?? ("default" as const),
      isolation,
      workspaceStrategy,
    };
  });

  const resolveSpawnConfig = (
    team: TeamRun,
    input: SpawnMemberInput,
    existingMember?: TeamMember,
  ) =>
    resolveLaunchConfig({
      projectId: team.projectId,
      orchestratorThreadId: team.orchestratorThreadId,
      target:
        input.target ??
        (existingMember?.modelSelection == null
          ? undefined
          : {
              providerInstanceId: existingMember.modelSelection.instanceId,
              model: existingMember.modelSelection.model,
              ...(existingMember.modelSelection.options === undefined
                ? {}
                : { options: existingMember.modelSelection.options }),
            }),
      isolation: input.isolation ?? existingMember?.isolation,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
    });

  const spawnSingleMember = Effect.fn("TeamService.spawnSingleMember")(function* (
    input: SpawnMemberInput,
  ) {
    const detail = yield* loadDetailInSql(input.teamId);
    if (detail.team.status !== "active") {
      return yield* teamErr("state_error", `Team ${input.teamId} is ${detail.team.status}.`);
    }
    const existingMember = detail.members.find((member) => member.name === input.name);
    if (
      existingMember !== undefined &&
      existingMember.status !== "removed" &&
      existingMember.threadId !== null
    ) {
      return yield* teamErr(
        "conflict",
        `Member "${input.name}" already has thread ${existingMember.threadId}. Use dispatch_member to send work to it.`,
      );
    }
    let assignedTask: TeamTask | undefined;
    if (input.taskId !== undefined) {
      assignedTask = detail.tasks.find((task) => task.id === input.taskId);
      if (assignedTask === undefined) {
        return yield* teamErr(
          "not_found",
          `Task ${input.taskId} was not found in team ${input.teamId}.`,
        );
      }
      if (assignedTask.status !== "pending" && assignedTask.status !== "rejected") {
        return yield* teamErr(
          "conflict",
          `Task ${assignedTask.id} is ${assignedTask.status} and cannot be assigned to a new member.`,
        );
      }
      if (assignedTask.blockedBy.length > 0) {
        return yield* teamErr(
          "conflict",
          `Task ${assignedTask.id} is blocked by ${assignedTask.blockedBy.join(", ")}.`,
        );
      }
      if (assignedTask.assignee !== null && assignedTask.assignee !== input.name) {
        return yield* teamErr(
          "conflict",
          `Task ${assignedTask.id} is already assigned to "${assignedTask.assignee}".`,
        );
      }
    }

    const config = yield* resolveSpawnConfig(detail.team, input, existingMember);
    const role = input.role ?? existingMember?.role ?? "implementation";
    const threadId = ThreadId.make(`mcp:team:${yield* random.uuidV4()}`);
    const commandId = CommandId.make(`team:spawn:${yield* random.uuidV4()}`);
    const messageId = MessageId.make(`team:msg:${yield* random.uuidV4()}`);
    const promptText = formatWorkerInitialPrompt({
      team: detail.team,
      memberName: input.name,
      role,
      task: assignedTask,
      readyTasks: detail.tasks.filter(
        (task) => task.ready && (task.assignee === null || task.assignee === input.name),
      ),
      extraPrompt: input.prompt,
    });

    const launched = yield* launches
      .launch({
        commandId,
        threadId,
        projectId: detail.team.projectId,
        title: `${input.name} · ${detail.team.title}`,
        titleRenamed: true,
        modelSelection: config.modelSelection,
        runtimeMode: config.runtimeMode,
        interactionMode: config.interactionMode,
        workspaceStrategy: config.workspaceStrategy,
        teamWorker: true,
        initialMessage: {
          messageId,
          text: promptText,
          attachments: [],
          ...(detail.team.orchestratorThreadId === null
            ? {}
            : { senderThreadId: detail.team.orchestratorThreadId }),
        },
        createdBy: detail.team.orchestratorThreadId === null ? "system" : "agent",
        creationSource: "mcp",
      })
      .pipe(
        Effect.mapError((cause) =>
          teamErr("dispatch_error", `Failed to launch thread for member "${input.name}".`, cause),
        ),
      );

    const now = yield* isoNow;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (existingMember === undefined) {
            yield* sql`
              INSERT INTO team_members (
                team_id, name, role, thread_id, model_selection_json, isolation, status, created_at, updated_at
              ) VALUES (
                ${input.teamId},
                ${input.name},
                ${role},
                ${launched.threadId},
                ${encodeModelSelection(config.modelSelection)},
                ${config.isolation},
                ${"working"},
                ${now},
                ${now}
              )
            `;
          } else {
            yield* sql`
              UPDATE team_members
              SET role = ${role},
                  thread_id = ${launched.threadId},
                  model_selection_json = ${encodeModelSelection(config.modelSelection)},
                  isolation = ${config.isolation},
                  status = ${"working"},
                  updated_at = ${now}
              WHERE team_id = ${input.teamId} AND name = ${input.name}
            `;
          }
          if (assignedTask !== undefined) {
            yield* sql`
              UPDATE team_tasks
              SET status = ${"in_progress"},
                  assignee = ${input.name},
                  claimed_by_thread_id = ${launched.threadId},
                  revision = revision + 1,
                  updated_at = ${now}
              WHERE team_id = ${input.teamId} AND task_id = ${assignedTask.id}
            `;
          }
          yield* insertMessage({
            teamId: input.teamId,
            taskId: assignedTask?.id ?? null,
            sender: "orchestrator",
            recipient: input.name,
            kind: "assignment",
            body:
              assignedTask === undefined
                ? `Spawned ${input.name} (${role})`
                : `Spawned ${input.name} on ${assignedTask.id}: ${assignedTask.title}`,
            createdAt: now,
          });
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${input.teamId}`;
        }),
      )
      .pipe(Effect.mapError(mapPersistence("spawnMember")));

    yield* notifySubscribers;
    return yield* loadDetailInSql(input.teamId);
  });

  const promptOrchestrator = Effect.fn("TeamService.promptOrchestrator")(function* (
    input: PromptOrchestratorInput,
  ) {
    const detail = yield* loadDetailInSql(input.teamId);
    if (detail.team.status !== "active") {
      return yield* teamErr("state_error", `Team ${input.teamId} is ${detail.team.status}.`);
    }
    const now = yield* isoNow;
    const commandId = CommandId.make(`team:orch-prompt:${yield* random.uuidV4()}`);
    const messageId = MessageId.make(`team:orch-msg:${yield* random.uuidV4()}`);
    if (detail.team.orchestratorThreadId !== null) {
      yield* threads
        .sendToThread({
          projectId: detail.team.projectId,
          commandId,
          threadId: detail.team.orchestratorThreadId,
          messageId,
          text: input.prompt,
          attachments: [],
          mode: "auto",
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError((cause) =>
            teamErr("dispatch_error", "Failed to send prompt to orchestrator thread.", cause),
          ),
        );
    } else {
      const config = yield* resolveLaunchConfig({
        projectId: detail.team.projectId,
        orchestratorThreadId: null,
        target: input.target,
        isolation: "shared",
      });
      const threadId = ThreadId.make(`mcp:team:orch:${yield* random.uuidV4()}`);
      yield* sql`
        UPDATE teams SET orchestrator_thread_id = ${threadId}, updated_at = ${now}
        WHERE team_id = ${input.teamId}
      `.pipe(Effect.mapError(mapPersistence("promptOrchestratorBind")));
      yield* launches
        .launch({
          commandId,
          threadId,
          projectId: detail.team.projectId,
          title: detail.team.title,
          titleRenamed: true,
          modelSelection: config.modelSelection,
          runtimeMode: config.runtimeMode,
          interactionMode: config.interactionMode,
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId,
            text: formatOrchestratorInitialPrompt({
              teamId: detail.team.id,
              title: detail.team.title,
              goal: detail.team.goal,
              tasks: detail.tasks,
              extraPrompt: input.prompt,
            }),
            attachments: [],
          },
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.tapError(() =>
            sql`UPDATE teams SET orchestrator_thread_id = ${null} WHERE team_id = ${input.teamId}`.pipe(
              Effect.ignore,
            ),
          ),
          Effect.mapError((cause) =>
            teamErr("dispatch_error", "Failed to launch orchestrator thread for team.", cause),
          ),
        );
    }
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* insertMessage({
            teamId: input.teamId,
            taskId: null,
            sender: "user",
            recipient: "orchestrator",
            kind: "note",
            body: input.prompt,
            createdAt: now,
          });
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${input.teamId}`;
        }),
      )
      .pipe(Effect.mapError(mapPersistence("promptOrchestrator")));
    yield* notifySubscribers;
    return yield* loadDetailInSql(input.teamId);
  });

  const stopMember = Effect.fn("TeamService.stopMember")(function* (input: StopMemberInput) {
    const detail = yield* loadDetailInSql(input.teamId);
    const member = detail.members.find(
      (candidate) => candidate.name === input.member && candidate.status !== "removed",
    );
    if (member === undefined) {
      return yield* teamErr(
        "not_found",
        `Member "${input.member}" was not found in team ${input.teamId}.`,
      );
    }
    const now = yield* isoNow;
    if (member.threadId !== null && member.status !== "stopped") {
      yield* threads
        .dispatch({
          type: "thread.stop",
          commandId: CommandId.make(`team:stop-member:${yield* random.uuidV4()}`),
          threadId: member.threadId,
          stopDelegatedTasks: true,
          reason: input.reason ?? "Stopped from team dashboard",
        })
        .pipe(Effect.ignore);
    }
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE team_members
            SET status = ${"stopped"}, updated_at = ${now}
            WHERE team_id = ${input.teamId} AND name = ${input.member}
          `;
          if (input.reason !== undefined && input.reason.trim().length > 0) {
            yield* insertMessage({
              teamId: input.teamId,
              taskId: null,
              sender: "user",
              recipient: input.member,
              kind: "note",
              body: `Stopped ${input.member}: ${input.reason}`,
              createdAt: now,
            });
          }
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${input.teamId}`;
        }),
      )
      .pipe(Effect.mapError(mapPersistence("stopMember")));
    yield* notifySubscribers;
    return yield* loadDetailInSql(input.teamId);
  });

  const updateMember = Effect.fn("TeamService.updateMember")(function* (input: UpdateMemberInput) {
    const detail = yield* loadDetailInSql(input.teamId);
    if (detail.team.status !== "active") {
      return yield* teamErr("state_error", `Team ${input.teamId} is ${detail.team.status}.`);
    }
    const existingMember = detail.members.find(
      (candidate) => candidate.name === input.member && candidate.status !== "removed",
    );
    if (existingMember === undefined) {
      return yield* teamErr(
        "not_found",
        `Member "${input.member}" was not found in team ${input.teamId}.`,
      );
    }
    let nextModelSelection = existingMember.modelSelection;
    if (input.target !== undefined) {
      if (input.target.providerInstanceId !== undefined && input.target.model !== undefined) {
        nextModelSelection = {
          instanceId: input.target.providerInstanceId,
          model: input.target.model,
          ...(input.target.options === undefined ? {} : { options: input.target.options }),
        };
      } else {
        const resolved = yield* resolveLaunchConfig({
          projectId: detail.team.projectId,
          orchestratorThreadId: detail.team.orchestratorThreadId,
          target: input.target,
          isolation: input.isolation ?? existingMember.isolation,
        });
        nextModelSelection = resolved.modelSelection;
      }
    }
    const nextRole = input.role ?? existingMember.role;
    const nextIsolation = input.isolation ?? existingMember.isolation;
    const now = yield* isoNow;
    const providerChanged =
      nextModelSelection !== null &&
      existingMember.modelSelection !== null &&
      existingMember.modelSelection.instanceId !== nextModelSelection.instanceId;
    const wasWorking = existingMember.status === "working";

    if (
      existingMember.threadId !== null &&
      nextModelSelection !== null &&
      input.target !== undefined
    ) {
      if (wasWorking) {
        yield* threads
          .dispatch({
            type: "thread.stop",
            commandId: CommandId.make(`team:switch-stop:${yield* random.uuidV4()}`),
            threadId: existingMember.threadId,
            stopDelegatedTasks: false,
            reason: `Switching coworker provider to ${nextModelSelection.instanceId}`,
          })
          .pipe(Effect.ignore);
      }
      yield* threads
        .dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`team:model:${yield* random.uuidV4()}`),
          threadId: existingMember.threadId,
          modelSelection: nextModelSelection,
        })
        .pipe(
          Effect.mapError((cause) =>
            teamErr(
              "dispatch_error",
              `Failed to switch provider/model for coworker "${input.member}".`,
              cause,
            ),
          ),
        );
    }

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE team_members
            SET role = ${nextRole},
                isolation = ${nextIsolation},
                model_selection_json = ${nextModelSelection === null ? null : encodeModelSelection(nextModelSelection)},
                updated_at = ${now}
            WHERE team_id = ${input.teamId} AND name = ${input.member}
          `;
          if (providerChanged && nextModelSelection !== null) {
            yield* insertMessage({
              teamId: input.teamId,
              taskId: null,
              sender: "system",
              recipient: input.member,
              kind: "note",
              body: `Switched @${input.member} to ${nextModelSelection.instanceId} (${nextModelSelection.model}) with context handover.`,
              createdAt: now,
            });
          }
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${input.teamId}`;
        }),
      )
      .pipe(Effect.mapError(mapPersistence("updateMember")));

    if (
      existingMember.threadId !== null &&
      nextModelSelection !== null &&
      input.target !== undefined &&
      providerChanged &&
      wasWorking
    ) {
      const activeTask = detail.tasks.find(
        (task) => task.assignee === input.member && task.status === "in_progress",
      );
      yield* threads
        .sendToThread({
          projectId: detail.team.projectId,
          commandId: CommandId.make(`team:switch-continue:${yield* random.uuidV4()}`),
          messageId: MessageId.make(`team:switch-msg:${yield* random.uuidV4()}`),
          threadId: existingMember.threadId,
          text:
            activeTask === undefined
              ? `Your provider was switched to ${nextModelSelection.instanceId} (${nextModelSelection.model}) with full context handover. Continue where you left off.`
              : `Your provider was switched to ${nextModelSelection.instanceId} (${nextModelSelection.model}) with full context handover. Continue working on task ${activeTask.id} (${activeTask.title}).`,
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "mcp",
        })
        .pipe(Effect.ignore);
    }

    yield* notifySubscribers;
    return yield* loadDetailInSql(input.teamId);
  });

  const dispatchMember = Effect.fn("TeamService.dispatchMember")(function* (
    input: DispatchMemberInput,
  ) {
    const detail = yield* loadDetailInSql(input.teamId);
    if (detail.team.status !== "active") {
      return yield* teamErr("state_error", `Team ${input.teamId} is ${detail.team.status}.`);
    }
    const member = detail.members.find(
      (candidate) => candidate.name === input.name && candidate.status !== "removed",
    );
    if (member === undefined || member.threadId === null) {
      return yield* teamErr(
        "not_found",
        `Member "${input.name}" does not have an active thread. Use spawn_member first.`,
      );
    }
    const commandId = CommandId.make(`team:dispatch:${yield* random.uuidV4()}`);
    const messageId = MessageId.make(`team:msg:${yield* random.uuidV4()}`);
    yield* threads
      .sendToThread({
        projectId: detail.team.projectId,
        commandId,
        threadId: member.threadId,
        messageId,
        text: input.prompt,
        attachments: [],
        mode: "auto",
        createdBy: detail.team.orchestratorThreadId === null ? "system" : "agent",
        creationSource: "mcp",
        ...(detail.team.orchestratorThreadId === null
          ? {}
          : { senderThreadId: detail.team.orchestratorThreadId }),
      })
      .pipe(
        Effect.mapError((cause) =>
          teamErr("dispatch_error", `Failed to send turn to member "${input.name}".`, cause),
        ),
      );
    const now = yield* isoNow;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE team_members
            SET status = ${"working"}, updated_at = ${now}
            WHERE team_id = ${input.teamId} AND name = ${input.name}
          `;
          yield* insertMessage({
            teamId: input.teamId,
            taskId: input.taskId ?? null,
            sender: "orchestrator",
            recipient: input.name,
            kind: "assignment",
            body: input.prompt,
            createdAt: now,
          });
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${input.teamId}`;
        }),
      )
      .pipe(Effect.mapError(mapPersistence("dispatchMember")));
    yield* notifySubscribers;
    return yield* loadDetailInSql(input.teamId);
  });

  const claimTask = Effect.fn("TeamService.claimTask")(function* (input: ClaimTaskInput) {
    const now = yield* isoNow;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const teamRow = yield* loadTeamRow(input.teamId);
          if (teamRow.status !== "active") {
            return yield* teamErr("state_error", `Team ${input.teamId} is ${teamRow.status}.`);
          }
          const taskRows = yield* sql<TeamTaskRow>`
            SELECT team_id, task_id, title, description, acceptance_criteria, status, depends_on_json,
                   assignee, claimed_by_thread_id, handoff_summary, handoff_artifacts_json,
                   acceptance_verdict_json, revision, created_at, updated_at, handoff_at, decided_at
            FROM team_tasks
            WHERE team_id = ${input.teamId}
          `;
          const tasks = decodeTeamTasks(taskRows);
          const task = tasks.find((candidate) => candidate.id === input.taskId);
          if (task === undefined) {
            return yield* teamErr(
              "not_found",
              `Task ${input.taskId} was not found in team ${input.teamId}.`,
            );
          }
          if (task.status === "in_progress" && task.assignee === input.member) {
            return;
          }
          if (task.status !== "pending" && task.status !== "rejected") {
            return yield* teamErr(
              "conflict",
              `Task ${input.taskId} is ${task.status} and cannot be claimed.`,
            );
          }
          if (task.blockedBy.length > 0) {
            return yield* teamErr(
              "conflict",
              `Task ${input.taskId} is blocked by ${task.blockedBy.join(", ")}.`,
            );
          }
          if (task.assignee !== null && task.assignee !== input.member && input.reassign !== true) {
            return yield* teamErr(
              "conflict",
              `Task ${input.taskId} is already assigned to "${task.assignee}".`,
            );
          }
          const isOrchestratorActor =
            input.member === "orchestrator" ||
            (input.threadId !== undefined &&
              teamRow.orchestrator_thread_id !== null &&
              input.threadId === teamRow.orchestrator_thread_id);
          const memberRows = isOrchestratorActor
            ? []
            : yield* sql<TeamMemberRow>`
                SELECT team_id, name, role, thread_id, model_selection_json, isolation, status, created_at, updated_at
                FROM team_members
                WHERE team_id = ${input.teamId} AND name = ${input.member}
              `;
          const existingMember = memberRows[0];
          const claimedThreadId =
            input.threadId ??
            (existingMember?.thread_id === null ? null : (existingMember?.thread_id ?? null));
          if (!isOrchestratorActor) {
            if (existingMember === undefined) {
              yield* sql`
                INSERT INTO team_members (
                  team_id, name, role, thread_id, model_selection_json, isolation, status, created_at, updated_at
                ) VALUES (
                  ${input.teamId},
                  ${input.member},
                  ${"general"},
                  ${claimedThreadId},
                  ${null},
                  ${"shared"},
                  ${"working"},
                  ${now},
                  ${now}
                )
              `;
            } else {
              yield* sql`
                UPDATE team_members
                SET status = ${"working"},
                    thread_id = ${existingMember.thread_id ?? claimedThreadId},
                    updated_at = ${now}
                WHERE team_id = ${input.teamId} AND name = ${input.member}
              `;
            }
          }
          yield* sql`
            UPDATE team_tasks
            SET status = ${"in_progress"},
                assignee = ${input.member},
                claimed_by_thread_id = ${claimedThreadId},
                revision = ${task.revision + 1},
                updated_at = ${now}
            WHERE team_id = ${input.teamId} AND task_id = ${input.taskId} AND revision = ${task.revision}
          `;
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${input.teamId}`;
        }),
      )
      .pipe(catchPersistence("claimTask"));
    yield* notifySubscribers;
    return yield* loadDetailInSql(input.teamId);
  });

  const wakeThreadIfIdle = Effect.fn("TeamService.wakeThreadIfIdle")(function* (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly text: string;
  }) {
    const projection = yield* threads
      .getThreadRecords(input.threadId, ["runs"])
      .pipe(Effect.orElseSucceed(() => null));
    if (projection === null) return;
    const activeOrQueued = projection.runs.some(
      (run) =>
        run.status === "queued" ||
        run.status === "starting" ||
        run.status === "running" ||
        run.status === "waiting",
    );
    // Avoid interrupting or piling up queued wakes when the target thread is already active.
    if (activeOrQueued) return;
    yield* threads
      .sendToThread({
        projectId: input.projectId,
        commandId: CommandId.make(`team:wake:${yield* random.uuidV4()}`),
        threadId: input.threadId,
        messageId: MessageId.make(`team:wake-msg:${yield* random.uuidV4()}`),
        text: input.text,
        attachments: [],
        mode: "auto",
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.ignore);
  });

  const wakeOrchestratorOnHandoff = Effect.fn("TeamService.wakeOrchestratorOnHandoff")(function* (
    team: TeamRun,
    taskId: TeamTaskId,
    taskTitle: string,
    member: string,
    callerThreadId: ThreadId | undefined,
  ) {
    if (team.orchestratorThreadId === null) return;
    if (callerThreadId !== undefined && callerThreadId === team.orchestratorThreadId) return;
    yield* wakeThreadIfIdle({
      projectId: team.projectId,
      threadId: team.orchestratorThreadId,
      text: `Team "${team.title}" (${team.id}): member "${member}" handed off ${taskId} (${taskTitle}). Review with \`lde_team\` ({ action: "read", teamId: "${team.id}" }) and accept or reject.`,
    });
  });

  const wakeWorkerOnRejection = Effect.fn("TeamService.wakeWorkerOnRejection")(function* (input: {
    readonly team: TeamRun;
    readonly task: TeamTask;
    readonly verdict: TeamAcceptanceVerdict;
    readonly workerThreadId: ThreadId | null;
  }) {
    if (input.workerThreadId === null) return;
    if (
      input.team.orchestratorThreadId !== null &&
      input.workerThreadId === input.team.orchestratorThreadId
    ) {
      return;
    }
    const criteria =
      input.task.acceptanceCriteria === null
        ? ""
        : `\nAcceptance criteria: ${input.task.acceptanceCriteria}`;
    yield* wakeThreadIfIdle({
      projectId: input.team.projectId,
      threadId: input.workerThreadId,
      text: `Task ${input.task.id} (${input.task.title}) in team "${input.team.title}" (${input.team.id}) was rejected by ${input.verdict.decidedBy}: ${input.verdict.reason}${criteria}\nPlease address the feedback and call \`lde_team\` ({ action: "handoff", teamId: "${input.team.id}", taskId: "${input.task.id}", summary: "...", artifacts: [...] }) when ready.`,
    });
  });

  const wakeOrchestratorOnUserAccept = Effect.fn("TeamService.wakeOrchestratorOnUserAccept")(
    function* (input: {
      readonly team: TeamRun;
      readonly taskId: TeamTaskId;
      readonly newlyReadyTaskIds: ReadonlyArray<TeamTaskId>;
      readonly allTasksAccepted: boolean;
    }) {
      if (input.team.orchestratorThreadId === null) return;
      if (!input.allTasksAccepted && input.newlyReadyTaskIds.length === 0) return;
      const summary = input.allTasksAccepted
        ? `User accepted ${input.taskId}; all team tasks are now accepted. Wrap up and call \`lde_team\` ({ action: "complete", teamId: "${input.team.id}" }).`
        : `User accepted ${input.taskId}; newly ready tasks unlocked: ${input.newlyReadyTaskIds.join(", ")}. Continue orchestrating via \`lde_team\`.`;
      yield* wakeThreadIfIdle({
        projectId: input.team.projectId,
        threadId: input.team.orchestratorThreadId,
        text: `Team "${input.team.title}" (${input.team.id}): ${summary}`,
      });
    },
  );

  const handoffTask = Effect.fn("TeamService.handoffTask")(function* (input: HandoffTaskInput) {
    const now = yield* isoNow;
    const artifacts = input.artifacts ?? [];
    const context = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const teamRow = yield* loadTeamRow(input.teamId);
          if (teamRow.status !== "active") {
            return yield* teamErr("state_error", `Team ${input.teamId} is ${teamRow.status}.`);
          }
          const taskRows = yield* sql<TeamTaskRow>`
            SELECT team_id, task_id, title, description, acceptance_criteria, status, depends_on_json,
                   assignee, claimed_by_thread_id, handoff_summary, handoff_artifacts_json,
                   acceptance_verdict_json, revision, created_at, updated_at, handoff_at, decided_at
            FROM team_tasks
            WHERE team_id = ${input.teamId}
          `;
          const decodedTasks = decodeTeamTasks(taskRows);
          const decoded = decodedTasks.find((task) => task.id === input.taskId);
          const row = taskRows.find((candidate) => candidate.task_id === input.taskId);
          if (row === undefined || decoded === undefined) {
            return yield* teamErr(
              "not_found",
              `Task ${input.taskId} was not found in team ${input.teamId}.`,
            );
          }
          if (
            row.status !== "in_progress" &&
            row.status !== "rejected" &&
            row.status !== "pending"
          ) {
            return yield* teamErr(
              "conflict",
              `Task ${input.taskId} is ${row.status}; only pending, in_progress, or rejected tasks can be handed off.`,
            );
          }
          if (row.status === "pending" && decoded.blockedBy.length > 0) {
            return yield* teamErr(
              "conflict",
              `Task ${input.taskId} is blocked by ${decoded.blockedBy.join(", ")}.`,
            );
          }
          if (
            row.assignee !== null &&
            row.assignee !== input.member &&
            input.callerThreadId !== teamRow.orchestrator_thread_id
          ) {
            return yield* teamErr(
              "conflict",
              `Task ${input.taskId} is owned by "${row.assignee}", not "${input.member}".`,
            );
          }
          const nextRevision = Number(row.revision) + 1;
          yield* sql`
            UPDATE team_tasks
            SET status = ${"handoff"},
                assignee = ${input.member},
                handoff_summary = ${input.summary},
                handoff_artifacts_json = ${encodeStringArray(artifacts)},
                handoff_at = ${now},
                revision = ${nextRevision},
                updated_at = ${now}
            WHERE team_id = ${input.teamId} AND task_id = ${input.taskId} AND revision = ${Number(row.revision)}
          `;
          yield* sql`
            UPDATE team_members
            SET status = ${"idle"}, updated_at = ${now}
            WHERE team_id = ${input.teamId} AND name = ${input.member}
          `;
          yield* insertMessage({
            teamId: input.teamId,
            taskId: input.taskId,
            sender: input.member,
            recipient: "orchestrator",
            kind: "handoff",
            body: input.summary,
            createdAt: now,
          });
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${input.teamId}`;
          return { team: decodeTeamRun(teamRow), title: row.title };
        }),
      )
      .pipe(catchPersistence("handoffTask"));
    yield* notifySubscribers;
    yield* wakeOrchestratorOnHandoff(
      context.team,
      input.taskId,
      context.title,
      input.member,
      input.callerThreadId,
    );
    return yield* loadDetailInSql(input.teamId);
  });

  const reviewTask = Effect.fn("TeamService.reviewTask")(function* (input: ReviewTaskInput) {
    const initialDetail = yield* loadDetailInSql(input.teamId);
    if (initialDetail.team.status !== "active") {
      return yield* teamErr("state_error", `Team ${input.teamId} is ${initialDetail.team.status}.`);
    }
    const targetTask = initialDetail.tasks.find((task) => task.id === input.taskId);
    if (targetTask === undefined) {
      return yield* teamErr(
        "not_found",
        `Task ${input.taskId} was not found in team ${input.teamId}.`,
      );
    }
    if (targetTask.status !== "handoff" && targetTask.status !== "in_progress") {
      return yield* teamErr(
        "conflict",
        `Task ${input.taskId} is ${targetTask.status}; only handoff or in_progress tasks can be reviewed.`,
      );
    }
    const judged = yield* judge
      .evaluate({
        team: initialDetail.team,
        task: targetTask,
        requestedDecision: input.decision,
        reason: input.reason,
        decidedBy: input.decidedBy,
      })
      .pipe(
        Effect.mapError((cause) =>
          teamErr("state_error", `Acceptance judge failed for task ${input.taskId}.`, cause),
        ),
      );
    const now = yield* isoNow;
    const verdict: TeamAcceptanceVerdict = {
      decision: judged.decision,
      reason: judged.reason,
      judge: judged.judge,
      decidedBy: input.decidedBy,
      decidedAt: now,
    };

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<TeamTaskRow>`
            SELECT team_id, task_id, title, description, acceptance_criteria, status, depends_on_json,
                   assignee, claimed_by_thread_id, handoff_summary, handoff_artifacts_json,
                   acceptance_verdict_json, revision, created_at, updated_at, handoff_at, decided_at
            FROM team_tasks
            WHERE team_id = ${input.teamId} AND task_id = ${input.taskId}
          `;
          const latest = rows[0];
          if (latest === undefined || Number(latest.revision) !== targetTask.revision) {
            return yield* teamErr(
              "conflict",
              `Task ${input.taskId} changed while being reviewed. Read the team and try again.`,
            );
          }
          yield* sql`
            UPDATE team_tasks
            SET status = ${verdict.decision},
                acceptance_verdict_json = ${encodeAcceptanceVerdict(verdict)},
                decided_at = ${now},
                revision = ${targetTask.revision + 1},
                updated_at = ${now}
            WHERE team_id = ${input.teamId} AND task_id = ${input.taskId} AND revision = ${targetTask.revision}
          `;
          yield* insertMessage({
            teamId: input.teamId,
            taskId: input.taskId,
            sender: input.decidedBy,
            recipient: targetTask.assignee,
            kind: "decision",
            body: `${verdict.decision}: ${verdict.reason}`,
            createdAt: now,
          });
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${input.teamId}`;
        }),
      )
      .pipe(catchPersistence("reviewTask"));

    yield* notifySubscribers;
    const detail = yield* loadDetailInSql(input.teamId);
    const previouslyReady = new Set(
      initialDetail.tasks.filter((task) => task.ready).map((task) => task.id),
    );
    const newlyReadyTaskIds = detail.tasks
      .filter((task) => task.ready && !previouslyReady.has(task.id))
      .map((task) => task.id);
    const activeTasks = detail.tasks.filter((task) => task.status !== "cancelled");
    const allTasksAccepted =
      activeTasks.length > 0 && activeTasks.every((task) => task.status === "accepted");

    if (verdict.decision === "rejected") {
      const assignedMember =
        targetTask.assignee === null
          ? undefined
          : detail.members.find((member) => member.name === targetTask.assignee);
      const workerThreadId = targetTask.claimedByThreadId ?? assignedMember?.threadId ?? null;
      yield* wakeWorkerOnRejection({
        team: detail.team,
        task: targetTask,
        verdict,
        workerThreadId,
      });
    } else if (input.decidedBy === "user") {
      yield* wakeOrchestratorOnUserAccept({
        team: detail.team,
        taskId: input.taskId,
        newlyReadyTaskIds,
        allTasksAccepted,
      });
    }

    return {
      detail,
      verdict,
      newlyReadyTaskIds,
      allTasksAccepted,
    } satisfies ReviewTaskResult;
  });

  const cancelTask = Effect.fn("TeamService.cancelTask")(function* (input: {
    readonly teamId: TeamId;
    readonly taskId: TeamTaskId;
    readonly reason?: string | undefined;
    readonly actor?: string | undefined;
  }) {
    const now = yield* isoNow;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const teamRow = yield* loadTeamRow(input.teamId);
          if (teamRow.status !== "active") {
            return yield* teamErr("state_error", `Team ${input.teamId} is ${teamRow.status}.`);
          }
          const rows = yield* sql<TeamTaskRow>`
            SELECT team_id, task_id, title, description, acceptance_criteria, status, depends_on_json,
                   assignee, claimed_by_thread_id, handoff_summary, handoff_artifacts_json,
                   acceptance_verdict_json, revision, created_at, updated_at, handoff_at, decided_at
            FROM team_tasks
            WHERE team_id = ${input.teamId} AND task_id = ${input.taskId}
          `;
          const row = rows[0];
          if (row === undefined) {
            return yield* teamErr(
              "not_found",
              `Task ${input.taskId} was not found in team ${input.teamId}.`,
            );
          }
          if (row.status === "accepted") {
            return yield* teamErr(
              "conflict",
              `Task ${input.taskId} is already accepted and cannot be cancelled.`,
            );
          }
          yield* sql`
            UPDATE team_tasks
            SET status = ${"cancelled"},
                revision = ${Number(row.revision) + 1},
                updated_at = ${now}
            WHERE team_id = ${input.teamId} AND task_id = ${input.taskId}
          `;
          if (input.reason !== undefined && input.reason.trim().length > 0) {
            yield* insertMessage({
              teamId: input.teamId,
              taskId: input.taskId,
              sender: input.actor ?? "orchestrator",
              recipient: row.assignee,
              kind: "note",
              body: `Cancelled ${input.taskId}: ${input.reason}`,
              createdAt: now,
            });
          }
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${input.teamId}`;
        }),
      )
      .pipe(catchPersistence("cancelTask"));
    yield* notifySubscribers;
    return yield* loadDetailInSql(input.teamId);
  });

  const postNote = Effect.fn("TeamService.postNote")(function* (input: PostMessageInput) {
    const now = yield* isoNow;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* loadTeamRow(input.teamId);
          yield* insertMessage({
            teamId: input.teamId,
            taskId: input.taskId ?? null,
            sender: input.from,
            recipient: input.to ?? null,
            kind: input.kind ?? "note",
            body: input.body,
            createdAt: now,
          });
          yield* sql`UPDATE teams SET updated_at = ${now} WHERE team_id = ${input.teamId}`;
        }),
      )
      .pipe(catchPersistence("postNote"));
    yield* notifySubscribers;
    return yield* loadDetailInSql(input.teamId);
  });

  const archiveWorkerThreads = Effect.fn("TeamService.archiveWorkerThreads")(function* (
    members: ReadonlyArray<TeamMember>,
    orchestratorThreadId: ThreadId | null,
  ) {
    for (const member of members) {
      if (member.threadId === null) continue;
      // Never archive the orchestrator thread (often the user's own active chat thread).
      if (orchestratorThreadId !== null && member.threadId === orchestratorThreadId) continue;
      yield* threads
        .dispatch({
          type: "thread.archive",
          commandId: CommandId.make(`team:archive:${yield* random.uuidV4()}`),
          threadId: member.threadId,
        })
        .pipe(Effect.ignore);
    }
  });

  const completeTeam = Effect.fn("TeamService.completeTeam")(function* (teamId: TeamId) {
    const now = yield* isoNow;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const teamRow = yield* loadTeamRow(teamId);
          if (teamRow.status === "cancelled") {
            return yield* teamErr("state_error", `Team ${teamId} is already cancelled.`);
          }
          if (teamRow.status === "completed") return;
          const taskRows = yield* sql<TeamTaskRow>`
            SELECT team_id, task_id, title, description, acceptance_criteria, status, depends_on_json,
                   assignee, claimed_by_thread_id, handoff_summary, handoff_artifacts_json,
                   acceptance_verdict_json, revision, created_at, updated_at, handoff_at, decided_at
            FROM team_tasks
            WHERE team_id = ${teamId}
          `;
          const unresolved = taskRows.filter(
            (row) => row.status !== "accepted" && row.status !== "cancelled",
          );
          if (unresolved.length > 0) {
            return yield* teamErr(
              "conflict",
              `Cannot complete team ${teamId} while tasks remain unresolved: ${unresolved.map((row) => `${row.task_id}(${row.status})`).join(", ")}.`,
            );
          }
          yield* sql`
            UPDATE teams
            SET status = ${"completed"}, updated_at = ${now}, ended_at = ${now}
            WHERE team_id = ${teamId}
          `;
        }),
      )
      .pipe(catchPersistence("completeTeam"));
    const detail = yield* loadDetailInSql(teamId);
    yield* archiveWorkerThreads(detail.members, detail.team.orchestratorThreadId);
    yield* notifySubscribers;
    return detail;
  });

  const cancelTeam = Effect.fn("TeamService.cancelTeam")(function* (input: {
    readonly teamId: TeamId;
    readonly reason?: string | undefined;
  }) {
    const detail = yield* loadDetailInSql(input.teamId);
    const now = yield* isoNow;
    for (const member of detail.members) {
      if (member.threadId === null || member.status === "removed" || member.status === "stopped") {
        continue;
      }
      if (
        detail.team.orchestratorThreadId !== null &&
        member.threadId === detail.team.orchestratorThreadId
      ) {
        continue;
      }
      yield* threads
        .dispatch({
          type: "thread.stop",
          commandId: CommandId.make(`team:stop:${yield* random.uuidV4()}`),
          threadId: member.threadId,
          stopDelegatedTasks: true,
          reason: input.reason ?? "Team cancelled",
        })
        .pipe(Effect.ignore);
    }
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE teams
            SET status = ${"cancelled"}, updated_at = ${now}, ended_at = ${now}
            WHERE team_id = ${input.teamId}
          `;
          yield* sql`
            UPDATE team_members
            SET status = ${"stopped"}, updated_at = ${now}
            WHERE team_id = ${input.teamId} AND status != 'removed'
          `;
          yield* sql`
            UPDATE team_tasks
            SET status = ${"cancelled"}, revision = revision + 1, updated_at = ${now}
            WHERE team_id = ${input.teamId} AND status IN ('pending', 'in_progress', 'handoff', 'rejected')
          `;
          if (input.reason !== undefined && input.reason.trim().length > 0) {
            yield* insertMessage({
              teamId: input.teamId,
              taskId: null,
              sender: "orchestrator",
              recipient: null,
              kind: "note",
              body: `Team cancelled: ${input.reason}`,
              createdAt: now,
            });
          }
        }),
      )
      .pipe(Effect.mapError(mapPersistence("cancelTeam")));
    yield* archiveWorkerThreads(detail.members, detail.team.orchestratorThreadId);
    yield* notifySubscribers;
    return yield* loadDetailInSql(input.teamId);
  });

  const deleteTeam = Effect.fn("TeamService.deleteTeam")(function* (teamId: TeamId) {
    const detail = yield* loadDetailInSql(teamId);
    if (detail.team.status === "active") {
      return yield* teamErr(
        "state_error",
        `Cannot delete active team ${teamId}. Complete or cancel it first.`,
      );
    }
    yield* archiveWorkerThreads(detail.members, detail.team.orchestratorThreadId);
    for (const [requestId, entry] of pendingSetupRequests.entries()) {
      if (entry.request.teamId !== teamId) continue;
      pendingSetupRequests.delete(requestId);
      yield* Deferred.succeed(entry.deferred, {
        approved: false,
        reason: "Team deleted.",
      }).pipe(Effect.ignore);
    }
    yield* notifySetupSubscribers;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM team_messages WHERE team_id = ${teamId}`;
          yield* sql`DELETE FROM team_tasks WHERE team_id = ${teamId}`;
          yield* sql`DELETE FROM team_members WHERE team_id = ${teamId}`;
          yield* sql`DELETE FROM teams WHERE team_id = ${teamId}`;
        }),
      )
      .pipe(Effect.mapError(mapPersistence("deleteTeam")));
    yield* notifySubscribers;
    return { teamId, deleted: true };
  });

  const spawnApprovedMembers = Effect.fn("TeamService.spawnApprovedMembers")(function* (
    teamId: TeamId,
    members: ReadonlyArray<TeamSetupMemberDecision>,
  ) {
    for (const member of members) {
      yield* spawnSingleMember({
        teamId,
        name: member.name,
        role: member.role,
        ...(member.taskId === undefined ? {} : { taskId: member.taskId }),
        ...(member.prompt === undefined ? {} : { prompt: member.prompt }),
        isolation: member.isolation,
        ...(member.runtimeMode === undefined ? {} : { runtimeMode: member.runtimeMode }),
        ...(member.target === undefined ? {} : { target: member.target }),
        interactive: false,
      });
    }
    return yield* loadDetailInSql(teamId);
  });

  const requestInteractiveSetup = Effect.fn("TeamService.requestInteractiveSetup")(function* (
    input: RequestInteractiveSetupInput,
  ) {
    const detail = yield* loadDetailInSql(input.teamId);
    if (detail.team.status !== "active") {
      return yield* teamErr("state_error", `Team ${input.teamId} is ${detail.team.status}.`);
    }
    if (input.members.length === 0) {
      return yield* teamErr("invalid_request", "At least one proposed coworker is required.");
    }
    const taskTitleById = new Map(detail.tasks.map((task) => [task.id, task.title]));
    const normalizedMembers: Array<TeamProposedMember> = input.members.map((member) => ({
      ...member,
      ...(member.taskTitle === undefined && member.taskId !== undefined
        ? { taskTitle: taskTitleById.get(member.taskId) }
        : {}),
    }));

    if (input.autoApproveWithoutUi === true && setupSubscriberCount === 0) {
      return yield* spawnApprovedMembers(
        input.teamId,
        normalizedMembers.map((member) => ({
          name: member.name,
          role: member.role,
          ...(member.taskId === undefined ? {} : { taskId: member.taskId }),
          ...(member.prompt === undefined ? {} : { prompt: member.prompt }),
          isolation: member.isolation,
          ...(member.target === undefined ? {} : { target: member.target }),
        })),
      );
    }

    const requestId = TeamSetupRequestId.make(`setup:${yield* random.uuidV4()}`);
    const request: TeamSetupRequest = {
      requestId,
      teamId: detail.team.id,
      projectId: detail.team.projectId,
      teamTitle: detail.team.title,
      parentThreadId: detail.team.orchestratorThreadId,
      members: normalizedMembers,
      createdAt: yield* isoNow,
    };
    const deferred = yield* Deferred.make<
      | { readonly approved: true; readonly members: ReadonlyArray<TeamSetupMemberDecision> }
      | { readonly approved: false; readonly reason?: string | undefined }
    >();
    pendingSetupRequests.set(requestId, { request, deferred });
    yield* notifySetupSubscribers;

    const decision = yield* Deferred.await(deferred).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          pendingSetupRequests.delete(requestId);
        }).pipe(Effect.andThen(notifySetupSubscribers)),
      ),
    );

    if (!decision.approved) {
      return yield* teamErr(
        "state_error",
        decision.reason && decision.reason.trim().length > 0
          ? `User cancelled coworker setup: ${decision.reason.trim()}`
          : "User cancelled coworker setup.",
      );
    }
    return yield* spawnApprovedMembers(input.teamId, decision.members);
  });

  const answerSetupRequest = Effect.fn("TeamService.answerSetupRequest")(function* (
    input: TeamAnswerSetupRequestInput,
  ) {
    const entry = pendingSetupRequests.get(input.requestId);
    if (entry === undefined) {
      return { accepted: false };
    }
    if (input.decision === "reject") {
      const completed = yield* Deferred.succeed(entry.deferred, {
        approved: false,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      });
      return { accepted: completed };
    }
    const members =
      input.members !== undefined && input.members.length > 0
        ? input.members
        : entry.request.members.map((member) => ({
            name: member.name,
            role: member.role,
            ...(member.taskId === undefined ? {} : { taskId: member.taskId }),
            ...(member.prompt === undefined ? {} : { prompt: member.prompt }),
            isolation: member.isolation,
            ...(member.target === undefined ? {} : { target: member.target }),
          }));
    const completed = yield* Deferred.succeed(entry.deferred, {
      approved: true,
      members,
    });
    return { accepted: completed };
  });

  const spawnMember = Effect.fn("TeamService.spawnMember")(function* (input: SpawnMemberInput) {
    if (input.interactive === true && setupSubscriberCount > 0) {
      const detail = yield* loadDetailInSql(input.teamId);
      if (detail.team.status !== "active") {
        return yield* teamErr("state_error", `Team ${input.teamId} is ${detail.team.status}.`);
      }
      const existingMember = detail.members.find((member) => member.name === input.name);
      if (existingMember === undefined) {
        const task =
          input.taskId === undefined
            ? undefined
            : detail.tasks.find((candidate) => candidate.id === input.taskId);
        return yield* requestInteractiveSetup({
          teamId: input.teamId,
          members: [
            {
              name: input.name,
              role: input.role ?? "implementation",
              ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
              ...(task === undefined ? {} : { taskTitle: task.title }),
              ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
              isolation: input.isolation ?? "worktree",
              ...(input.target === undefined ? {} : { target: input.target }),
            },
          ],
        });
      }
    }
    return yield* spawnSingleMember(input);
  });

  const subscribeSetupRequests = (input?: { readonly projectId?: ProjectId | undefined }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        setupSubscriberCount += 1;
        const subscription = yield* PubSub.subscribe(setupUpdates);
        const initial = setupSnapshot(input?.projectId);
        return Stream.concat(
          Stream.make(initial),
          Stream.fromSubscription(subscription).pipe(
            Stream.map(() => setupSnapshot(input?.projectId)),
          ),
        ).pipe(
          Stream.ensuring(
            Effect.sync(() => {
              setupSubscriberCount = Math.max(0, setupSubscriberCount - 1);
            }),
          ),
        );
      }),
    );

  const subscribe = (input?: { readonly projectId?: ProjectId | undefined }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const snapshot = () =>
          listTeams(
            input?.projectId === undefined ? undefined : { projectId: input.projectId },
          ).pipe(Effect.map((teams) => ({ teams }) satisfies TeamsSnapshot));
        const subscription = yield* PubSub.subscribe(updates);
        const initial = yield* snapshot();
        return Stream.concat(
          Stream.make(initial),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => snapshot())),
        );
      }),
    );

  const teamMerge = makeTeamMerge<TeamError>({
    git: gitWorkflow,
    taskFolders,
    fileSystem,
    threads,
    projects,
    random,
    fail: teamErr,
    loadDetail: loadDetailInSql,
    insertBoardNote: ({ teamId, body }) =>
      isoNow.pipe(
        Effect.flatMap((now) =>
          insertMessage({
            teamId,
            taskId: null,
            sender: "system",
            recipient: null,
            kind: "note",
            body,
            createdAt: now,
          }),
        ),
        catchPersistence("mergeNote"),
      ),
    markTeamMerged: (teamId) =>
      isoNow.pipe(
        Effect.flatMap(
          (now) =>
            sql`
              UPDATE teams
              SET merged_at = COALESCE(merged_at, ${now}), updated_at = ${now}
              WHERE team_id = ${teamId}
            `,
        ),
        catchPersistence("markTeamMerged"),
      ),
    notifySubscribers,
  });

  return TeamService.of({
    createTeam,
    getTeam,
    listTeams,
    findTeamForThread,
    addTask,
    addMember,
    spawnMember,
    dispatchMember,
    promptOrchestrator,
    stopMember,
    updateMember,
    claimTask,
    handoffTask,
    reviewTask,
    cancelTask,
    postNote,
    completeTeam,
    cancelTeam,
    deleteTeam,
    getMergePreview: teamMerge.previewMerge,
    mergeTeamBranches: teamMerge.mergeTeamBranches,
    requestInteractiveSetup,
    answerSetupRequest,
    subscribeSetupRequests,
    subscribe,
  });
});

export const layer = Layer.effect(TeamService, make);
