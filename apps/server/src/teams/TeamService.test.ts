import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  TeamTaskId,
  ThreadId,
  type ModelSelection,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as GitManager from "../git/GitManager.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import TeamsMigration from "../persistence/Migrations/134_Teams.ts";
import TeamMergedAtMigration from "../persistence/Migrations/136_TeamMergedAt.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as AcceptanceJudge from "./AcceptanceJudge.ts";
import * as TeamService from "./TeamService.ts";

const PROJECT_ID = ProjectId.make("project:team-test");
const ORCH_THREAD = ThreadId.make("thread:orchestrator");
const MODEL_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-sonnet-4-6",
};

function makeTestLayer(
  dbPath: string,
  options?: {
    readonly sentTurns?: Array<{ readonly threadId: ThreadId; readonly text: string }>;
    readonly launchedThreads?: Array<ThreadLaunchService.ThreadLaunchInput>;
    readonly stoppedThreads?: Array<ThreadId>;
    readonly archivedThreads?: Array<ThreadId>;
    readonly modelUpdates?: Array<{ readonly threadId: ThreadId; readonly model: string }>;
    readonly judgeLayer?: Layer.Layer<AcceptanceJudge.AcceptanceJudge>;
    readonly skipMigration?: boolean;
  },
) {
  const database = NodeSqliteClient.layer({ filename: dbPath });
  const migrated = options?.skipMigration
    ? Layer.empty
    : Layer.effectDiscard(Effect.andThen(TeamsMigration, TeamMergedAtMigration)).pipe(
        Layer.provide(database),
      );
  const threadsMock = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.succeed(
        threadId === ORCH_THREAD
          ? ({
              id: ORCH_THREAD,
              projectId: PROJECT_ID,
              title: "Orchestrator",
              modelSelection: MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: "main",
              worktreePath: null,
              deletedAt: null,
            } as never)
          : null,
      ),
    getThreadRecords: () => Effect.succeed({ runs: [] } as never),
    sendToThread: (input) =>
      Effect.sync(() => {
        options?.sentTurns?.push({ threadId: input.threadId, text: input.text });
        return { run: { id: "run:1" } } as never;
      }),
    dispatch: (command) =>
      Effect.sync(() => {
        if (command.type === "thread.stop") {
          options?.stoppedThreads?.push(command.threadId);
        } else if (command.type === "thread.archive") {
          options?.archivedThreads?.push(command.threadId);
        } else if (command.type === "thread.model-selection.set") {
          options?.modelUpdates?.push({
            threadId: command.threadId,
            model: command.modelSelection.model,
          });
        }
        return { sequence: 1, storedEvents: [] } as never;
      }),
  });
  const launchesMock = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
    launch: (input) =>
      Effect.sync(() => {
        options?.launchedThreads?.push(input);
        return {
          threadId: input.threadId ?? ThreadId.make("thread:worker"),
          projection: { runs: [] },
          resumed: false,
        } as never;
      }),
  });
  const projectsMock = Layer.mock(ProjectService.ProjectService)({
    getById: () =>
      Effect.succeedSome({
        id: PROJECT_ID,
        title: "Test Project",
        workspaceRoot: "/tmp/test-project",
        defaultModelSelection: MODEL_SELECTION,
        scripts: [],
      } as never),
  });
  const providersMock = Layer.mock(ProviderRegistry.ProviderRegistry)({
    getProviders: Effect.succeed([]),
  });
  const settingsMock = Layer.mock(ServerSettings.ServerSettingsService)({
    getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
  });

  return TeamService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        options?.judgeLayer ?? AcceptanceJudge.layer,
        threadsMock,
        launchesMock,
        projectsMock,
        providersMock,
        settingsMock,
        migrated,
        database,
        NodeCrypto.layer,
      ),
    ),
  );
}

