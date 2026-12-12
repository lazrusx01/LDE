import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";

import {
  GitManagerError,
  GitCommandError,
  type VcsSwitchRefInput,
  type VcsSwitchRefResult,
  type VcsCreateRefInput,
  type VcsCreateRefResult,
  type VcsCreateWorktreeInput,
  type VcsCreateWorktreeResult,
  type VcsListRefsInput,
  type VcsListRefsResult,
  type GitManagerServiceError,
  type VcsError,
  type GitPreparePullRequestThreadInput,
  type GitPreparePullRequestThreadResult,
  type GitPullRequestRefInput,
  type VcsPullResult,
  type VcsRemoveWorktreeInput,
  type GitResolvePullRequestResult,
  type GitRunStackedActionInput,
  type GitRunStackedActionResult,
  type VcsStatusInput,
  type VcsStatusLocalResult,
  type VcsStatusRemoteResult,
  type VcsStatusResult,
} from "@t3tools/contracts";

import { trimAsciiWhitespace } from "@t3tools/contracts";
import * as GitManager from "./GitManager.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import { withWorkspaceLease } from "../workspace/workspaceLease.ts";

export class GitWorkflowService extends Context.Service<
  GitWorkflowService,
  {
    readonly repositoryRoot: (cwd: string) => Effect.Effect<string | null, GitManagerServiceError>;
    readonly hasCommit: (input: {
      readonly cwd: string;
      readonly refName: string;
    }) => Effect.Effect<boolean, GitCommandError>;
    readonly hasRefNamed: (input: {
      readonly cwd: string;
      readonly refName: string;
    }) => Effect.Effect<boolean, GitCommandError>;
    readonly status: (
      input: VcsStatusInput,
    ) => Effect.Effect<VcsStatusResult, GitManagerServiceError>;
    readonly localStatus: (
      input: VcsStatusInput,
      options?: GitManager.GitLocalStatusOptions,
    ) => Effect.Effect<VcsStatusLocalResult, GitManagerServiceError>;
    readonly currentBranch: (cwd: string) => Effect.Effect<string | null, GitManagerServiceError>;
    readonly upstreamDivergence: (cwd: string) => Effect.Effect<
      {
        readonly refName: string;
        readonly aheadCount: number;
        readonly behindCount: number;
        readonly details: GitVcsDriver.GitRemoteStatusDetails;
      } | null,
      GitManagerServiceError
    >;
    readonly remoteStatus: (
      input: VcsStatusInput,
      options?: GitManager.GitRemoteStatusOptions,
    ) => Effect.Effect<VcsStatusRemoteResult | null, GitManagerServiceError>;
    readonly invalidateLocalStatus: (cwd: string) => Effect.Effect<void, never>;
    readonly invalidateRemoteStatus: (cwd: string) => Effect.Effect<void, never>;
    readonly readStatusRefreshRefs: GitVcsDriver.GitVcsDriver["Service"]["readStatusRefreshRefs"];
    readonly readStatusPoll: GitVcsDriver.GitVcsDriver["Service"]["readStatusPoll"];
    readonly readRefSnapshot: GitVcsDriver.GitVcsDriver["Service"]["readRefSnapshot"];
    readonly invalidateStatus: (cwd: string) => Effect.Effect<void, never>;
    /** The checkout's own HEAD file, inside a linked worktree's admin directory when there is one. */
    readonly headPath: (cwd: string) => Effect.Effect<string | null, never>;
    readonly pullCurrentBranch: (cwd: string) => Effect.Effect<VcsPullResult, GitCommandError>;
    readonly runStackedAction: (
      input: GitRunStackedActionInput,
      options?: GitManager.GitRunStackedActionOptions,
    ) => Effect.Effect<GitRunStackedActionResult, GitManagerServiceError>;
    readonly resolvePullRequest: (
      input: GitPullRequestRefInput,
    ) => Effect.Effect<GitResolvePullRequestResult, GitManagerServiceError>;
    readonly preparePullRequestThread: (
      input: GitPreparePullRequestThreadInput,
    ) => Effect.Effect<GitPreparePullRequestThreadResult, GitManagerServiceError>;
    readonly listRefs: (
      input: VcsListRefsInput,
    ) => Effect.Effect<VcsListRefsResult, GitCommandError>;
    readonly createWorktree: (
      input: VcsCreateWorktreeInput,
      options?: GitVcsDriver.CreateWorktreeOptions,
    ) => Effect.Effect<VcsCreateWorktreeResult, GitCommandError>;
    readonly updateWorktreeSubmodules: (input: {
      readonly cwd: string;
      readonly worktreePath: string;
    }) => Effect.Effect<void, GitCommandError>;
    readonly listLocalBranchNames: (cwd: string) => Effect.Effect<string[], GitCommandError>;
    readonly fetchRemote: (input: {
      readonly cwd: string;
      readonly remoteName: string;
      readonly refName?: string;
    }) => Effect.Effect<void, GitCommandError>;
    readonly remoteExists: (input: {
      readonly cwd: string;
      readonly remoteName: string;
    }) => Effect.Effect<boolean, GitCommandError>;
    readonly remoteBranchExists: (input: {
      readonly cwd: string;
      readonly remoteName: string;
      readonly refName: string;
    }) => Effect.Effect<boolean, GitCommandError>;
    readonly resolvePrimaryRemoteName: (cwd: string) => Effect.Effect<string, GitCommandError>;
    readonly resolvePublishedBranchRef: (
      cwd: string,
      branch: string,
    ) => Effect.Effect<string | null, GitCommandError>;
    readonly resolveRemoteTrackingCommit: (input: {
      readonly cwd: string;
      readonly refName: string;
      readonly fallbackRemoteName: string;
    }) => Effect.Effect<
      { readonly commitSha: string; readonly remoteRefName: string },
      GitCommandError
    >;
    readonly resolveWorktreeBaseRemote: GitVcsDriver.GitVcsDriver["Service"]["resolveWorktreeBaseRemote"];
    readonly fetchWorktreeBaseCommit: (input: {
      readonly cwd: string;
      readonly refName: string;
      readonly remote?: GitVcsDriver.GitWorktreeBaseRemote;
    }) => Effect.Effect<
      { readonly commitSha: string; readonly remoteRefName: string } | null,
      GitCommandError
    >;
    readonly resolveDefaultBranchName: (
      cwd: string,
      remoteName: string,
    ) => Effect.Effect<string | null, GitCommandError>;
    readonly removeWorktree: (
      input: VcsRemoveWorktreeInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly pruneWorktrees: (input: {
      readonly cwd: string;
    }) => Effect.Effect<void, GitCommandError>;
    readonly deleteLocalBranch: (
      input: GitVcsDriver.GitDeleteLocalBranchInput,
    ) => Effect.Effect<void, GitCommandError>;
    readonly createRef: (
      input: VcsCreateRefInput,
    ) => Effect.Effect<VcsCreateRefResult, GitCommandError>;
    readonly switchRef: (
      input: VcsSwitchRefInput,
    ) => Effect.Effect<VcsSwitchRefResult, GitCommandError>;
    readonly renameBranch: (input: {
      readonly exactName?: boolean;
      readonly cwd: string;
      readonly oldBranch: string;
      readonly newBranch: string;
    }) => Effect.Effect<{ readonly branch: string }, GitManagerServiceError>;
    readonly aheadCommitCount: (input: {
      readonly cwd: string;
      readonly baseRef: string;
      readonly headRef: string;
    }) => Effect.Effect<number, GitCommandError>;
    readonly changedFilesBetweenRefs: (input: {
      readonly cwd: string;
      readonly baseRef: string;
      readonly headRef: string;
    }) => Effect.Effect<ReadonlyArray<string>, GitCommandError>;
    readonly isAncestor: (input: {
      readonly cwd: string;
      readonly ancestorRef: string;
      readonly descendantRef: string;
    }) => Effect.Effect<boolean, GitCommandError>;
    readonly checkMergeConflicts: (input: {
      readonly cwd: string;
      readonly targetRef: string;
      readonly sourceRef: string;
    }) => Effect.Effect<
      {
        readonly supported: boolean;
        readonly conflicted: boolean;
        readonly conflictFiles: ReadonlyArray<string>;
      },
      GitCommandError
    >;
    readonly listConflictFiles: (input: {
      readonly cwd: string;
    }) => Effect.Effect<
      { readonly mergeInProgress: boolean; readonly conflictFiles: ReadonlyArray<string> },
      GitCommandError
    >;
    readonly commitAllChanges: (input: {
      readonly cwd: string;
      readonly message: string;
    }) => Effect.Effect<{ readonly committed: boolean }, GitCommandError>;
    readonly mergeBranch: (input: {
      readonly cwd: string;
      readonly branch: string;
      readonly message: string;
    }) => Effect.Effect<
      { readonly status: "merged" | "conflicted"; readonly conflictFiles: ReadonlyArray<string> },
      GitCommandError
    >;
    readonly continueMergeCommit: (input: {
      readonly cwd: string;
      readonly message?: string;
    }) => Effect.Effect<{ readonly committed: boolean }, GitCommandError>;
    readonly abortMerge: (input: { readonly cwd: string }) => Effect.Effect<void, GitCommandError>;
  }
>()("lde/git/GitWorkflowService") {}

function nonRepositoryLocalStatus(): VcsStatusLocalResult {
  return {
    isRepo: false,
    hasPrimaryRemote: false,
    isDefaultRef: false,
    refName: null,
    hasWorkingTreeChanges: false,
    workingTree: {
      files: [],
      insertions: 0,
      deletions: 0,
    },
  };
}

function nonRepositoryStatus(): VcsStatusResult {
  return {
    ...nonRepositoryLocalStatus(),
    hasUpstream: false,
    aheadCount: 0,
    behindCount: 0,
    aheadOfDefaultCount: 0,
    pr: null,
  };
}

function nonRepositoryListRefs(): VcsListRefsResult {
  return {
    refs: [],
    isRepo: false,
    hasPrimaryRemote: false,
    nextCursor: null,
    totalCount: 0,
  };
}

const detectionDetail = (cause: VcsError, fallback: string) =>
  cause._tag === "VcsRepositoryDetectionError" ? cause.detail : fallback;

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* VcsDriverRegistry.VcsDriverRegistry;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const gitManager = yield* GitManager.GitManager;
  const fileSystem = yield* FileSystem.FileSystem;

  // Nested projects and path aliases must share the checkout's branch-mutation lease.
  const withCheckoutLease = <A, E, R>(rootPath: string, effect: Effect.Effect<A, E, R>) =>
    fileSystem.realPath(rootPath).pipe(
      Effect.orElseSucceed(() => rootPath),
      Effect.flatMap((cwd) => withWorkspaceLease(cwd, effect)),
    );

  const ensureGit = Effect.fn("GitWorkflowService.ensureGit")(function* (
    operation: string,
    cwd: string,
  ) {
    const handle = yield* registry.resolve({ cwd }).pipe(
      Effect.mapError(
        (cause) =>
          new GitManagerError({
            operation,
            cwd,
            detail: detectionDetail(
              cause,
              "Failed to resolve the VCS driver for this Git workflow.",
            ),
            cause,
          }),
      ),
    );
    return handle;
  });

  const ensureGitCommand = Effect.fn("GitWorkflowService.ensureGitCommand")(function* (
    operation: string,
    cwd: string,
  ) {
    const handle = yield* registry.resolve({ cwd }).pipe(
      Effect.mapError(
        (cause) =>
          new GitCommandError({
            operation,
            command: "vcs-route",
            cwd,
            detail: detectionDetail(
              cause,
              "Failed to resolve the VCS driver for this Git command.",
            ),
            cause,
          }),
      ),
    );
    return handle;
  });

  const detectGitRepositoryForStatus = Effect.fn("GitWorkflowService.detectGitRepositoryForStatus")(
    function* (operation: string, cwd: string) {
      const handle = yield* registry.detect({ cwd }).pipe(
        Effect.mapError(
          (cause) =>
            new GitManagerError({
              operation,
              cwd,
              detail: "Failed to detect a VCS repository for this Git workflow.",
              cause,
            }),
        ),
      );
      if (!handle) {
        return false;
      }
      return true;
    },
  );

  const detectGitRepositoryForCommand = Effect.fn(
    "GitWorkflowService.detectGitRepositoryForCommand",
  )(function* (operation: string, cwd: string) {
    const handle = yield* registry.detect({ cwd }).pipe(
      Effect.mapError(
        (cause) =>
          new GitCommandError({
            operation,
            command: "vcs-route",
            cwd,
            detail: "Failed to detect a VCS repository for this Git command.",
            cause,
          }),
      ),
    );
    if (!handle) {
      return false;
    }
    return true;
  });

  const routeGitManager =
    <Input extends { readonly cwd: string }, Output>(
      operation: string,
      run: (input: Input) => Effect.Effect<Output, GitManagerServiceError>,
    ) =>
    (input: Input) =>
      ensureGit(operation, input.cwd).pipe(Effect.andThen(run(input)));

  return GitWorkflowService.of({
    repositoryRoot: Effect.fn("GitWorkflowService.repositoryRoot")(function (cwd) {
      return registry.detect({ cwd }).pipe(
        Effect.map((handle) => (handle?.kind === "git" ? handle.repository.rootPath : null)),
        Effect.mapError(
          (cause) =>
            new GitManagerError({
              operation: "GitWorkflowService.repositoryRoot",
              cwd,
              detail: "Failed to detect a VCS repository for this Git workflow.",
              cause,
            }),
        ),
      );
    }),
    hasCommit: Effect.fn("GitWorkflowService.hasCommit")(function (input) {
      return ensureGitCommand("GitWorkflowService.hasCommit", input.cwd).pipe(
        Effect.andThen(
          git.execute({
            operation: "GitWorkflowService.hasCommit",
            cwd: input.cwd,
            args: ["rev-parse", "--verify", `${input.refName}^{commit}`],
            allowNonZeroExit: true,
          }),
        ),
        Effect.map((result) => result.exitCode === 0),
      );
    }),
    hasRefNamed: Effect.fn("GitWorkflowService.hasRefNamed")(function (input) {
      // Pattern characters would widen the ref match.
      return /[*?[\\]/.test(input.refName)
        ? Effect.succeed(false)
        : ensureGitCommand("GitWorkflowService.hasRefNamed", input.cwd).pipe(
            Effect.andThen(
              git.execute({
                operation: "GitWorkflowService.hasRefNamed",
                cwd: input.cwd,
                args: [
                  "for-each-ref",
                  "--count=1",
                  "--format=%(refname)",
                  `refs/**/${input.refName}`,
                ],
              }),
            ),
            Effect.map((result) => result.stdout.trim().length > 0),
          );
    }),
    status: Effect.fn("GitWorkflowService.status")(function (input) {
      return detectGitRepositoryForStatus("GitWorkflowService.status", input.cwd).pipe(
        Effect.flatMap((isGitRepository) =>
          isGitRepository ? gitManager.status(input) : Effect.succeed(nonRepositoryStatus()),
        ),
      );
    }),
    localStatus: Effect.fn("GitWorkflowService.localStatus")(function (input, options) {
      return detectGitRepositoryForStatus("GitWorkflowService.localStatus", input.cwd).pipe(
        Effect.flatMap((isGitRepository) =>
          isGitRepository
            ? gitManager.localStatus(input, options)
            : Effect.succeed(nonRepositoryLocalStatus()),
        ),
      );
    }),
    currentBranch: Effect.fn("GitWorkflowService.currentBranch")(function* (cwd) {
      if (!(yield* detectGitRepositoryForStatus("GitWorkflowService.currentBranch", cwd))) {
        return null;
      }
      const result = yield* git.execute({
        operation: "GitWorkflowService.currentBranch",
        cwd,
        args: ["symbolic-ref", "--quiet", "HEAD"],
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      });
      if (result.exitCode === 0) {
        return trimAsciiWhitespace(result.stdout).replace(/^refs\/heads\//, "") || null;
      }
      if (result.exitCode === 1) return null;
      return yield* new GitCommandError({
        operation: "GitWorkflowService.currentBranch",
        command: "git symbolic-ref",
        cwd,
        argumentCount: 3,
        ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
        stdoutLength: result.stdout.length,
        stderrLength: result.stderr.length,
        detail: "Failed to read the checked-out branch.",
      });
    }),
    upstreamDivergence: Effect.fn("GitWorkflowService.upstreamDivergence")(function* (cwd) {
      const details = yield* git.statusDetailsRemote(cwd, { refreshUpstream: false });
      return details.hasUpstream && details.branch !== null
        ? {
            refName: details.branch,
            aheadCount: details.aheadCount,
            behindCount: details.behindCount,
            details,
          }
        : null;
    }),
    remoteStatus: Effect.fn("GitWorkflowService.remoteStatus")(function (input, options) {
      return detectGitRepositoryForStatus("GitWorkflowService.remoteStatus", input.cwd).pipe(
        Effect.flatMap((isGitRepository) =>
          isGitRepository ? gitManager.remoteStatus(input, options) : Effect.succeed(null),
        ),
      );
    }),
    invalidateLocalStatus: gitManager.invalidateLocalStatus,
    invalidateRemoteStatus: gitManager.invalidateRemoteStatus,
    readStatusRefreshRefs: git.readStatusRefreshRefs,
    readStatusPoll: git.readStatusPoll,
    readRefSnapshot: git.readRefSnapshot,
    invalidateStatus: gitManager.invalidateStatus,
    headPath: Effect.fn("GitWorkflowService.headPath")(function* (cwd) {
      // Clients keep watching threads whose worktree was removed; spawning there fails noisily.
      if (!(yield* fileSystem.exists(cwd).pipe(Effect.orElseSucceed(() => true)))) return null;
      return yield* git
        .execute({
          operation: "GitWorkflowService.headPath",
          cwd,
          args: ["rev-parse", "--path-format=absolute", "--git-path", "HEAD"],
          allowNonZeroExit: true,
        })
        .pipe(
          Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() || null : null)),
          Effect.orElseSucceed(() => null),
        );
    }),
    pullCurrentBranch: Effect.fn("GitWorkflowService.pullCurrentBranch")(function (cwd) {
      return ensureGitCommand("GitWorkflowService.pullCurrentBranch", cwd).pipe(
        Effect.andThen(git.pullCurrentBranch(cwd)),
      );
    }),
    runStackedAction: Effect.fn("GitWorkflowService.runStackedAction")(function (input, options) {
      return ensureGit("GitWorkflowService.runStackedAction", input.cwd).pipe(
        Effect.flatMap((handle) =>
          withCheckoutLease(
            handle.repository.rootPath,
            gitManager.runStackedAction(input, options),
          ),
        ),
      );
    }),
    resolvePullRequest: routeGitManager(
      "GitWorkflowService.resolvePullRequest",
      gitManager.resolvePullRequest,
    ),
    preparePullRequestThread: Effect.fn("GitWorkflowService.preparePullRequestThread")(
      function (input) {
        return ensureGit("GitWorkflowService.preparePullRequestThread", input.cwd).pipe(
          Effect.flatMap((handle) =>
            input.mode === "local"
              ? withCheckoutLease(
                  handle.repository.rootPath,
                  gitManager.preparePullRequestThread(input),
                )
              : gitManager.preparePullRequestThread(input),
          ),
        );
      },
    ),
    listRefs: Effect.fn("GitWorkflowService.listRefs")(function (input) {
      return detectGitRepositoryForCommand("GitWorkflowService.listRefs", input.cwd).pipe(
        Effect.flatMap((isGitRepository) =>
          isGitRepository ? git.listRefs(input) : Effect.succeed(nonRepositoryListRefs()),
        ),
      );
    }),
    createWorktree: Effect.fn("GitWorkflowService.createWorktree")(function (input, options) {
      return ensureGitCommand("GitWorkflowService.createWorktree", input.cwd).pipe(
        Effect.andThen(gitManager.createWorktree(input, options)),
      );
    }),
    updateWorktreeSubmodules: Effect.fn("GitWorkflowService.updateWorktreeSubmodules")(
      function (input) {
        return ensureGitCommand("GitWorkflowService.updateWorktreeSubmodules", input.cwd).pipe(
          Effect.andThen(gitManager.updateWorktreeSubmodules(input)),
        );
      },
    ),
    listLocalBranchNames: Effect.fn("GitWorkflowService.listLocalBranchNames")(function (cwd) {
      return ensureGitCommand("GitWorkflowService.listLocalBranchNames", cwd).pipe(
        Effect.andThen(git.listLocalBranchNames(cwd)),
      );
    }),
    fetchRemote: Effect.fn("GitWorkflowService.fetchRemote")(function (input) {
      return ensureGitCommand("GitWorkflowService.fetchRemote", input.cwd).pipe(
        Effect.andThen(git.fetchRemote(input)),
      );
    }),
    remoteExists: Effect.fn("GitWorkflowService.remoteExists")(function (input) {
      return ensureGitCommand("GitWorkflowService.remoteExists", input.cwd).pipe(
        Effect.andThen(git.remoteExists(input)),
      );
    }),
    remoteBranchExists: Effect.fn("GitWorkflowService.remoteBranchExists")(function (input) {
      return ensureGitCommand("GitWorkflowService.remoteBranchExists", input.cwd).pipe(
        Effect.andThen(git.remoteBranchExists(input)),
      );
    }),
    resolvePrimaryRemoteName: Effect.fn("GitWorkflowService.resolvePrimaryRemoteName")(
      function (cwd) {
        return ensureGitCommand("GitWorkflowService.resolvePrimaryRemoteName", cwd).pipe(
          Effect.andThen(git.resolvePrimaryRemoteName(cwd)),
        );
      },
    ),
    resolvePublishedBranchRef: Effect.fn("GitWorkflowService.resolvePublishedBranchRef")(
      function (cwd, branch) {
        return ensureGitCommand("GitWorkflowService.resolvePublishedBranchRef", cwd).pipe(
          Effect.andThen(git.resolvePublishedBranchRef(cwd, branch)),
        );
      },
    ),
    resolveRemoteTrackingCommit: Effect.fn("GitWorkflowService.resolveRemoteTrackingCommit")(
      function (input) {
        return ensureGitCommand("GitWorkflowService.resolveRemoteTrackingCommit", input.cwd).pipe(
          Effect.andThen(git.resolveRemoteTrackingCommit(input)),
        );
      },
    ),
    resolveWorktreeBaseRemote: Effect.fn("GitWorkflowService.resolveWorktreeBaseRemote")(
      function (input) {
        return ensureGitCommand("GitWorkflowService.resolveWorktreeBaseRemote", input.cwd).pipe(
          Effect.andThen(git.resolveWorktreeBaseRemote(input)),
        );
      },
    ),
    fetchWorktreeBaseCommit: Effect.fn("GitWorkflowService.fetchWorktreeBaseCommit")(
      function (input) {
        return ensureGitCommand("GitWorkflowService.fetchWorktreeBaseCommit", input.cwd).pipe(
          Effect.andThen(git.fetchWorktreeBaseCommit(input)),
        );
      },
    ),
    resolveDefaultBranchName: Effect.fn("GitWorkflowService.resolveDefaultBranchName")(
      function (cwd, remoteName) {
        return ensureGitCommand("GitWorkflowService.resolveDefaultBranchName", cwd).pipe(
          Effect.andThen(git.resolveDefaultBranchName(cwd, remoteName)),
        );
      },
    ),
    // A bare project has no work tree to resolve; the driver checks the worktree belongs to `cwd`.
    removeWorktree: git.removeWorktree,
    pruneWorktrees: Effect.fn("GitWorkflowService.pruneWorktrees")(function (input) {
      return ensureGitCommand("GitWorkflowService.pruneWorktrees", input.cwd).pipe(
        Effect.andThen(git.pruneWorktrees(input)),
      );
    }),
    deleteLocalBranch: Effect.fn("GitWorkflowService.deleteLocalBranch")(function (input) {
      return ensureGitCommand("GitWorkflowService.deleteLocalBranch", input.cwd).pipe(
        Effect.andThen(git.deleteLocalBranch(input)),
      );
    }),
    createRef: Effect.fn("GitWorkflowService.createRef")(function (input) {
      return ensureGitCommand("GitWorkflowService.createRef", input.cwd).pipe(
        Effect.flatMap((handle) =>
          input.switchRef
            ? withCheckoutLease(handle.repository.rootPath, git.createRef(input))
            : git.createRef(input),
        ),
      );
    }),
    switchRef: Effect.fn("GitWorkflowService.switchRef")(function (input) {
      return ensureGitCommand("GitWorkflowService.switchRef", input.cwd).pipe(
        Effect.flatMap((handle) =>
          withCheckoutLease(handle.repository.rootPath, Effect.scoped(git.switchRef(input))),
        ),
      );
    }),
    renameBranch: Effect.fn("GitWorkflowService.renameBranch")(function (input) {
      return ensureGit("GitWorkflowService.renameBranch", input.cwd).pipe(
        Effect.andThen(git.renameBranch(input)),
      );
    }),
    aheadCommitCount: Effect.fn("GitWorkflowService.aheadCommitCount")(function* (input) {
      yield* ensureGitCommand("GitWorkflowService.aheadCommitCount", input.cwd);
      const result = yield* git.execute({
        operation: "GitWorkflowService.aheadCommitCount",
        cwd: input.cwd,
        args: ["rev-list", "--count", `${input.baseRef}..${input.headRef}`],
      });
      const parsed = Number.parseInt(result.stdout.trim(), 10);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    }),
    changedFilesBetweenRefs: Effect.fn("GitWorkflowService.changedFilesBetweenRefs")(
      function* (input) {
        yield* ensureGitCommand("GitWorkflowService.changedFilesBetweenRefs", input.cwd);
        const result = yield* git.execute({
          operation: "GitWorkflowService.changedFilesBetweenRefs",
          cwd: input.cwd,
          args: ["diff", "--name-only", "-z", `${input.baseRef}...${input.headRef}`],
        });
        return result.stdout.split("\0").filter((entry) => entry.length > 0);
      },
    ),
    isAncestor: Effect.fn("GitWorkflowService.isAncestor")(function* (input) {
      yield* ensureGitCommand("GitWorkflowService.isAncestor", input.cwd);
      const result = yield* git.execute({
        operation: "GitWorkflowService.isAncestor",
        cwd: input.cwd,
        args: ["merge-base", "--is-ancestor", input.ancestorRef, input.descendantRef],
        allowNonZeroExit: true,
      });
      return result.exitCode === 0;
    }),
    checkMergeConflicts: Effect.fn("GitWorkflowService.checkMergeConflicts")(function* (input) {
      yield* ensureGitCommand("GitWorkflowService.checkMergeConflicts", input.cwd);
      const result = yield* git.execute({
        operation: "GitWorkflowService.checkMergeConflicts",
        cwd: input.cwd,
        args: ["merge-tree", "--write-tree", "--name-only", "-z", input.targetRef, input.sourceRef],
        allowNonZeroExit: true,
      });
      if (result.exitCode === 0) {
        return { supported: true, conflicted: false, conflictFiles: [] as const };
      }
      if (result.exitCode !== 1) {
        return { supported: false, conflicted: false, conflictFiles: [] as const };
      }
      // First NUL token is the tree OID, followed by conflict paths up to the empty separator.
      const tokens = result.stdout.split("\0");
      const conflictFiles: Array<string> = [];
      for (let i = 1; i < tokens.length; i += 1) {
        const entry = tokens[i];
        if (entry === undefined || entry.length === 0) break;
        conflictFiles.push(entry);
      }
      return { supported: true, conflicted: true, conflictFiles };
    }),
    listConflictFiles: Effect.fn("GitWorkflowService.listConflictFiles")(function* (input) {
      yield* ensureGitCommand("GitWorkflowService.listConflictFiles", input.cwd);
      const [mergeHead, diff] = yield* Effect.all([
        git.execute({
          operation: "GitWorkflowService.listConflictFiles.mergeHead",
          cwd: input.cwd,
          args: ["rev-parse", "-q", "--verify", "MERGE_HEAD"],
          allowNonZeroExit: true,
        }),
        git.execute({
          operation: "GitWorkflowService.listConflictFiles.unmerged",
          cwd: input.cwd,
          args: ["diff", "--name-only", "--diff-filter=U", "-z"],
          allowNonZeroExit: true,
        }),
      ]);
      const conflictFiles = diff.stdout
        .split("\0")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      return {
        mergeInProgress: mergeHead.exitCode === 0,
        conflictFiles,
      };
    }),
    commitAllChanges: Effect.fn("GitWorkflowService.commitAllChanges")(function* (input) {
      const handle = yield* ensureGitCommand("GitWorkflowService.commitAllChanges", input.cwd);
      return yield* withCheckoutLease(
        handle.repository?.rootPath ?? input.cwd,
        Effect.gen(function* () {
          yield* git.execute({
            operation: "GitWorkflowService.commitAllChanges.add",
            cwd: input.cwd,
            args: ["add", "-A"],
          });
          const staged = yield* git.execute({
            operation: "GitWorkflowService.commitAllChanges.diffCached",
            cwd: input.cwd,
            args: ["diff", "--cached", "--quiet"],
            allowNonZeroExit: true,
          });
          if (staged.exitCode === 0) {
            return { committed: false };
          }
          yield* git.execute({
            operation: "GitWorkflowService.commitAllChanges.commit",
            cwd: input.cwd,
            args: ["commit", "-m", input.message],
          });
          yield* git.invalidateRefs(input.cwd);
          yield* gitManager.invalidateStatus(input.cwd);
          return { committed: true };
        }),
      );
    }),
    mergeBranch: Effect.fn("GitWorkflowService.mergeBranch")(function* (input) {
      const handle = yield* ensureGitCommand("GitWorkflowService.mergeBranch", input.cwd);
      return yield* withCheckoutLease(
        handle.repository?.rootPath ?? input.cwd,
        Effect.gen(function* () {
          const mergeResult = yield* git.execute({
            operation: "GitWorkflowService.mergeBranch",
            cwd: input.cwd,
            args: ["merge", "--no-ff", "-m", input.message, input.branch],
            allowNonZeroExit: true,
          });
          yield* git.invalidateRefs(input.cwd);
          yield* gitManager.invalidateStatus(input.cwd);
          if (mergeResult.exitCode === 0) {
            return { status: "merged" as const, conflictFiles: [] as const };
          }
          const [mergeHead, diff] = yield* Effect.all([
            git.execute({
              operation: "GitWorkflowService.mergeBranch.mergeHead",
              cwd: input.cwd,
              args: ["rev-parse", "-q", "--verify", "MERGE_HEAD"],
              allowNonZeroExit: true,
            }),
            git.execute({
              operation: "GitWorkflowService.mergeBranch.unmerged",
              cwd: input.cwd,
              args: ["diff", "--name-only", "--diff-filter=U", "-z"],
              allowNonZeroExit: true,
            }),
          ]);
          const conflictFiles = diff.stdout
            .split("\0")
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0);
          if (mergeHead.exitCode === 0 || conflictFiles.length > 0) {
            return { status: "conflicted" as const, conflictFiles };
          }
          return yield* new GitCommandError({
            operation: "GitWorkflowService.mergeBranch",
            command: "git merge",
            cwd: input.cwd,
            argumentCount: 4,
            ...(mergeResult.exitCode === null ? {} : { exitCode: mergeResult.exitCode }),
            stdoutLength: mergeResult.stdout.length,
            stderrLength: mergeResult.stderr.length,
            detail: mergeResult.stderr.trim() || `Failed to merge branch ${input.branch}.`,
          });
        }),
      );
    }),
    continueMergeCommit: Effect.fn("GitWorkflowService.continueMergeCommit")(function* (input) {
      const handle = yield* ensureGitCommand("GitWorkflowService.continueMergeCommit", input.cwd);
      return yield* withCheckoutLease(
        handle.repository?.rootPath ?? input.cwd,
        Effect.gen(function* () {
          const mergeHead = yield* git.execute({
            operation: "GitWorkflowService.continueMergeCommit.mergeHead",
            cwd: input.cwd,
            args: ["rev-parse", "-q", "--verify", "MERGE_HEAD"],
            allowNonZeroExit: true,
          });
          if (mergeHead.exitCode !== 0) {
            return { committed: false };
          }
          yield* git.execute({
            operation: "GitWorkflowService.continueMergeCommit.commit",
            cwd: input.cwd,
            args:
              input.message !== undefined && input.message.trim().length > 0
                ? ["commit", "-m", input.message]
                : ["commit", "--no-edit"],
          });
          yield* git.invalidateRefs(input.cwd);
          yield* gitManager.invalidateStatus(input.cwd);
          return { committed: true };
        }),
      );
    }),
    abortMerge: Effect.fn("GitWorkflowService.abortMerge")(function* (input) {
      const handle = yield* ensureGitCommand("GitWorkflowService.abortMerge", input.cwd);
      return yield* withCheckoutLease(
        handle.repository?.rootPath ?? input.cwd,
        Effect.gen(function* () {
          yield* git.execute({
            operation: "GitWorkflowService.abortMerge",
            cwd: input.cwd,
            args: ["merge", "--abort"],
            allowNonZeroExit: true,
          });
          yield* git.invalidateRefs(input.cwd);
          yield* gitManager.invalidateStatus(input.cwd);
        }),
      );
    }),
  });
});

export const layer = Layer.effect(GitWorkflowService, make);
