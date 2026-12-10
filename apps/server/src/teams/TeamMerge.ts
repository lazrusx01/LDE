import {
  CommandId,
  MessageId,
  type TeamDetail,
  type TeamMember,
  type TeamMergePreview,
  type TeamMergeResult,
  type TeamMergeRpcInput,
  type TeamMergeWorkerPreview,
  type TeamMergeWorkerResult,
  type TeamTask,
  type TeamTaskId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import type * as GitWorkflowService from "../git/GitWorkflowService.ts";
import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as ProjectService from "../project/ProjectService.ts";
import type * as TaskFolders from "../workspace/TaskFolders.ts";

export interface TeamMergeErrorFactory<E> {
  readonly fail: (
    category: "not_found" | "invalid_request" | "conflict" | "state_error" | "dispatch_error",
    message: string,
    cause?: unknown,
  ) => E;
}

export interface TeamMergeDeps<E> extends TeamMergeErrorFactory<E> {
  readonly git: GitWorkflowService.GitWorkflowService["Service"] | undefined;
  readonly taskFolders: TaskFolders.TaskFolders["Service"] | undefined;
  readonly fileSystem: FileSystem.FileSystem | undefined;
  readonly threads: ThreadManagementService.ThreadManagementService["Service"];
  readonly projects: ProjectService.ProjectService["Service"];
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly loadDetail: (teamId: TeamDetail["team"]["id"]) => Effect.Effect<TeamDetail, E>;
  readonly insertBoardNote: (input: {
    readonly teamId: TeamDetail["team"]["id"];
    readonly body: string;
  }) => Effect.Effect<void, E>;
  readonly markTeamMerged: (teamId: TeamDetail["team"]["id"]) => Effect.Effect<void, E>;
  readonly notifySubscribers: Effect.Effect<void>;
}

/** Order worktree workers so prerequisite tasks in the DAG merge before dependent tasks. */
function orderWorktreeMembersByTasks(
  members: ReadonlyArray<TeamMember>,
  tasks: ReadonlyArray<TeamTask>,
): ReadonlyArray<TeamMember> {
  const taskMap = new Map<TeamTaskId, TeamTask>(tasks.map((task) => [task.id, task]));
  const rank = new Map<TeamTaskId, number>();
  let nextRank = 0;
  const visit = (taskId: TeamTaskId, trail: Set<TeamTaskId>): number => {
    const existing = rank.get(taskId);
    if (existing !== undefined) return existing;
    if (trail.has(taskId)) return nextRank;
    trail.add(taskId);
    const task = taskMap.get(taskId);
    if (task !== undefined) {
      for (const depId of task.dependsOn) {
        visit(depId, trail);
      }
    }
    const assigned = nextRank;
    nextRank += 1;
    rank.set(taskId, assigned);
    return assigned;
  };
  for (const task of tasks) {
    visit(task.id, new Set());
  }

  const memberRank = new Map<string, number>();
  for (const task of tasks) {
    if (task.assignee === null || task.status === "cancelled") continue;
    const r = rank.get(task.id) ?? Number.MAX_SAFE_INTEGER;
    const prev = memberRank.get(task.assignee);
    if (prev === undefined || r < prev) {
      memberRank.set(task.assignee, r);
    }
  }

  return members
    .map((member, index) => ({ member, index }))
    .filter(({ member }) => member.isolation === "worktree" && member.threadId !== null)
    .toSorted((a, b) => {
      const ra = memberRank.get(a.member.name) ?? Number.MAX_SAFE_INTEGER;
      const rb = memberRank.get(b.member.name) ?? Number.MAX_SAFE_INTEGER;
      return ra !== rb ? ra - rb : a.index - b.index;
    })
    .map(({ member }) => member);
}

export function makeTeamMerge<E>(deps: TeamMergeDeps<E>) {
  const resolveTargetContext = Effect.fn("TeamMerge.resolveTargetContext")(function* (
    detail: TeamDetail,
  ) {
    const project = yield* deps.projects.getById(detail.team.projectId).pipe(
      Effect.mapError((cause) =>
        deps.fail("state_error", `Unable to load project ${detail.team.projectId}.`, cause),
      ),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(deps.fail("not_found", `Project ${detail.team.projectId} was not found.`)),
          onSome: Effect.succeed,
        }),
      ),
    );
    const orchestratorShell =
      detail.team.orchestratorThreadId === null
        ? null
        : yield* deps.threads
            .getThreadShell(detail.team.orchestratorThreadId)
            .pipe(Effect.orElseSucceed(() => null));
    const targetCwd = orchestratorShell?.worktreePath ?? project.workspaceRoot;

    if (deps.git === undefined) {
      return {
        project,
        orchestratorShell,
        targetCwd,
        isRepo: false,
        targetBranch: orchestratorShell?.branch ?? null,
        targetHasRemote: false,
        targetIsDefaultBranch: false,
        targetDirty: false,
        mergeInProgress: false,
        activeConflictFiles: [] as ReadonlyArray<string>,
      };
    }

    const localStatus = yield* deps.git
      .localStatus({ cwd: targetCwd })
      .pipe(Effect.orElseSucceed(() => null));
    if (localStatus === null || !localStatus.isRepo) {
      return {
        project,
        orchestratorShell,
        targetCwd,
        isRepo: false,
        targetBranch: null,
        targetHasRemote: false,
        targetIsDefaultBranch: false,
        targetDirty: false,
        mergeInProgress: false,
        activeConflictFiles: [] as ReadonlyArray<string>,
      };
    }

    const conflictState = yield* deps.git
      .listConflictFiles({ cwd: targetCwd })
      .pipe(Effect.orElseSucceed(() => ({ mergeInProgress: false, conflictFiles: [] as const })));
    const currentBranch =
      localStatus.refName ??
      (yield* deps.git.currentBranch(targetCwd).pipe(Effect.orElseSucceed(() => null))) ??
      orchestratorShell?.branch ??
      null;

    return {
      project,
      orchestratorShell,
      targetCwd,
      isRepo: true,
      targetBranch: currentBranch,
      targetHasRemote: localStatus.hasPrimaryRemote,
      targetIsDefaultBranch: localStatus.isDefaultRef,
      targetDirty: localStatus.hasWorkingTreeChanges && !conflictState.mergeInProgress,
      mergeInProgress: conflictState.mergeInProgress,
      activeConflictFiles: conflictState.conflictFiles,
    };
  });

  const localBranchExists = (cwd: string, branch: string) =>
    deps.git === undefined
      ? Effect.succeed(false)
      : deps.git
          .hasCommit({ cwd, refName: `refs/heads/${branch}` })
          .pipe(Effect.orElseSucceed(() => false));

  const previewMerge = Effect.fn("TeamMerge.previewMerge")(function* (
    teamId: TeamDetail["team"]["id"],
  ): Effect.fn.Return<TeamMergePreview, E> {
    const detail = yield* deps.loadDetail(teamId);
    const ctx = yield* resolveTargetContext(detail);
    const orderedMembers = orderWorktreeMembersByTasks(detail.members, detail.tasks);

    if (deps.git === undefined || !ctx.isRepo) {
      return {
        teamId,
        targetBranch: ctx.targetBranch,
        targetCwd: ctx.targetCwd,
        targetDirty: false,
        targetHasRemote: false,
        targetIsDefaultBranch: false,
        mergeInProgress: false,
        activeConflictFiles: [],
        workers: [],
      };
    }

    const git = deps.git;
    const workers: Array<TeamMergeWorkerPreview> = [];
    const seenBranches = new Set<string>();

    for (const member of orderedMembers) {
      if (member.threadId === null) continue;
      const shell = yield* deps.threads
        .getThreadShell(member.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const branch = shell?.branch ?? null;
      const worktreePath = shell?.worktreePath ?? null;

      if (branch === null) {
        workers.push({
          member: member.name,
          branch: null,
          worktreePath,
          aheadCount: 0,
          dirtyFileCount: 0,
          wouldConflict: false,
          conflictFiles: [],
          status: worktreePath === null ? "cleaned" : "missing",
          detail: "No worker branch recorded.",
        });
        continue;
      }

      if (seenBranches.has(branch) || branch === ctx.targetBranch) {
        continue;
      }
      seenBranches.add(branch);

      const exists = yield* localBranchExists(ctx.project.workspaceRoot, branch);
      const worktreeExists =
        worktreePath !== null &&
        deps.fileSystem !== undefined &&
        (yield* deps.fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));

      if (!exists) {
        workers.push({
          member: member.name,
          branch,
          worktreePath,
          aheadCount: 0,
          dirtyFileCount: 0,
          wouldConflict: false,
          conflictFiles: [],
          status: worktreeExists ? "missing" : "cleaned",
          detail: worktreeExists ? "Branch missing locally." : "Already cleaned up.",
        });
        continue;
      }

      let dirtyFileCount = 0;
      if (worktreeExists && worktreePath !== null) {
        const workerStatus = yield* git
          .localStatus({ cwd: worktreePath })
          .pipe(Effect.orElseSucceed(() => null));
        dirtyFileCount = workerStatus?.workingTree.files.length ?? 0;
      }

      const alreadyAncestor =
        ctx.targetBranch !== null
          ? yield* git
              .isAncestor({
                cwd: ctx.targetCwd,
                ancestorRef: branch,
                descendantRef: ctx.targetBranch,
              })
              .pipe(Effect.orElseSucceed(() => false))
          : false;

      const aheadCount =
        ctx.targetBranch !== null
          ? yield* git
              .aheadCommitCount({
                cwd: ctx.targetCwd,
                baseRef: ctx.targetBranch,
                headRef: branch,
              })
              .pipe(Effect.orElseSucceed(() => 0))
          : 0;

      const changedFiles =
        ctx.targetBranch !== null && aheadCount > 0
          ? yield* git
              .changedFilesBetweenRefs({
                cwd: ctx.targetCwd,
                baseRef: ctx.targetBranch,
                headRef: branch,
              })
              .pipe(Effect.orElseSucceed(() => [] as const))
          : ([] as const);

      const conflictCheck =
        ctx.targetBranch !== null && aheadCount > 0 && !alreadyAncestor
          ? yield* git
              .checkMergeConflicts({
                cwd: ctx.targetCwd,
                targetRef: ctx.targetBranch,
                sourceRef: branch,
              })
              .pipe(
                Effect.orElseSucceed(() => ({
                  supported: false,
                  conflicted: false,
                  conflictFiles: [] as const,
                })),
              )
          : { supported: true, conflicted: false, conflictFiles: [] as const };

      let status: TeamMergeWorkerPreview["status"];
      if (dirtyFileCount > 0) {
        status = "dirty";
      } else if (alreadyAncestor && aheadCount === 0) {
        status = "already_merged";
      } else if (aheadCount === 0) {
        status = "no_changes";
      } else if (conflictCheck.conflicted) {
        status = "conflict";
      } else {
        status = "ready";
      }

      workers.push({
        member: member.name,
        branch,
        worktreePath,
        aheadCount,
        dirtyFileCount,
        wouldConflict: conflictCheck.conflicted,
        conflictFiles: [...conflictCheck.conflictFiles],
        changedFiles: [...changedFiles],
        status,
        detail: null,
      });
    }

    return {
      teamId,
      targetBranch: ctx.targetBranch,
      targetCwd: ctx.targetCwd,
      targetDirty: ctx.targetDirty,
      targetHasRemote: ctx.targetHasRemote,
      targetIsDefaultBranch: ctx.targetIsDefaultBranch,
      mergeInProgress: ctx.mergeInProgress,
      activeConflictFiles: [...ctx.activeConflictFiles],
      workers,
    };
  });

  /**
   * Remove a worker worktree and delete its local branch ONLY after confirming its commits are
   * safely reachable from targetBranch and the worktree itself has no uncommitted edits.
   */
  const cleanupMergedWorkerSafely = Effect.fn("TeamMerge.cleanupMergedWorkerSafely")(
    function* (input: {
      readonly git: GitWorkflowService.GitWorkflowService["Service"];
      readonly projectRoot: string;
      readonly targetCwd: string;
      readonly targetBranch: string;
      readonly member: TeamMember;
      readonly branch: string;
      readonly worktreePath: string | null;
    }) {
      const mergedIntoTarget = yield* input.git
        .isAncestor({
          cwd: input.targetCwd,
          ancestorRef: input.branch,
          descendantRef: input.targetBranch,
        })
        .pipe(Effect.orElseSucceed(() => false));
      if (!mergedIntoTarget) {
        return false;
      }

      if (input.worktreePath !== null) {
        const exists =
          deps.fileSystem !== undefined &&
          (yield* deps.fileSystem
            .exists(input.worktreePath)
            .pipe(Effect.orElseSucceed(() => false)));
        if (exists) {
          const local = yield* input.git
            .localStatus({ cwd: input.worktreePath })
            .pipe(Effect.orElseSucceed(() => null));
          if (local === null || local.hasWorkingTreeChanges) {
            return false;
          }
          const removedByTaskFolders =
            deps.taskFolders === undefined
              ? false
              : yield* deps.taskFolders
                  .removeIfTaskFolder({
                    path: input.worktreePath,
                    force: false,
                    projectCommands: "permitted",
                  })
                  .pipe(Effect.orElseSucceed(() => false));
          if (!removedByTaskFolders) {
            yield* input.git
              .removeWorktree({
                cwd: input.projectRoot,
                path: input.worktreePath,
                force: false,
              })
              .pipe(Effect.ignore);
          }
        }
      }

      yield* input.git.pruneWorktrees({ cwd: input.projectRoot }).pipe(Effect.ignore);

      const branchDeleted = yield* input.git
        .deleteLocalBranch({
          cwd: input.projectRoot,
          refName: input.branch,
          force: false,
        })
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );

      if (branchDeleted && input.member.threadId !== null && input.worktreePath !== null) {
        yield* deps.threads
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make(`team:cleanup:${yield* deps.random.uuidV4()}`),
            threadId: input.member.threadId,
            worktreePath: null,
            expectedWorktreePath: input.worktreePath,
            branch: null,
          })
          .pipe(Effect.ignore);
      }

      return branchDeleted;
    },
  );

  const wakeOrchestratorForConflict = Effect.fn("TeamMerge.wakeOrchestratorForConflict")(
    function* (input: {
      readonly detail: TeamDetail;
      readonly targetCwd: string;
      readonly targetBranch: string;
      readonly conflictFiles: ReadonlyArray<string>;
      readonly conflictingBranch: string | null;
      readonly conflictingMember: string | null;
      readonly commitDirtyWorkers: boolean;
      readonly cleanupBranches: boolean;
      readonly createPullRequest: boolean;
    }) {
      if (input.detail.team.orchestratorThreadId === null) {
        return false;
      }
      const orchestratorShell = yield* deps.threads
        .getThreadShell(input.detail.team.orchestratorThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (orchestratorShell === null) {
        return false;
      }
      if (orchestratorShell.archivedAt != null) {
        yield* deps.threads
          .dispatch({
            type: "thread.unarchive",
            commandId: CommandId.make(`team:unarchive-conflict:${yield* deps.random.uuidV4()}`),
            threadId: input.detail.team.orchestratorThreadId,
          })
          .pipe(Effect.ignore);
      }
      const handoffs = input.detail.tasks
        .filter((task) => task.handoffSummary !== null)
        .map(
          (task) =>
            `- ${task.id} (${task.title}, @${task.assignee ?? "unassigned"}): ${task.handoffSummary}`,
        )
        .join("\n");
      const filesText =
        input.conflictFiles.length > 0
          ? input.conflictFiles.map((file) => `- ${file}`).join("\n")
          : "- Run `git status` in the target checkout to inspect unmerged paths.";
      const sourceLabel =
        input.conflictingMember !== null && input.conflictingBranch !== null
          ? `worker "${input.conflictingMember}" (${input.conflictingBranch})`
          : "a worker branch";
      const prompt = [
        `Team "${input.detail.team.title}" (${input.detail.team.id}) hit a merge conflict while merging ${sourceLabel} into "${input.targetBranch}" in ${input.targetCwd}.`,
        "",
        "Conflicted files:",
        filesText,
        ...(handoffs.length > 0 ? ["", "Accepted worker handoff summaries:", handoffs] : []),
        "",
        "Please resolve the conflicts cleanly in the target checkout while preserving both tasks' intent:",
        `1. Inspect the conflict markers in ${input.targetCwd} and resolve each file carefully.`,
        "2. If the conflict involves an ambiguous product, UX, or behavior choice where both sides cannot obviously be preserved together, ask the user (using `request_user_input` if available, or by asking a concise question and waiting) before committing.",
        "3. Run the relevant build/lint/tests to confirm everything works together.",
        "4. Stage the resolved files (`git add`) and complete the merge commit (`git commit --no-edit`).",
        `5. Once committed, call \`lde_team\` ({ action: "merge_branches", teamId: "${input.detail.team.id}", commitDirtyWorkers: ${input.commitDirtyWorkers}, cleanupBranches: ${input.cleanupBranches}, createPullRequest: ${input.createPullRequest} }) to finish merging any remaining worker branches and clean up merged branches/worktrees (if another branch conflicts, resolve that too and call \`merge_branches\` again).`,
      ].join("\n");

      const sent = yield* deps.threads
        .sendToThread({
          projectId: input.detail.team.projectId,
          commandId: CommandId.make(`team:resolve-conflict:${yield* deps.random.uuidV4()}`),
          threadId: input.detail.team.orchestratorThreadId,
          messageId: MessageId.make(`team:resolve-conflict-msg:${yield* deps.random.uuidV4()}`),
          text: prompt,
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      return sent;
    },
  );

  const createPullRequestForTarget = Effect.fn("TeamMerge.createPullRequestForTarget")(
    function* (input: {
      readonly git: GitWorkflowService.GitWorkflowService["Service"];
      readonly detail: TeamDetail;
      readonly targetCwd: string;
      readonly targetBranch: string;
      readonly title?: string | undefined;
      readonly body?: string | undefined;
    }) {
      const title = input.title?.trim() || input.detail.team.title;
      const body = input.body?.trim() || input.detail.team.goal;
      const stackedResult = yield* input.git
        .runStackedAction({
          actionId: `team-pr:${yield* deps.random.uuidV4()}`,
          cwd: input.targetCwd,
          action: "create_pr",
          expectedBranch: input.targetBranch,
          commitMessage: `${title}\n\n${body}`,
          ...(input.detail.team.orchestratorThreadId === null
            ? {}
            : { threadId: input.detail.team.orchestratorThreadId }),
          projectId: input.detail.team.projectId,
        })
        .pipe(
          Effect.map((result) => ({ ok: true as const, result })),
          Effect.catch((error) =>
            Effect.succeed({
              ok: false as const,
              error: error instanceof Error ? error.message : String(error),
            }),
          ),
        );

      if (!stackedResult.ok) {
        return { url: null, number: null, error: stackedResult.error };
      }
      return {
        url: stackedResult.result.pr.url ?? null,
        number: stackedResult.result.pr.number ?? null,
        error: null,
      };
    },
  );

  const mergeTeamBranches = Effect.fn("TeamMerge.mergeTeamBranches")(function* (
    input: TeamMergeRpcInput,
  ): Effect.fn.Return<TeamMergeResult, E> {
    const initialDetail = yield* deps.loadDetail(input.teamId);
    const ctx = yield* resolveTargetContext(initialDetail);

    if (deps.git === undefined || !ctx.isRepo) {
      return yield* Effect.fail(
        deps.fail(
          "state_error",
          "Cannot merge team branches because this project is not a Git repository.",
        ),
      );
    }
    if (ctx.targetBranch === null) {
      return yield* Effect.fail(
        deps.fail(
          "state_error",
          "Target checkout is on a detached HEAD. Check out a branch before merging worker branches.",
        ),
      );
    }
    const git = deps.git;
    const targetBranch = ctx.targetBranch;

    if (input.abortInProgressMerge) {
      yield* git
        .abortMerge({ cwd: ctx.targetCwd })
        .pipe(
          Effect.mapError((cause) =>
            deps.fail("conflict", "Failed to abort the in-progress merge.", cause),
          ),
        );
      yield* deps.insertBoardNote({
        teamId: input.teamId,
        body: `Aborted in-progress merge on ${targetBranch}. Worker branches were preserved.`,
      });
      yield* deps.notifySubscribers;
      return {
        teamId: input.teamId,
        status: "aborted",
        targetBranch,
        workers: [],
        conflictFiles: [],
        orchestratorWoken: false,
        pullRequestUrl: null,
        pullRequestNumber: null,
        pullRequestError: null,
        detail: yield* deps.loadDetail(input.teamId),
      };
    }

    const shouldCommitDirty = input.commitDirtyWorkers !== false;
    const shouldCleanup = input.cleanupBranches !== false;
    const shouldCreatePullRequest = input.createPullRequest === true;

    if (ctx.mergeInProgress) {
      if (ctx.activeConflictFiles.length > 0) {
        const woken = input.askOrchestratorToResolve
          ? yield* wakeOrchestratorForConflict({
              detail: initialDetail,
              targetCwd: ctx.targetCwd,
              targetBranch,
              conflictFiles: ctx.activeConflictFiles,
              conflictingBranch: null,
              conflictingMember: null,
              commitDirtyWorkers: shouldCommitDirty,
              cleanupBranches: shouldCleanup,
              createPullRequest: shouldCreatePullRequest,
            })
          : false;
        return {
          teamId: input.teamId,
          status: "conflicted",
          targetBranch,
          workers: [],
          conflictFiles: [...ctx.activeConflictFiles],
          orchestratorWoken: woken,
          pullRequestUrl: null,
          pullRequestNumber: null,
          pullRequestError: null,
          detail: initialDetail,
        };
      }
      // Conflicts were manually resolved & staged; commit the paused merge before continuing.
      yield* git
        .continueMergeCommit({ cwd: ctx.targetCwd })
        .pipe(
          Effect.mapError((cause) =>
            deps.fail("conflict", "Failed to finish committing the resolved merge.", cause),
          ),
        );
    } else if (ctx.targetDirty) {
      return yield* Effect.fail(
        deps.fail(
          "conflict",
          `Target branch "${targetBranch}" has uncommitted changes. Commit or stash them before merging worker branches.`,
        ),
      );
    }

    const orderedMembers = orderWorktreeMembersByTasks(initialDetail.members, initialDetail.tasks);

    const results: Array<TeamMergeWorkerResult> = [];
    const seenBranches = new Set<string>();
    let activeConflict: {
      readonly member: string;
      readonly branch: string;
      readonly conflictFiles: ReadonlyArray<string>;
    } | null = null;

    for (const member of orderedMembers) {
      if (member.threadId === null) continue;
      const shell = yield* deps.threads
        .getThreadShell(member.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const branch = shell?.branch ?? null;
      const worktreePath = shell?.worktreePath ?? null;

      if (branch === null || seenBranches.has(branch) || branch === targetBranch) {
        continue;
      }
      seenBranches.add(branch);

      if (activeConflict !== null) {
        results.push({
          member: member.name,
          branch,
          status: "skipped",
          cleanedUp: false,
          conflictFiles: [],
          detail: `Waiting for conflict on ${activeConflict.branch} to be resolved.`,
        });
        continue;
      }

      const branchExists = yield* localBranchExists(ctx.project.workspaceRoot, branch);
      if (!branchExists) {
        results.push({
          member: member.name,
          branch,
          status: "skipped",
          cleanedUp: true,
          conflictFiles: [],
          detail: "Worker branch already removed.",
        });
        continue;
      }

      const worktreeExists =
        worktreePath !== null &&
        deps.fileSystem !== undefined &&
        (yield* deps.fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));

      if (worktreeExists && worktreePath !== null) {
        const workerStatus = yield* git
          .localStatus({ cwd: worktreePath })
          .pipe(Effect.orElseSucceed(() => null));
        if (workerStatus?.hasWorkingTreeChanges) {
          if (!shouldCommitDirty) {
            results.push({
              member: member.name,
              branch,
              status: "error",
              cleanedUp: false,
              conflictFiles: [],
              detail: "Worker worktree has uncommitted changes.",
            });
            continue;
          }
          const commitErr = yield* git
            .commitAllChanges({
              cwd: worktreePath,
              message: `chore(team): save changes from ${member.name}`,
            })
            .pipe(
              Effect.as(null as string | null),
              Effect.catch((cause) => Effect.succeed(cause.message)),
            );
          if (commitErr !== null) {
            results.push({
              member: member.name,
              branch,
              status: "error",
              cleanedUp: false,
              conflictFiles: [],
              detail: commitErr,
            });
            continue;
          }
        }
      }

      const alreadyAncestor = yield* git
        .isAncestor({
          cwd: ctx.targetCwd,
          ancestorRef: branch,
          descendantRef: targetBranch,
        })
        .pipe(Effect.orElseSucceed(() => false));
      const aheadCount = yield* git
        .aheadCommitCount({
          cwd: ctx.targetCwd,
          baseRef: targetBranch,
          headRef: branch,
        })
        .pipe(Effect.orElseSucceed(() => 0));

      let mergeStatus: TeamMergeWorkerResult["status"];
      let detailMsg: string | null = null;

      if (alreadyAncestor && aheadCount === 0) {
        mergeStatus = "already_merged";
      } else if (aheadCount === 0) {
        mergeStatus = "no_changes";
      } else {
        const mergeOutcome = yield* git
          .mergeBranch({
            cwd: ctx.targetCwd,
            branch,
            message: `Merge team worker ${member.name} (${branch}) into ${targetBranch}`,
          })
          .pipe(
            Effect.map((ok) => ({ ok: true as const, value: ok })),
            Effect.catch((cause) => Effect.succeed({ ok: false as const, error: cause.message })),
          );

        if (!mergeOutcome.ok) {
          results.push({
            member: member.name,
            branch,
            status: "error",
            cleanedUp: false,
            conflictFiles: [],
            detail: mergeOutcome.error,
          });
          continue;
        }
        if (mergeOutcome.value.status === "conflicted") {
          activeConflict = {
            member: member.name,
            branch,
            conflictFiles: mergeOutcome.value.conflictFiles,
          };
          results.push({
            member: member.name,
            branch,
            status: "conflicted",
            cleanedUp: false,
            conflictFiles: [...mergeOutcome.value.conflictFiles],
            detail: `Merge conflict while merging ${branch} into ${targetBranch}.`,
          });
          continue;
        }
        mergeStatus = "merged";
      }

      const cleanedUp = shouldCleanup
        ? yield* cleanupMergedWorkerSafely({
            git,
            projectRoot: ctx.project.workspaceRoot,
            targetCwd: ctx.targetCwd,
            targetBranch,
            member,
            branch,
            worktreePath,
          })
        : false;

      results.push({
        member: member.name,
        branch,
        status: mergeStatus,
        cleanedUp,
        conflictFiles: [],
        detail: detailMsg,
      });
    }

    if (activeConflict !== null) {
      const woken = input.askOrchestratorToResolve
        ? yield* wakeOrchestratorForConflict({
            detail: initialDetail,
            targetCwd: ctx.targetCwd,
            targetBranch,
            conflictFiles: activeConflict.conflictFiles,
            conflictingBranch: activeConflict.branch,
            conflictingMember: activeConflict.member,
            commitDirtyWorkers: shouldCommitDirty,
            cleanupBranches: shouldCleanup,
            createPullRequest: shouldCreatePullRequest,
          })
        : false;
      yield* deps.insertBoardNote({
        teamId: input.teamId,
        body: `Merge paused on ${targetBranch}: conflict merging @${activeConflict.member} (${activeConflict.branch})${activeConflict.conflictFiles.length > 0 ? ` in ${activeConflict.conflictFiles.join(", ")}` : ""}.`,
      });
      yield* deps.notifySubscribers;
      return {
        teamId: input.teamId,
        status: "conflicted",
        targetBranch,
        workers: results,
        conflictFiles: [...activeConflict.conflictFiles],
        orchestratorWoken: woken,
        pullRequestUrl: null,
        pullRequestNumber: null,
        pullRequestError: null,
        detail: yield* deps.loadDetail(input.teamId),
      };
    }

    const mergedWorkers = results.filter((entry) => entry.status === "merged");
    const cleanedCount = results.filter((entry) => entry.cleanedUp).length;
    const anyChangesMerged = mergedWorkers.length > 0;
    const hasWorkerFailures = results.some((entry) => entry.status === "error");

    if (!hasWorkerFailures) {
      yield* deps.markTeamMerged(input.teamId);
    }

    let prUrl: string | null = null;
    let prNumber: number | null = null;
    let prError: string | null = null;
    if (input.createPullRequest === true) {
      const prResult = yield* createPullRequestForTarget({
        git,
        detail: initialDetail,
        targetCwd: ctx.targetCwd,
        targetBranch,
        title: input.pullRequestTitle,
        body: input.pullRequestBody,
      });
      prUrl = prResult.url;
      prNumber = prResult.number;
      prError = prResult.error;
    }

    if (anyChangesMerged || cleanedCount > 0 || prUrl !== null) {
      const parts: Array<string> = [];
      if (mergedWorkers.length > 0) {
        parts.push(
          `Merged ${mergedWorkers.map((w) => `@${w.member}`).join(", ")} into ${targetBranch}`,
        );
      }
      if (cleanedCount > 0) {
        parts.push(`cleaned up ${cleanedCount} worker branch${cleanedCount === 1 ? "" : "es"}`);
      }
      if (prUrl !== null) {
        parts.push(`opened PR ${prUrl}`);
      }
      yield* deps.insertBoardNote({
        teamId: input.teamId,
        body: `${parts.join("; ")}.`,
      });
    }
    if (anyChangesMerged || cleanedCount > 0 || prUrl !== null || !hasWorkerFailures) {
      yield* deps.notifySubscribers;
    }

    return {
      teamId: input.teamId,
      status: anyChangesMerged ? "merged" : "no_changes",
      targetBranch,
      workers: results,
      conflictFiles: [],
      orchestratorWoken: false,
      pullRequestUrl: prUrl,
      pullRequestNumber: prNumber,
      pullRequestError: prError,
      detail: yield* deps.loadDetail(input.teamId),
    };
  });

  return {
    previewMerge,
    mergeTeamBranches,
  };
}