const withTeamDb = <A, E>(use: (dbPath: string) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-team-test-" });
    return yield* use(path.join(dir, "state.sqlite"));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

it.effect(
  "enforces DAG dependencies, atomic claim, handoff wake, reject/accept loop, and completion",
  () =>
    withTeamDb((dbPath) => {
      const sentTurns: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
      return Effect.gen(function* () {
        const teams = yield* TeamService.TeamService;

        const created = yield* teams.createTeam({
          title: "Build team mode",
          goal: "Ship backend service and tests",
          projectId: PROJECT_ID,
          orchestratorThreadId: ORCH_THREAD,
          tasks: [
            {
              id: TeamTaskId.make("T1"),
              title: "Build contracts",
              acceptanceCriteria: "Contracts export TeamTask",
            },
            {
              id: TeamTaskId.make("T2"),
              title: "Implement service",
              dependsOn: [TeamTaskId.make("T1")],
            },
          ],
        });

        expect(created.tasks.map((t) => [t.id, t.ready, t.blockedBy])).toEqual([
          ["T1", true, []],
          ["T2", false, ["T1"]],
        ]);

        // Cannot claim T2 while blocked by T1.
        const blockedErr = yield* teams
          .claimTask({
            teamId: created.team.id,
            taskId: TeamTaskId.make("T2"),
            member: "backend",
          })
          .pipe(Effect.flip);
        expect(blockedErr.category).toBe("conflict");
        expect(blockedErr.message).toContain("T1");

        // Worker claims T1 atomically; another worker cannot claim it.
        const claimed = yield* teams.claimTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T1"),
          member: "contracts",
          threadId: ThreadId.make("thread:contracts"),
        });
        expect(claimed.tasks[0]?.status).toBe("in_progress");
        expect(claimed.tasks[0]?.assignee).toBe("contracts");

        const stealErr = yield* teams
          .claimTask({
            teamId: created.team.id,
            taskId: TeamTaskId.make("T1"),
            member: "intruder",
          })
          .pipe(Effect.flip);
        expect(stealErr.category).toBe("conflict");

        // Idempotent re-claim by same member succeeds.
        yield* teams.claimTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T1"),
          member: "contracts",
        });

        // Handoff transitions T1 to handoff and wakes orchestrator.
        const handedOff = yield* teams.handoffTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T1"),
          member: "contracts",
          summary: "Added team contracts",
          artifacts: ["packages/contracts/src/team.ts"],
          callerThreadId: ThreadId.make("thread:contracts"),
        });
        expect(handedOff.tasks[0]?.status).toBe("handoff");
        expect(sentTurns).toHaveLength(1);
        expect(sentTurns[0]?.threadId).toBe(ORCH_THREAD);
        expect(sentTurns[0]?.text).toContain("T1");

        // Rejecting sends T1 to rejected, wakes worker thread, and keeps T2 blocked.
        const rejected = yield* teams.reviewTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T1"),
          decision: "rejected",
          reason: "Missing TeamAcceptanceVerdict field",
          decidedBy: "orchestrator",
        });
        expect(rejected.verdict.decision).toBe("rejected");
        expect(rejected.newlyReadyTaskIds).toEqual([]);
        expect(rejected.allTasksAccepted).toBe(false);
        expect(sentTurns).toHaveLength(2);
        expect(sentTurns[1]?.threadId).toBe(ThreadId.make("thread:contracts"));
        expect(sentTurns[1]?.text).toContain("Missing TeamAcceptanceVerdict field");

        // Cannot complete team while tasks are unresolved.
        const incompleteErr = yield* teams.completeTeam(created.team.id).pipe(Effect.flip);
        expect(incompleteErr.category).toBe("conflict");

        // Worker re-hands off and orchestrator accepts -> T2 becomes ready.
        yield* teams.handoffTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T1"),
          member: "contracts",
          summary: "Added verdict field",
        });
        const accepted = yield* teams.reviewTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T1"),
          decision: "accepted",
          reason: "Looks good",
          decidedBy: "orchestrator",
        });
        expect(accepted.newlyReadyTaskIds).toEqual(["T2"]);
        expect(accepted.detail.tasks.find((t) => t.id === "T2")?.ready).toBe(true);

        // Now T2 can be claimed, handed off, accepted, and team completed.
        yield* teams.claimTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T2"),
          member: "backend",
        });
        yield* teams.handoffTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T2"),
          member: "backend",
          summary: "Implemented service",
        });
        const accepted2 = yield* teams.reviewTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T2"),
          decision: "accepted",
          reason: "All tests pass",
          decidedBy: "orchestrator",
        });
        expect(accepted2.allTasksAccepted).toBe(true);

        const completed = yield* teams.completeTeam(created.team.id);
        expect(completed.team.status).toBe("completed");
        expect(completed.team.endedAt).not.toBeNull();
      }).pipe(Effect.provide(makeTestLayer(dbPath, { sentTurns })));
    }),
);

