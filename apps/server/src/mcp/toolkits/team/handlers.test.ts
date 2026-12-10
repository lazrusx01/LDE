import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  TeamId,
  TeamTaskId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import TeamsMigration from "../../../persistence/Migrations/134_Teams.ts";
import TeamMergedAtMigration from "../../../persistence/Migrations/136_TeamMergedAt.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as AcceptanceJudge from "../../../teams/AcceptanceJudge.ts";
import * as TeamService from "../../../teams/TeamService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as TeamHandlers from "./handlers.ts";
import { TeamToolkit } from "./tools.ts";

const ORCH_THREAD = ThreadId.make("thread:orch");
const WORKER_THREAD = ThreadId.make("thread:worker");

const makeThreadsLayer = () =>
  Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadShell: (threadId) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(threadId)),
    getThreadRecords: () =>
      Effect.succeed(
        McpToolAccessTestkit.idleThreadProjection(
          McpToolAccessTestkit.liveThreadShell(ORCH_THREAD),
        ) as never,
      ),
    sendToThread: () => Effect.succeed({ run: { id: "run:wake" } } as never),
    dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] } as never),
  });

const baseScope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:team"),
  requestNamespace: "client:team",
  thread: {
    threadId: ORCH_THREAD,
    providerSessionId: "session:orch",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: { sessionId: "session-1", label: "Test", access: "full-access" },
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
};

const makeHarnessLayer = () => {
  const database = NodeSqliteClient.layer({ filename: ":memory:" });
  const migrated = Layer.effectDiscard(Effect.andThen(TeamsMigration, TeamMergedAtMigration)).pipe(
    Layer.provide(database),
  );
  const threads = makeThreadsLayer();
  const teams = TeamService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        AcceptanceJudge.layer,
        threads,
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: (input) =>
            Effect.succeed({
              threadId: input.threadId ?? ThreadId.make("thread:spawned"),
              projection: { runs: [] },
              resumed: false,
            } as never),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () =>
            Effect.succeedSome({
              id: "project:team",
              title: "Team Project",
              workspaceRoot: "/tmp/team-project",
              defaultModelSelection: {
                instanceId: ProviderInstanceId.make("codex"),
                model: "gpt-5.4",
              },
              scripts: [],
            } as never),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        migrated,
        database,
        NodeCrypto.layer,
      ),
    ),
  );
  return McpToolAccess.HandlersLayer.layer(TeamHandlers.layer).pipe(
    Layer.provideMerge(Layer.mergeAll(teams, threads, NodeCrypto.layer)),
  );
};

const callTeam = (
  input: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope = baseScope,
) =>
  Effect.gen(function* () {
    const toolkit = yield* TeamToolkit;
    return yield* toolkit.handle("lde_team", input as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result as Record<string, unknown>),
    );
  }).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));

it.effect("orchestrator and worker enforce permissions and coordinate tasks through lde_team", () =>
  Effect.gen(function* () {
    const teams = yield* TeamService.TeamService;

    // Orchestrator creates a team and adds a worker bound to WORKER_THREAD.
    const created = yield* callTeam({
      action: "create",
      title: "Team MCP test",
      goal: "Verify tool routing",
      tasks: [{ id: TeamTaskId.make("T1"), title: "Do work" }],
    });
    const teamId = (created.team as { id: TeamId }).id;
    yield* teams.addMember(teamId, {
      name: "worker",
      role: "implementation",
      threadId: WORKER_THREAD,
    });

    const workerScope: McpInvocationContext.McpInvocationScope = {
      ...baseScope,
      thread: {
        threadId: WORKER_THREAD,
        providerSessionId: "session:worker",
        providerInstanceId: ProviderInstanceId.make("codex"),
        subagent: true,
      },
    };

    // Worker cannot accept/reject tasks, merge branches, or cancel the team.
    const deniedAccept = yield* callTeam(
      { action: "accept", teamId, taskId: "T1", reason: "self-approve" },
      workerScope,
    );
    expect(deniedAccept).toMatchObject({ code: "capability_denied" });

    const deniedMerge = yield* callTeam({ action: "merge_branches", teamId }, workerScope);
    expect(deniedMerge).toMatchObject({ code: "capability_denied" });

    // Worker cannot claim under someone else's name.
    const deniedImpersonation = yield* callTeam(
      { action: "claim", teamId, taskId: "T1", member: "other-worker" },
      workerScope,
    );
    expect(deniedImpersonation).toMatchObject({ code: "capability_denied" });

    // Orchestrator updates worker's model and role.
    const updatedMember = yield* callTeam({
      action: "update_member",
      teamId,
      member: "worker",
      role: "research",
      target: {
        providerInstanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
    });
    expect((updatedMember.members as Array<{ role: string }>)[0]?.role).toBe("research");

    // Worker claims and hands off T1 without specifying teamId, member, or taskId!
    const claimed = yield* callTeam({ action: "claim" }, workerScope);
    expect((claimed.tasks as Array<{ status: string; assignee: string }>)[0]).toMatchObject({
      status: "in_progress",
      assignee: "worker",
    });

    const handedOff = yield* callTeam(
      {
        action: "handoff",
        summary: "Completed task",
        artifacts: ["file.ts"],
      },
      workerScope,
    );
    expect((handedOff.tasks as Array<{ status: string }>)[0]?.status).toBe("handoff");

    // Read-only client can read, cannot mutate.
    const readOnlyScope: McpInvocationContext.McpInvocationScope = {
      ...baseScope,
      thread: undefined,
      client: { sessionId: "ro-1", label: "Reader", access: "read-only" },
    };
    const readRes = yield* callTeam({ action: "read", teamId }, readOnlyScope);
    expect((readRes.team as { id: string }).id).toBe(teamId);

    const writeDenied = yield* callTeam(
      { action: "accept", teamId, taskId: "T1", reason: "nope" },
      readOnlyScope,
    );
    expect(writeDenied).toMatchObject({ code: "capability_denied" });

    // Orchestrator spawns another coworker via propose_roster (auto-approves headless when no UI subscribes).
    const proposed = yield* callTeam({
      action: "propose_roster",
      teamId,
      members: [
        {
          name: "reviewer",
          role: "review",
          isolation: "shared",
          prompt: "Verify edge cases",
        },
      ],
    });
    expect(proposed.members as Array<{ name: string }>).toHaveLength(2);

    // Orchestrator accepts T1 (inferred teamId from ORCH_THREAD) and completes the team.
    const accepted = yield* callTeam({
      action: "accept",
      taskId: "T1",
      reason: "Verified",
    });
    expect(accepted.allTasksAccepted).toBe(true);

    const completed = yield* callTeam({ action: "complete" });
    expect((completed.team as { status: string }).status).toBe("completed");
  }).pipe(Effect.provide(makeHarnessLayer())),
);
