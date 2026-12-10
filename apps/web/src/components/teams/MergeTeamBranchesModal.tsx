import {
  type EnvironmentId,
  type TeamDetail,
  type TeamMergePreview,
  type TeamMergeResult,
  type TeamMergeWorkerPreview,
  type TeamWorkerBranchStatus,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  AlertTriangleIcon,
  BotIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  GitBranchIcon,
  GitBranchPlusIcon,
  GitCommitIcon,
  RefreshCwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { extractCommandError } from "./teamModelOptions";

const AUTO_DELETE_STORAGE_KEY = "t3:teams:autoDeleteAfterMerge";

function readAutoDeletePreference(): boolean {
  try {
    const raw = window.localStorage.getItem(AUTO_DELETE_STORAGE_KEY);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

function writeAutoDeletePreference(value: boolean): void {
  try {
    window.localStorage.setItem(AUTO_DELETE_STORAGE_KEY, value ? "true" : "false");
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function workerStatusBadgeVariant(
  status: TeamWorkerBranchStatus,
): "default" | "secondary" | "outline" | "error" | "warning" | "success" {
  switch (status) {
    case "ready":
      return "default";
    case "dirty":
    case "conflict":
      return "warning";
    case "merged":
    case "already_merged":
    case "cleaned":
      return "success";
    case "no_changes":
      return "secondary";
    case "missing":
      return "error";
  }
}

function formatWorkerBranchStatus(
  gt: ReturnType<typeof useGT>,
  status: TeamWorkerBranchStatus,
): string {
  switch (status) {
    case "ready":
      return gt`Ready to merge`;
    case "dirty":
      return gt`Uncommitted edits`;
    case "conflict":
      return gt`Likely conflict`;
    case "already_merged":
      return gt`Already merged`;
    case "no_changes":
      return gt`No commits ahead`;
    case "merged":
      return gt`Merged`;
    case "cleaned":
      return gt`Cleaned up`;
    case "missing":
      return gt`Branch missing`;
  }
}

function WorkerBranchRow({ worker }: { readonly worker: TeamMergeWorkerPreview }) {
  const gt = useGT();
  const [showAllFiles, setShowAllFiles] = useState(false);
  const changedFiles = worker.changedFiles ?? [];
  const visibleFiles = showAllFiles ? changedFiles : changedFiles.slice(0, 4);
  const hiddenFileCount = Math.max(0, changedFiles.length - visibleFiles.length);

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card/60 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-xs font-medium text-foreground">@{worker.member}</span>
          {worker.branch ? (
            <span className="inline-flex max-w-[260px] items-center gap-1 truncate rounded bg-muted/60 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
              <GitBranchIcon className="size-3 shrink-0" />
              <span className="truncate">{worker.branch}</span>
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {worker.aheadCount > 0 ? (
            <Badge size="sm" variant="outline">
              +<Var>{worker.aheadCount}</Var>
            </Badge>
          ) : null}
          {changedFiles.length > 0 ? (
            <Badge size="sm" variant="outline">
              <T>
                <Var>{changedFiles.length}</Var> files
              </T>
            </Badge>
          ) : null}
          {worker.dirtyFileCount > 0 ? (
            <Badge size="sm" variant="warning">
              <T>
                <Var>{worker.dirtyFileCount}</Var> uncommitted
              </T>
            </Badge>
          ) : null}
          <Badge size="sm" variant={workerStatusBadgeVariant(worker.status)}>
            {formatWorkerBranchStatus(gt, worker.status)}
          </Badge>
        </div>
      </div>
      {changedFiles.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 text-2xs text-muted-foreground">
          {visibleFiles.map((filePath) => (
            <span
              key={filePath}
              className="max-w-full truncate rounded bg-muted/40 px-1.5 py-0.5 font-mono"
            >
              {filePath}
            </span>
          ))}
          {hiddenFileCount > 0 ? (
            <button
              type="button"
              className="cursor-pointer rounded px-1 py-0.5 text-2xs font-medium text-primary hover:underline"
              onClick={() => setShowAllFiles(true)}
            >
              +<Var>{hiddenFileCount}</Var> <T>more</T>
            </button>
          ) : showAllFiles && changedFiles.length > 4 ? (
            <button
              type="button"
              className="cursor-pointer rounded px-1 py-0.5 text-2xs font-medium text-muted-foreground hover:underline"
              onClick={() => setShowAllFiles(false)}
            >
              <T>Show less</T>
            </button>
          ) : null}
        </div>
      ) : null}
      {worker.conflictFiles.length > 0 ? (
        <div className="text-2xs text-warning-foreground">
          <T>
            Conflicts in: <Var>{worker.conflictFiles.join(", ")}</Var>
          </T>
        </div>
      ) : null}
      {worker.detail ? <div className="text-2xs text-muted-foreground">{worker.detail}</div> : null}
    </div>
  );
}

export function MergeTeamBranchesModal({
  environmentId,
  detail,
  open,
  onOpenChange,
  preview,
  loadingPreview,
  onRefreshPreview,
  onOpenOrchestrator,
  onTeamDeleted,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: TeamDetail;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly preview: TeamMergePreview | null;
  readonly loadingPreview: boolean;
  readonly onRefreshPreview: () => Promise<void>;
  readonly onOpenOrchestrator: (threadId: ThreadId, label: string) => void;
  readonly onTeamDeleted?: () => void;
}) {
  const gt = useGT();
  const mergeBranches = useAtomCommand(serverEnvironment.mergeTeamBranches, {
    label: "team merge branches",
  });
  const deleteTeam = useAtomCommand(serverEnvironment.deleteTeam, {
    label: "team delete",
  });

  const [commitDirtyWorkers, setCommitDirtyWorkers] = useState(true);
  const [cleanupBranches, setCleanupBranches] = useState(true);
  const [autoResolveConflicts, setAutoResolveConflicts] = useState(true);
  const [createPullRequest, setCreatePullRequest] = useState(false);
  const [deleteTeamAfterMerge, setDeleteTeamAfterMerge] = useState(readAutoDeletePreference);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [mergeResult, setMergeResult] = useState<TeamMergeResult | null>(null);

  const canCreatePr = Boolean(
    preview && preview.targetHasRemote && !preview.targetIsDefaultBranch && preview.targetBranch,
  );
  const conflictClearedExternally =
    mergeResult?.status === "conflicted" && preview !== null && !preview.mergeInProgress;
  const activeConflicts = conflictClearedExternally
    ? []
    : mergeResult?.status === "conflicted"
      ? mergeResult.conflictFiles
      : (preview?.activeConflictFiles ?? []);
  const hasConflictState =
    (mergeResult?.status === "conflicted" && !conflictClearedExternally) ||
    Boolean(preview?.mergeInProgress);
  const uncleanedWorkers = preview?.workers.filter((worker) => worker.status !== "cleaned") ?? [];
  const hasDirtyWorkers = uncleanedWorkers.some((worker) => worker.dirtyFileCount > 0);
  const resolvedExternally =
    conflictClearedExternally &&
    uncleanedWorkers.every((w) => w.status === "already_merged" || w.status === "no_changes");
  const mergeFinishedCleanly =
    resolvedExternally ||
    (mergeResult !== null &&
      (mergeResult.status === "merged" || mergeResult.status === "no_changes"));
  const lastTeamUpdatedAtRef = useRef(detail.team.updatedAt);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sync modal git preview after background orchestrator merge updates the team board
  useEffect(() => {
    if (!open || !hasConflictState) {
      lastTeamUpdatedAtRef.current = detail.team.updatedAt;
      return;
    }
    if (lastTeamUpdatedAtRef.current === detail.team.updatedAt) return;
    lastTeamUpdatedAtRef.current = detail.team.updatedAt;
    void onRefreshPreview();
  }, [detail.team.updatedAt, hasConflictState, onRefreshPreview, open]);

  const handleDeleteTeam = async () => {
    if (busy) return;
    setBusy(true);
    setErrorMessage(null);
    const deleted = await deleteTeam({
      environmentId,
      input: { teamId: detail.team.id },
    });
    setBusy(false);
    if (deleted._tag === "Failure") {
      setErrorMessage(extractCommandError(deleted.cause));
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Removed team ${{ title: detail.team.title }}`,
    });
    onOpenChange(false);
    onTeamDeleted?.();
  };

  const runMerge = async (options: {
    readonly abortInProgressMerge?: boolean;
    readonly askOrchestratorToResolve?: boolean;
    readonly createPullRequestOverride?: boolean;
  }) => {
    if (busy) return;
    setBusy(true);
    setErrorMessage(null);
    const shouldAskOrchestrator =
      options.askOrchestratorToResolve ??
      (!hasConflictState && autoResolveConflicts && detail.team.orchestratorThreadId !== null);
    const result = await mergeBranches({
      environmentId,
      input: {
        teamId: detail.team.id,
        commitDirtyWorkers,
        cleanupBranches,
        createPullRequest: options.createPullRequestOverride ?? createPullRequest,
        ...(options.abortInProgressMerge ? { abortInProgressMerge: true } : {}),
        ...(shouldAskOrchestrator ? { askOrchestratorToResolve: true } : {}),
      },
    });
    if (result._tag === "Failure") {
      setBusy(false);
      setErrorMessage(extractCommandError(result.cause));
      return;
    }
    const cleanSuccess =
      (result.value.status === "merged" || result.value.status === "no_changes") &&
      !result.value.workers.some((w) => w.status === "error" || w.status === "conflicted");
    if (
      deleteTeamAfterMerge &&
      cleanSuccess &&
      !options.abortInProgressMerge &&
      !options.createPullRequestOverride &&
      result.value.pullRequestUrl === null &&
      result.value.pullRequestError === null
    ) {
      const deleted = await deleteTeam({
        environmentId,
        input: { teamId: detail.team.id },
      });
      setBusy(false);
      if (deleted._tag === "Success") {
        toastManager.add({
          type: "success",
          title:
            result.value.status === "merged"
              ? gt`Merged branches & removed team`
              : gt`Branches up to date, removed team`,
          description:
            result.value.targetBranch !== null
              ? gt`Team "${{ title: detail.team.title }}" was merged into ${{ branch: result.value.targetBranch }}.`
              : undefined,
        });
        onOpenChange(false);
        onTeamDeleted?.();
        return;
      }
    }
    setBusy(false);
    setMergeResult(result.value);
    if (
      shouldAskOrchestrator &&
      result.value.orchestratorWoken &&
      detail.team.orchestratorThreadId !== null
    ) {
      onOpenOrchestrator(detail.team.orchestratorThreadId, gt`Orchestrator`);
    }
    await onRefreshPreview();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <GitBranchPlusIcon className="size-4 text-primary" />
              <T>Merge worker branches</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            {preview?.targetBranch ? (
              <T>
                Merge completed coworker commits into{" "}
                <span className="font-mono font-medium text-foreground">
                  <Var>{preview.targetBranch}</Var>
                </span>{" "}
                and safely remove merged worker branches and worktrees.
              </T>
            ) : (
              <T>
                Merge completed coworker commits into the parent branch and safely remove unused
                worker branches.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-4">
            {preview?.targetDirty ? (
              <div className="flex items-start gap-2.5 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
                <div>
                  <div className="font-medium">
                    <T>Target branch checkout has uncommitted changes</T>
                  </div>
                  <p className="mt-0.5 text-destructive/90">
                    <T>
                      Commit or stash your uncommitted edits on{" "}
                      <Var>{preview.targetBranch ?? "HEAD"}</Var> before merging worker branches.
                    </T>
                  </p>
                </div>
              </div>
            ) : null}

            {hasConflictState ? (
              <div className="flex flex-col gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-xs">
                <div className="flex items-center gap-2 font-medium text-warning-foreground">
                  <AlertTriangleIcon className="size-4 shrink-0" />
                  <T>Merge paused on conflict</T>
                </div>
                {activeConflicts.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    <span className="text-muted-foreground">
                      <T>
                        Resolve these conflicted files, or ask the orchestrator to resolve them:
                      </T>
                    </span>
                    <ul className="list-inside list-disc font-mono text-2xs text-foreground">
                      {activeConflicts.map((file) => (
                        <li key={file}>{file}</li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="text-muted-foreground">
                    <T>
                      A merge is in progress in the target checkout. Continue after committing or
                      abort cleanly to preserve all worker branches.
                    </T>
                  </p>
                )}
                {mergeResult?.orchestratorWoken ? (
                  <p className="text-2xs text-primary">
                    <T>
                      Orchestrator was notified to resolve conflict markers (asking you if needed),
                      run checks, commit, and finish merging remaining branches.
                    </T>
                  </p>
                ) : null}
              </div>
            ) : null}

            {mergeFinishedCleanly ? (
              <div className="flex flex-col gap-1.5 rounded-lg border border-success/40 bg-success/10 p-3 text-xs">
                <div className="flex items-center gap-2 font-medium text-foreground">
                  <CheckCircle2Icon className="size-4 shrink-0 text-success" />
                  <span>
                    {mergeResult?.status === "merged" || resolvedExternally ? (
                      <T>
                        Worker branches merged into{" "}
                        <Var>
                          {mergeResult?.targetBranch ?? preview?.targetBranch ?? gt`target branch`}
                        </Var>
                      </T>
                    ) : (
                      <T>All worker branches are already up to date</T>
                    )}
                  </span>
                </div>
                {mergeResult?.workers.some((w) => w.cleanedUp) ? (
                  <p className="text-muted-foreground">
                    <T>
                      Deleted <Var>{mergeResult.workers.filter((w) => w.cleanedUp).length}</Var>{" "}
                      merged worker branch(es) and worktree(s).
                    </T>
                  </p>
                ) : null}
                {mergeResult?.pullRequestUrl ? (
                  <a
                    href={mergeResult.pullRequestUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex w-fit items-center gap-1.5 font-medium text-primary underline underline-offset-2"
                  >
                    <GitCommitIcon className="size-3.5" />
                    <T>
                      View Pull Request #<Var>{mergeResult.pullRequestNumber ?? ""}</Var>
                    </T>
                    <ExternalLinkIcon className="size-3" />
                  </a>
                ) : null}
                {mergeResult?.pullRequestError ? (
                  <p className="text-2xs text-destructive">
                    <T>
                      PR creation issue: <Var>{mergeResult.pullRequestError}</Var>
                    </T>
                  </p>
                ) : null}
              </div>
            ) : null}

            {errorMessage ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {errorMessage}
              </div>
            ) : null}

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-foreground">
                  <T>
                    Worktree branches (<Var>{preview?.workers.length ?? 0}</Var>)
                  </T>
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={loadingPreview || busy}
                  onClick={() => void onRefreshPreview()}
                >
                  <RefreshCwIcon className={loadingPreview ? "animate-spin" : undefined} />
                  <T>Refresh</T>
                </Button>
              </div>
              {preview === null || preview.workers.length === 0 ? (
                <p className="rounded-lg border border-border/60 bg-muted/20 px-3 py-3 text-xs text-muted-foreground">
                  <T>No worktree worker branches were found for this team.</T>
                </p>
              ) : (
                <div className="flex max-h-60 flex-col gap-2 overflow-y-auto pr-1">
                  {preview.workers.map((worker) => (
                    <WorkerBranchRow
                      key={`${worker.member}:${worker.branch ?? "none"}`}
                      worker={worker}
                    />
                  ))}
                </div>
              )}
            </div>

            {!hasConflictState && !mergeFinishedCleanly && uncleanedWorkers.length > 0 ? (
              <div className="flex flex-col gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3">
                {hasDirtyWorkers ? (
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">
                        <T>Save uncommitted worker edits before merging</T>
                      </div>
                      <div className="text-2xs text-muted-foreground">
                        <T>Commits dirty worker worktrees on their own branch before merging.</T>
                      </div>
                    </div>
                    <Switch
                      checked={commitDirtyWorkers}
                      onCheckedChange={setCommitDirtyWorkers}
                      size="sm"
                    />
                  </label>
                ) : null}

                <label className="flex cursor-pointer items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <Trash2Icon className="size-3.5 text-muted-foreground" />
                      <T>Delete merged worker branches automatically</T>
                    </div>
                    <div className="text-2xs text-muted-foreground">
                      <T>
                        Only removes a worktree and deletes its branch after git verifies its
                        commits are safely in{" "}
                        <Var>{preview?.targetBranch ?? "the target branch"}</Var>.
                      </T>
                    </div>
                  </div>
                  <Switch
                    checked={cleanupBranches}
                    onCheckedChange={setCleanupBranches}
                    size="sm"
                  />
                </label>

                {detail.team.orchestratorThreadId !== null ? (
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                        <BotIcon className="size-3.5 text-muted-foreground" />
                        <T>Auto-resolve conflicts with orchestrator</T>
                      </div>
                      <div className="text-2xs text-muted-foreground">
                        <T>
                          If a branch conflicts, wakes the orchestrator to resolve markers, ask you
                          if needed, and finish merging.
                        </T>
                      </div>
                    </div>
                    <Switch
                      checked={autoResolveConflicts}
                      onCheckedChange={setAutoResolveConflicts}
                      size="sm"
                    />
                  </label>
                ) : null}

                {canCreatePr ? (
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                        <GitBranchPlusIcon className="size-3.5 text-muted-foreground" />
                        <T>Push &amp; open one Pull Request after merge</T>
                      </div>
                      <div className="text-2xs text-muted-foreground">
                        <T>
                          Creates a single PR from <Var>{preview?.targetBranch ?? ""}</Var>{" "}
                          containing all merged worker commits.
                        </T>
                      </div>
                    </div>
                    <Switch
                      checked={createPullRequest}
                      onCheckedChange={setCreatePullRequest}
                      size="sm"
                    />
                  </label>
                ) : null}

                <label className="flex cursor-pointer items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <Trash2Icon className="size-3.5 text-muted-foreground" />
                      <T>Remove team after merge</T>
                    </div>
                    <div className="text-2xs text-muted-foreground">
                      <T>
                        Deletes this finished team from the Teams list once merged cleanly. Your
                        orchestrator thread remains in project history.
                      </T>
                    </div>
                  </div>
                  <Switch
                    checked={deleteTeamAfterMerge}
                    onCheckedChange={(checked) => {
                      setDeleteTeamAfterMerge(checked);
                      writeAutoDeletePreference(checked);
                    }}
                    size="sm"
                  />
                </label>
              </div>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          {hasConflictState ? (
            <>
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={busy}
                onClick={() => void runMerge({ abortInProgressMerge: true })}
              >
                <XIcon />
                <T>Abort merge</T>
              </Button>
              {detail.team.orchestratorThreadId !== null ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void runMerge({ askOrchestratorToResolve: true })}
                >
                  <BotIcon />
                  <T>Ask orchestrator to resolve</T>
                </Button>
              ) : null}
              <Button size="sm" disabled={busy} onClick={() => void runMerge({})}>
                <GitBranchPlusIcon />
                <T>Retry / continue merge</T>
              </Button>
            </>
          ) : mergeFinishedCleanly ? (
            <>
              {canCreatePr && !mergeResult?.pullRequestUrl ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void runMerge({ createPullRequestOverride: true })}
                >
                  <GitCommitIcon />
                  <T>Create Pull Request</T>
                </Button>
              ) : null}
              <Button
                size="sm"
                variant={deleteTeamAfterMerge ? "default" : "destructive-outline"}
                disabled={busy}
                onClick={() => void handleDeleteTeam()}
              >
                <Trash2Icon />
                {deleteTeamAfterMerge ? <T>Delete team &amp; close</T> : <T>Delete team</T>}
              </Button>
              <Button
                size="sm"
                variant={deleteTeamAfterMerge ? "outline" : "default"}
                disabled={busy}
                onClick={() => onOpenChange(false)}
              >
                {deleteTeamAfterMerge ? <T>Keep team</T> : <T>Done</T>}
              </Button>
            </>
          ) : (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onOpenChange(false)}
              >
                <T>Keep branches</T>
              </Button>
              <Button
                size="sm"
                disabled={
                  busy ||
                  loadingPreview ||
                  preview === null ||
                  preview.targetBranch === null ||
                  preview.targetDirty ||
                  uncleanedWorkers.length === 0
                }
                onClick={() => void runMerge({})}
              >
                <GitBranchPlusIcon />
                {cleanupBranches ? <T>Merge &amp; clean up</T> : <T>Merge branches</T>}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