it.effect("rejects dependency cycles and unknown dependencies", () =>
  withTeamDb((dbPath) =>
    Effect.gen(function* () {
      const teams = yield* TeamService.TeamService;

      const cycleOnCreate = yield* teams
        .createTeam({
          title: "Cyclic",
          goal: "Fail",
          projectId: PROJECT_ID,
          tasks: [
            {
              id: TeamTaskId.make("A"),
              title: "Task A",
              dependsOn: [TeamTaskId.make("B")],
            },
            {
              id: TeamTaskId.make("B"),
              title: "Task B",
              dependsOn: [TeamTaskId.make("A")],
            },
          ],
        })
        .pipe(Effect.flip);
      expect(cycleOnCreate.category).toBe("invalid_request");

      const valid = yield* teams.createTeam({
        title: "Valid",
        goal: "Test cycle on addTask",
        projectId: PROJECT_ID,
        tasks: [{ id: TeamTaskId.make("T1"), title: "Root" }],
      });

      const unknownDep = yield* teams
        .addTask(valid.team.id, {
          id: TeamTaskId.make("T2"),
          title: "Bad dep",
          dependsOn: [TeamTaskId.make("NOPE")],
        })
        .pipe(Effect.flip);
      expect(unknownDep.category).toBe("invalid_request");
    }).pipe(Effect.provide(makeTestLayer(dbPath))),
  ),
);

it.effect("spawns worktree workers, persists across restarts, and cancels active workers", () =>
  withTeamDb((dbPath) => {
    const launchedThreads: Array<ThreadLaunchService.ThreadLaunchInput> = [];
    const stoppedThreads: Array<ThreadId> = [];
    const modelUpdates: Array<{ readonly threadId: ThreadId; readonly model: string }> = [];
    return Effect.gen(function* () {
      const teamId = yield* Effect.gen(function* () {
        const teams = yield* TeamService.TeamService;
        const created = yield* teams.createTeam({
          title: "Worktree team",
          goal: "Run isolated workers",
          projectId: PROJECT_ID,
          startOrchestrator: true,
          tasks: [{ id: TeamTaskId.make("T1"), title: "Worker task" }],
        });
        expect(created.team.orchestratorThreadId).not.toBeNull();
        expect(launchedThreads[0]?.teamWorker).toBeUndefined();

        const spawned = yield* teams.spawnMember({
          teamId: created.team.id,
          name: "worker-1",
          role: "implementation",
          taskId: TeamTaskId.make("T1"),
          isolation: "worktree",
        });
        expect(spawned.members).toHaveLength(1);
        expect(spawned.members[0]?.isolation).toBe("worktree");
        expect(spawned.tasks[0]?.status).toBe("in_progress");
        expect(launchedThreads[1]?.teamWorker).toBe(true);
        expect(launchedThreads[1]?.workspaceStrategy).toEqual({
          type: "worktree",
          baseRef: "HEAD",
          startFromOrigin: false,
        });
        expect(launchedThreads[1]?.initialMessage?.text).toContain("lde_team");

        const updated = yield* teams.updateMember({
          teamId: created.team.id,
          member: "worker-1",
          role: "review",
          target: {
            providerInstanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5.4",
          },
        });
        expect(updated.members[0]?.role).toBe("review");
        expect(updated.members[0]?.modelSelection?.model).toBe("gpt-5.4");
        expect(modelUpdates).toEqual([
          { threadId: spawned.members[0]!.threadId!, model: "gpt-5.4" },
        ]);
        return created.team.id;
      }).pipe(Effect.provide(makeTestLayer(dbPath, { launchedThreads, modelUpdates })));

      // Fresh TeamService instance on the same SQLite DB sees persisted team, member, and task.
      yield* Effect.gen(function* () {
        const teams = yield* TeamService.TeamService;
        const reloaded = yield* teams.getTeam(teamId);
        expect(reloaded.members[0]?.name).toBe("worker-1");
        expect(reloaded.tasks[0]?.status).toBe("in_progress");

        const cancelled = yield* teams.cancelTeam({ teamId, reason: "Aborted" });
        expect(cancelled.team.status).toBe("cancelled");
        expect(cancelled.tasks[0]?.status).toBe("cancelled");
        expect(stoppedThreads).toHaveLength(1);
      }).pipe(Effect.provide(makeTestLayer(dbPath, { stoppedThreads, skipMigration: true })));
    });
  }),
);

