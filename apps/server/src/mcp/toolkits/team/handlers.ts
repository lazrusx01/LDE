import { OrchestratorMcpFailure, type TeamDetail } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TeamService from "../../../teams/TeamService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TEAM_READ_ACTIONS, TeamToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action needs \`${name}\`.`))
    : Effect.succeed(value);

const mapTeamError = (error: TeamService.TeamError) => {
  const code =
    error.category === "not_found"
      ? "invalid_request"
      : error.category === "invalid_request" ||
          error.category === "conflict" ||
          error.category === "state_error"
        ? "invalid_request"
        : "orchestration_error";
  return new OrchestratorMcpFailure({ code, message: error.message });
};

const isRead = (action: string): action is (typeof TEAM_READ_ACTIONS)[number] =>
  (TEAM_READ_ACTIONS as ReadonlyArray<string>).includes(action);

const ORCHESTRATOR_ONLY_ACTIONS = new Set([
  "add_task",
  "propose_roster",
  "add_member",
  "spawn_member",
  "update_member",
  "dispatch_member",
  "accept",
  "reject",
  "cancel_task",
  "complete",
  "cancel",
  "merge_branches",
]);

export const layer = McpToolAccess.toLayer(TeamToolkit, {
  lde_team: McpToolAccess.either(
    (input) => isRead(input.action),
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const teams = yield* TeamService.TeamService;
        const threads = yield* ThreadManagementService.ThreadManagementService;

        if (input.action === "list") {
          let projectId = input.projectId;
          if (projectId === undefined && scope.thread !== undefined) {
            const shell = yield* threads
              .getThreadShell(scope.thread.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            projectId = shell?.projectId;
          }
          const list = yield* teams
            .listTeams({
              ...(projectId === undefined ? {} : { projectId }),
              ...(input.status === undefined ? {} : { status: input.status }),
            })
            .pipe(Effect.mapError(mapTeamError));
          return { teams: list };
        }

        if (input.teamId !== undefined) {
          return yield* teams.getTeam(input.teamId).pipe(Effect.mapError(mapTeamError));
        }
        if (scope.thread !== undefined) {
          const found = yield* teams
            .findTeamForThread(scope.thread.threadId)
            .pipe(Effect.mapError(mapTeamError));
          if (found !== null) return found;
        }
        return yield* invalid("Specify `teamId` or call from a thread participating in a team.");
      }),
    ),
    McpToolAccess.writesWithCapability((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const teams = yield* TeamService.TeamService;
        const threads = yield* ThreadManagementService.ThreadManagementService;

        if (input.action === "create") {
          const title = yield* required(input.title, "title");
          const goal = yield* required(input.goal, "goal");
          let projectId = input.projectId;
          if (projectId === undefined && scope.thread !== undefined) {
            const shell = yield* threads
              .getThreadShell(scope.thread.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            projectId = shell?.projectId;
          }
          const resolvedProjectId = yield* required(projectId, "projectId");
          return yield* teams
            .createTeam({
              title,
              goal,
              projectId: resolvedProjectId,
              ...(scope.thread === undefined
                ? {}
                : { orchestratorThreadId: scope.thread.threadId }),
              ...(input.tasks === undefined ? {} : { tasks: input.tasks }),
            })
            .pipe(Effect.mapError(mapTeamError));
        }

        const resolveTeam = Effect.gen(function* (): Effect.fn.Return<
          TeamDetail,
          OrchestratorMcpFailure
        > {
          if (input.teamId !== undefined) {
            return yield* teams.getTeam(input.teamId).pipe(Effect.mapError(mapTeamError));
          }
          if (scope.thread !== undefined) {
            const found = yield* teams
              .findTeamForThread(scope.thread.threadId)
              .pipe(Effect.mapError(mapTeamError));
            if (found !== null) return found;
          }
          return yield* invalid("Specify `teamId` or call from a thread participating in a team.");
        });

        const detail = yield* resolveTeam;
        const callerThreadId = scope.thread?.threadId;
        const callerMember =
          callerThreadId === undefined
            ? undefined
            : detail.members.find(
                (member) => member.threadId === callerThreadId && member.status !== "removed",
              );

        if (
          ORCHESTRATOR_ONLY_ACTIONS.has(input.action) &&
          callerThreadId !== undefined &&
          detail.team.orchestratorThreadId !== null &&
          callerThreadId !== detail.team.orchestratorThreadId
        ) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: `Only the team orchestrator thread can run \`${input.action}\`.`,
          });
        }

        const resolveActorMember = () => {
          if (input.member !== undefined) {
            if (
              callerMember !== undefined &&
              callerMember.name !== input.member &&
              callerThreadId !== detail.team.orchestratorThreadId
            ) {
              return Effect.fail(
                new OrchestratorMcpFailure({
                  code: "capability_denied",
                  message: `This thread belongs to member "${callerMember.name}", not "${input.member}".`,
                }),
              );
            }
            return Effect.succeed(input.member);
          }
          if (callerMember !== undefined) return Effect.succeed(callerMember.name);
          if (callerThreadId !== undefined && callerThreadId === detail.team.orchestratorThreadId) {
            return Effect.succeed("orchestrator");
          }
          return Effect.fail(invalid("This action needs `member`."));
        };

        switch (input.action) {
          case "add_task": {
            const title = yield* required(input.title, "title");
            return yield* teams
              .addTask(detail.team.id, {
                ...(input.taskId === undefined ? {} : { id: input.taskId }),
                title,
                ...(input.description === undefined ? {} : { description: input.description }),
                ...(input.acceptanceCriteria === undefined
                  ? {}
                  : { acceptanceCriteria: input.acceptanceCriteria }),
                ...(input.dependsOn === undefined ? {} : { dependsOn: input.dependsOn }),
                ...(input.member === undefined ? {} : { assignee: input.member }),
              })
              .pipe(Effect.mapError(mapTeamError));
          }
          case "propose_roster": {
            const members = yield* required(input.members, "members");
            return yield* teams
              .requestInteractiveSetup({
                teamId: detail.team.id,
                members,
                autoApproveWithoutUi: true,
              })
              .pipe(Effect.mapError(mapTeamError));
          }
          case "add_member": {
            const name = yield* required(input.member, "member");
            return yield* teams
              .addMember(detail.team.id, {
                name,
                ...(input.role === undefined ? {} : { role: input.role }),
                ...(input.isolation === undefined ? {} : { isolation: input.isolation }),
              })
              .pipe(Effect.mapError(mapTeamError));
          }
          case "spawn_member": {
            const name = yield* required(input.member, "member");
            return yield* teams
              .spawnMember({
                teamId: detail.team.id,
                name,
                ...(input.role === undefined ? {} : { role: input.role }),
                ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
                ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
                ...(input.isolation === undefined ? {} : { isolation: input.isolation }),
                ...(input.target === undefined ? {} : { target: input.target }),
                interactive: true,
              })
              .pipe(Effect.mapError(mapTeamError));
          }
          case "update_member": {
            const name = yield* required(input.member, "member");
            return yield* teams
              .updateMember({
                teamId: detail.team.id,
                member: name,
                ...(input.role === undefined ? {} : { role: input.role }),
                ...(input.isolation === undefined ? {} : { isolation: input.isolation }),
                ...(input.target === undefined ? {} : { target: input.target }),
              })
              .pipe(Effect.mapError(mapTeamError));
          }
          case "dispatch_member": {
            const name = yield* required(input.member, "member");
            const prompt = yield* required(input.prompt, "prompt");
            return yield* teams
              .dispatchMember({
                teamId: detail.team.id,
                name,
                prompt,
                ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
              })
              .pipe(Effect.mapError(mapTeamError));
          }
          case "claim": {
            const member = yield* resolveActorMember();
            let taskId = input.taskId;
            if (taskId === undefined) {
              const candidates = detail.tasks.filter(
                (task) =>
                  task.ready &&
                  (task.status === "pending" || task.status === "rejected") &&
                  (task.assignee === member || task.assignee === null),
              );
              const assignedFirst = candidates.filter((task) => task.assignee === member);
              if (assignedFirst.length === 1) {
                taskId = assignedFirst[0]?.id;
              } else if (candidates.length === 1) {
                taskId = candidates[0]?.id;
              }
            }
            const resolvedTaskId = yield* required(taskId, "taskId");
            return yield* teams
              .claimTask({
                teamId: detail.team.id,
                taskId: resolvedTaskId,
                member,
                ...(callerThreadId === undefined ? {} : { threadId: callerThreadId }),
              })
              .pipe(Effect.mapError(mapTeamError));
          }
          case "handoff": {
            const summary = yield* required(input.summary, "summary");
            const member = yield* resolveActorMember();
            let taskId = input.taskId;
            if (taskId === undefined) {
              const activeOwned = detail.tasks.filter(
                (task) =>
                  task.assignee === member &&
                  (task.status === "in_progress" ||
                    task.status === "rejected" ||
                    (task.status === "pending" && task.ready)),
              );
              if (activeOwned.length === 1) {
                taskId = activeOwned[0]?.id;
              }
            }
            const resolvedTaskId = yield* required(taskId, "taskId");
            return yield* teams
              .handoffTask({
                teamId: detail.team.id,
                taskId: resolvedTaskId,
                member,
                summary,
                ...(input.artifacts === undefined ? {} : { artifacts: input.artifacts }),
                ...(callerThreadId === undefined ? {} : { callerThreadId }),
              })
              .pipe(Effect.mapError(mapTeamError));
          }
          case "accept":
          case "reject": {
            const taskId = yield* required(input.taskId, "taskId");
            const reason = yield* required(input.reason, "reason");
            const reviewed = yield* teams
              .reviewTask({
                teamId: detail.team.id,
                taskId,
                decision: input.action === "accept" ? "accepted" : "rejected",
                reason,
                decidedBy: callerThreadId === undefined ? "user" : "orchestrator",
              })
              .pipe(Effect.mapError(mapTeamError));
            return {
              ...reviewed.detail,
              newlyReadyTaskIds: [...reviewed.newlyReadyTaskIds],
              allTasksAccepted: reviewed.allTasksAccepted,
            };
          }
          case "cancel_task": {
            const taskId = yield* required(input.taskId, "taskId");
            return yield* teams
              .cancelTask({
                teamId: detail.team.id,
                taskId,
                ...(input.reason === undefined ? {} : { reason: input.reason }),
                actor: "orchestrator",
              })
              .pipe(Effect.mapError(mapTeamError));
          }
          case "note": {
            const body = yield* required(input.body, "body");
            const from =
              callerMember?.name ??
              (callerThreadId !== undefined && callerThreadId === detail.team.orchestratorThreadId
                ? "orchestrator"
                : (input.member ?? scope.client?.label ?? "user"));
            return yield* teams
              .postNote({
                teamId: detail.team.id,
                from,
                ...(input.member !== undefined && input.member !== from
                  ? { to: input.member }
                  : {}),
                ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
                body,
              })
              .pipe(Effect.mapError(mapTeamError));
          }
          case "complete": {
            return yield* teams.completeTeam(detail.team.id).pipe(Effect.mapError(mapTeamError));
          }
          case "cancel": {
            return yield* teams
              .cancelTeam({
                teamId: detail.team.id,
                ...(input.reason === undefined ? {} : { reason: input.reason }),
              })
              .pipe(Effect.mapError(mapTeamError));
          }
          case "merge_branches": {
            const mergeResult = yield* teams
              .mergeTeamBranches({
                teamId: detail.team.id,
                commitDirtyWorkers: input.commitDirtyWorkers ?? true,
                cleanupBranches: input.cleanupBranches ?? true,
                createPullRequest: input.createPullRequest ?? false,
                askOrchestratorToResolve: false,
              })
              .pipe(Effect.mapError(mapTeamError));
            return {
              ...mergeResult.detail,
              mergeResult,
            };
          }
        }
        return yield* invalid(`Unsupported action "${input.action}".`);
      }),
    ),
  ),
});