it.effect("queues interactive coworker setup requests and spawns user-configured providers", () =>
  withTeamDb((dbPath) => {
    const launchedThreads: Array<ThreadLaunchService.ThreadLaunchInput> = [];
    return Effect.gen(function* () {
      const teams = yield* TeamService.TeamService;
      const created = yield* teams.createTeam({
        title: "Interactive Team",
        goal: "Configure coworkers interactively",
        projectId: PROJECT_ID,
      });

      const requestReceived = yield* Deferred.make<string>();
      const subscriber = yield* teams.subscribeSetupRequests({ projectId: PROJECT_ID }).pipe(
        Stream.tap((snapshot) => {
          const first = snapshot.requests[0];
          return first ? Deferred.succeed(requestReceived, first.requestId) : Effect.void;
        }),
        Stream.runDrain,
        Effect.forkScoped,
      );

      const setupFiber = yield* teams
        .requestInteractiveSetup({
          teamId: created.team.id,
          members: [
            {
              name: "builder",
              role: "implementation",
              isolation: "worktree",
              prompt: "Initial prompt",
            },
          ],
        })
        .pipe(Effect.forkChild);

      const requestId = yield* Deferred.await(requestReceived);
      const answered = yield* teams.answerSetupRequest({
        requestId: requestId as never,
        decision: "approve",
        members: [
          {
            name: "builder",
            role: "implementation",
            isolation: "shared",
            runtimeMode: "auto",
            prompt: "Use Vite & custom model",
            target: {
              providerInstanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
            },
          },
        ],
      });
      expect(answered.accepted).toBe(true);

      const detail = yield* Fiber.join(setupFiber);
      expect(detail.members).toHaveLength(1);
      expect(detail.members[0]?.isolation).toBe("shared");
      expect(detail.members[0]?.modelSelection?.model).toBe("gpt-5.4");
      expect(launchedThreads[0]?.runtimeMode).toBe("auto");

      const rejectedFiber = yield* teams
        .requestInteractiveSetup({
          teamId: created.team.id,
          members: [{ name: "reviewer", role: "review", isolation: "worktree" }],
        })
        .pipe(Effect.flip, Effect.forkChild);

      yield* Effect.yieldNow;
      yield* Fiber.interrupt(rejectedFiber);
      yield* Fiber.interrupt(subscriber);
    }).pipe(Effect.provide(makeTestLayer(dbPath, { launchedThreads })), Effect.scoped);
  }),
);

it.effect(
  "switches provider on a working coworker by stopping active turn and handing over context",
  () =>
    withTeamDb((dbPath) => {
      const sentTurns: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
      const stoppedThreads: Array<ThreadId> = [];
      const modelUpdates: Array<{ readonly threadId: ThreadId; readonly model: string }> = [];
      return Effect.gen(function* () {
        const teams = yield* TeamService.TeamService;
        const created = yield* teams.createTeam({
          title: "Switchable team",
          goal: "Test live coworker provider handover",
          projectId: PROJECT_ID,
        });
        const spawned = yield* teams.spawnMember({
          teamId: created.team.id,
          name: "worker-switch",
          role: "implementation",
          isolation: "worktree",
        });
        const threadId = spawned.members[0]!.threadId!;
        yield* teams.dispatchMember({
          teamId: created.team.id,
          name: "worker-switch",
          prompt: "Start working",
        });

        const switched = yield* teams.updateMember({
          teamId: created.team.id,
          member: "worker-switch",
          target: {
            providerInstanceId: ProviderInstanceId.make("antigravity_2"),
            model: "gemini-3-pro",
          },
        });
        expect(stoppedThreads).toEqual([threadId]);
        expect(modelUpdates).toEqual([{ threadId, model: "gemini-3-pro" }]);
        expect(switched.members[0]?.modelSelection?.instanceId).toBe("antigravity_2");
        expect(sentTurns).toHaveLength(2);
        expect(sentTurns[1]?.text).toContain("context handover");
      }).pipe(Effect.provide(makeTestLayer(dbPath, { sentTurns, stoppedThreads, modelUpdates })));
    }),
);

function makeGitMergeTestLayer(input: {
  readonly dbPath: string;
  readonly repoRoot: string;
  readonly workerBranches: ReadonlyMap<
    ThreadId,
    { readonly branch: string; readonly worktreePath: string }
  >;
  readonly sentTurns: Array<{ readonly threadId: ThreadId; readonly text: string }>;
}) {
  const database = NodeSqliteClient.layer({ filename: input.dbPath });
  const migrated = Layer.effectDiscard(Effect.andThen(TeamsMigration, TeamMergedAtMigration)).pipe(
    Layer.provide(database),
  );
  const threadsMock = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadShell: (threadId) =>
      Effect.sync(() => {
        const worker = input.workerBranches.get(threadId);
        if (worker !== undefined) {
          return {
            id: threadId,
            projectId: PROJECT_ID,
            title: "Worker",
            modelSelection: MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: worker.branch,
            worktreePath: worker.worktreePath,
            archivedAt: null,
            deletedAt: null,
          } as never;
        }
        return {
          id: threadId,
          projectId: PROJECT_ID,
          title: "Orchestrator",
          modelSelection: MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "main",
          worktreePath: null,
          archivedAt: null,
          deletedAt: null,
        } as never;
      }),
    getThreadRecords: () => Effect.succeed({ runs: [] } as never),
    sendToThread: (msg) =>
      Effect.sync(() => {
        input.sentTurns.push({ threadId: msg.threadId, text: msg.text });
        return { run: { id: "run:1" } } as never;
      }),
    dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] } as never),
  });

  const launchesMock = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
    launch: (launchInput) =>
      Effect.succeed({
        threadId: launchInput.threadId ?? ThreadId.make("thread:worker"),
        projection: { runs: [] },
        resumed: false,
      } as never),
  });
  const projectsMock = Layer.mock(ProjectService.ProjectService)({
    getById: () =>
      Effect.succeedSome({
        id: PROJECT_ID,
        title: "Git Team Project",
        workspaceRoot: input.repoRoot,
        defaultModelSelection: MODEL_SELECTION,
        scripts: [],
      } as never),
  });
  const layerGit = GitVcsDriver.layer.pipe(
    Layer.provide(VcsProcess.layer),
    Layer.provide(
      ServerConfig.layerTest(input.repoRoot, { prefix: "t3-team-merge-" }).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const layerGitManager = Layer.unwrap(
    Effect.gen(function* () {
      const driver = yield* GitVcsDriver.GitVcsDriver;
      return Layer.mock(GitManager.GitManager)({
        localStatus: ({ cwd }) =>
          driver.statusDetailsLocal(cwd).pipe(
            Effect.map((details) => ({
              isRepo: details.isRepo,
              hasPrimaryRemote: details.hasOriginRemote,
              isDefaultRef: details.isDefaultBranch,
              refName: details.branch,
              hasWorkingTreeChanges: details.hasWorkingTreeChanges,
              workingTree: details.workingTree,
            })),
          ),
        invalidateStatus: () => Effect.void,
        invalidateLocalStatus: () => Effect.void,
      });
    }),
  ).pipe(Layer.provide(layerGit));
  const layerWorkflow = GitWorkflowService.layer.pipe(
    Layer.provide(
      Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
        resolve: () =>
          Effect.succeed({
            kind: "git",
            repository: { rootPath: input.repoRoot },
          } as VcsDriverRegistry.VcsDriverHandle),
        detect: () =>
          Effect.succeed({
            kind: "git",
            repository: { rootPath: input.repoRoot },
          } as VcsDriverRegistry.VcsDriverHandle),
      }),
    ),
    Layer.provide(layerGitManager),
    Layer.provideMerge(layerGit),
  );

  return TeamService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        AcceptanceJudge.layer,
        threadsMock,
        launchesMock,
        projectsMock,
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        migrated,
        database,
        layerWorkflow,
        NodeCrypto.layer,
      ),
    ),
  );
}

it.effect(
  "previews, merges worker worktree branches into parent branch, and safely deletes merged branches",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-team-git-merge-" });
      const repoRoot = path.join(rootDir, "repo");
      const dbPath = path.join(rootDir, "state.sqlite");
      const wtA = path.join(rootDir, "wt-a");
      const wtB = path.join(rootDir, "wt-b");
      yield* fs.makeDirectory(repoRoot);

      const workerBranches = new Map<
        ThreadId,
        { readonly branch: string; readonly worktreePath: string }
      >();
      const sentTurns: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];

      yield* Effect.gen(function* () {
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const gitCmd = (cwd: string, args: ReadonlyArray<string>) =>
          driver.execute({ operation: "test.git", cwd, args });

        yield* gitCmd(repoRoot, ["init", "-b", "main"]);
        yield* gitCmd(repoRoot, ["config", "user.email", "test@example.com"]);
        yield* gitCmd(repoRoot, ["config", "user.name", "Test"]);
        yield* fs.writeFileString(path.join(repoRoot, "README.md"), "# base\n");
        yield* gitCmd(repoRoot, ["add", "README.md"]);
        yield* gitCmd(repoRoot, ["commit", "-m", "initial commit"]);
        yield* gitCmd(repoRoot, ["worktree", "add", "-b", "t3/worker-a", wtA, "main"]);
        yield* gitCmd(repoRoot, ["worktree", "add", "-b", "t3/worker-b", wtB, "main"]);
        yield* gitCmd(wtA, ["config", "user.email", "test@example.com"]);
        yield* gitCmd(wtA, ["config", "user.name", "Test"]);
        yield* gitCmd(wtB, ["config", "user.email", "test@example.com"]);
        yield* gitCmd(wtB, ["config", "user.name", "Test"]);

        // worker-a commits a change; worker-b leaves an uncommitted change.
        yield* fs.writeFileString(path.join(wtA, "feature-a.txt"), "from a\n");
        yield* gitCmd(wtA, ["add", "feature-a.txt"]);
        yield* gitCmd(wtA, ["commit", "-m", "add feature a"]);
        yield* fs.writeFileString(path.join(wtB, "feature-b.txt"), "from b\n");

        const teams = yield* TeamService.TeamService;
        const created = yield* teams.createTeam({
          title: "Merge test team",
          goal: "Verify safe merge & cleanup",
          projectId: PROJECT_ID,
        });
        const spawnA = yield* teams.spawnMember({
          teamId: created.team.id,
          name: "worker-a",
          role: "implementation",
          isolation: "worktree",
        });
        const tA = spawnA.members.find((m) => m.name === "worker-a")!.threadId!;
        workerBranches.set(tA, { branch: "t3/worker-a", worktreePath: wtA });

        const spawnB = yield* teams.spawnMember({
          teamId: created.team.id,
          name: "worker-b",
          role: "implementation",
          isolation: "worktree",
        });
        const tB = spawnB.members.find((m) => m.name === "worker-b")!.threadId!;
        workerBranches.set(tB, { branch: "t3/worker-b", worktreePath: wtB });

        const preview = yield* teams.getMergePreview(created.team.id);
        expect(preview.targetBranch).toBe("main");
        expect(
          preview.workers.map((w) => [w.member, w.status, w.aheadCount, w.dirtyFileCount]),
        ).toEqual([
          ["worker-a", "ready", 1, 0],
          ["worker-b", "dirty", 0, 1],
        ]);

        const merged = yield* teams.mergeTeamBranches({
          teamId: created.team.id,
          commitDirtyWorkers: true,
          cleanupBranches: true,
        });
        expect(merged.status).toBe("merged");
        expect(merged.detail.team.mergedAt).not.toBeNull();
        expect(merged.workers.every((w) => w.status === "merged" && w.cleanedUp)).toBe(true);
        expect(yield* fs.readFileString(path.join(repoRoot, "feature-a.txt"))).toBe("from a\n");
        expect(yield* fs.readFileString(path.join(repoRoot, "feature-b.txt"))).toBe("from b\n");
        expect(yield* fs.exists(wtA)).toBe(false);
        expect(yield* fs.exists(wtB)).toBe(false);

        const remainingBranches = yield* driver.listLocalBranchNames(repoRoot);
        expect(remainingBranches).toEqual(["main"]);
      }).pipe(
        Effect.provide(makeGitMergeTestLayer({ dbPath, repoRoot, workerBranches, sentTurns })),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "pauses on merge conflict without deleting conflicting branch, wakes orchestrator, and aborts cleanly",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-team-git-conflict-" });
      const repoRoot = path.join(rootDir, "repo");
      const dbPath = path.join(rootDir, "state.sqlite");
      const wtConflict = path.join(rootDir, "wt-conflict");
      yield* fs.makeDirectory(repoRoot);

      const workerBranches = new Map<
        ThreadId,
        { readonly branch: string; readonly worktreePath: string }
      >();
      const sentTurns: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];

      yield* Effect.gen(function* () {
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const gitCmd = (cwd: string, args: ReadonlyArray<string>) =>
          driver.execute({ operation: "test.git", cwd, args });

        yield* gitCmd(repoRoot, ["init", "-b", "main"]);
        yield* gitCmd(repoRoot, ["config", "user.email", "test@example.com"]);
        yield* gitCmd(repoRoot, ["config", "user.name", "Test"]);
        yield* fs.writeFileString(path.join(repoRoot, "shared.txt"), "line1\n");
        yield* gitCmd(repoRoot, ["add", "shared.txt"]);
        yield* gitCmd(repoRoot, ["commit", "-m", "initial"]);
        yield* gitCmd(repoRoot, [
          "worktree",
          "add",
          "-b",
          "lde/conflict-worker",
          wtConflict,
          "main",
        ]);
        yield* gitCmd(wtConflict, ["config", "user.email", "test@example.com"]);
        yield* gitCmd(wtConflict, ["config", "user.name", "Test"]);

        // Divergent edits to shared.txt on main and worker branch.
        yield* fs.writeFileString(path.join(repoRoot, "shared.txt"), "from main\n");
        yield* gitCmd(repoRoot, ["add", "shared.txt"]);
        yield* gitCmd(repoRoot, ["commit", "-m", "main change"]);

        yield* fs.writeFileString(path.join(wtConflict, "shared.txt"), "from worker\n");
        yield* gitCmd(wtConflict, ["add", "shared.txt"]);
        yield* gitCmd(wtConflict, ["commit", "-m", "worker change"]);

        const teams = yield* TeamService.TeamService;
        const created = yield* teams.createTeam({
          title: "Conflict test team",
          goal: "Verify safe conflict handling",
          projectId: PROJECT_ID,
          orchestratorThreadId: ORCH_THREAD,
        });
        const spawnConflict = yield* teams.spawnMember({
          teamId: created.team.id,
          name: "conflict-worker",
          role: "implementation",
          isolation: "worktree",
        });
        const tConflict = spawnConflict.members.find(
          (m) => m.name === "conflict-worker",
        )!.threadId!;
        workerBranches.set(tConflict, { branch: "t3/conflict-worker", worktreePath: wtConflict });

        const preview = yield* teams.getMergePreview(created.team.id);
        expect(preview.workers[0]?.wouldConflict).toBe(true);
        expect(preview.workers[0]?.status).toBe("conflict");
        expect(preview.workers[0]?.conflictFiles).toContain("shared.txt");

        const conflicted = yield* teams.mergeTeamBranches({
          teamId: created.team.id,
          cleanupBranches: true,
          askOrchestratorToResolve: true,
        });
        expect(conflicted.status).toBe("conflicted");
        expect(conflicted.conflictFiles).toContain("shared.txt");
        expect(conflicted.orchestratorWoken).toBe(true);
        expect(sentTurns[0]?.text).toContain("ask the user");
        expect(sentTurns[0]?.text).toContain('action: "merge_branches"');
        expect(conflicted.workers[0]?.cleanedUp).toBe(false);
        // Conflicting worktree and branch MUST be preserved.
        expect(yield* fs.exists(wtConflict)).toBe(true);
        expect(yield* driver.listLocalBranchNames(repoRoot)).toContain("t3/conflict-worker");

        const aborted = yield* teams.mergeTeamBranches({
          teamId: created.team.id,
          abortInProgressMerge: true,
        });
        expect(aborted.status).toBe("aborted");
        expect(yield* fs.readFileString(path.join(repoRoot, "shared.txt"))).toBe("from main\n");
      }).pipe(
        Effect.provide(makeGitMergeTestLayer({ dbPath, repoRoot, workerBranches, sentTurns })),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "never adds orchestrator to team_members or archives the orchestrator thread on complete",
  () =>
    withTeamDb((dbPath) => {
      const archivedThreads: Array<ThreadId> = [];
      return Effect.gen(function* () {
        const teams = yield* TeamService.TeamService;
        const created = yield* teams.createTeam({
          title: "Protect orchestrator thread",
          goal: "Keep orchestrator visible in sidebar",
          projectId: PROJECT_ID,
          orchestratorThreadId: ORCH_THREAD,
          tasks: [{ id: TeamTaskId.make("T1"), title: "Integration check" }],
        });
        const workerSpawned = yield* teams.spawnMember({
          teamId: created.team.id,
          name: "worker",
          role: "implementation",
          isolation: "shared",
        });
        const workerThreadId = workerSpawned.members.find((m) => m.name === "worker")!.threadId!;

        const claimed = yield* teams.claimTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T1"),
          member: "orchestrator",
          threadId: ORCH_THREAD,
        });
        expect(claimed.members.map((m) => m.name)).toEqual(["worker"]);

        yield* teams.handoffTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T1"),
          member: "orchestrator",
          summary: "Verified",
          callerThreadId: ORCH_THREAD,
        });
        yield* teams.reviewTask({
          teamId: created.team.id,
          taskId: TeamTaskId.make("T1"),
          decision: "accepted",
          reason: "Done",
          decidedBy: "orchestrator",
        });

        const completed = yield* teams.completeTeam(created.team.id);
        expect(completed.team.status).toBe("completed");
        expect(archivedThreads).toEqual([workerThreadId]);

        const deleted = yield* teams.deleteTeam(created.team.id);
        expect(deleted).toEqual({ teamId: created.team.id, deleted: true });
        expect(yield* teams.listTeams()).toEqual([]);
      }).pipe(Effect.provide(makeTestLayer(dbPath, { archivedThreads })));
    }),
);

it.effect("refuses deleting an active team until it is completed or cancelled", () =>
  withTeamDb((dbPath) =>
    Effect.gen(function* () {
      const teams = yield* TeamService.TeamService;
      const created = yield* teams.createTeam({
        title: "Active team",
        goal: "Protect active teams from accidental deletion",
        projectId: PROJECT_ID,
      });
      const err = yield* teams.deleteTeam(created.team.id).pipe(Effect.flip);
      expect(err.category).toBe("state_error");
    }).pipe(Effect.provide(makeTestLayer(dbPath))),
  ),
);
