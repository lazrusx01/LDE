import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  mapAtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_SERVER_SETTINGS,
  type ModelSelection,
  type ProjectMemoryDismissedSessionRef,
  type ProjectMemoryItem,
  type ProjectMemoryItemKind,
  type ProjectMemorySnapshot,
  type ProjectMemorySummarizePreviewResult,
} from "@t3tools/contracts";
import { pickModelSelection } from "@t3tools/shared/model";
import { AsyncResult } from "effect/reactivity";
import {
  HistoryIcon,
  PinIcon,
  PinOffIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  FileTextIcon,
  Trash2Icon,
} from "lucide-react";
import { useContext, useState } from "react";
import { T, useGT, useMessages } from "gt-react";

import { useMergedSettings } from "../../hooks/useSettings";
import { useStartFromProjectMemory } from "../../hooks/useStartFromProjectMemory";
import { getTextGenerationModelOptionsByInstance } from "../../modelSelection";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import {
  projectMemoryExtract,
  projectMemoryGet,
  projectMemoryRestoreDismissed,
  projectMemorySummarize,
  projectMemorySummarizePreview,
  projectMemoryUpdate,
} from "../../state/projectMemory";
import { formatEnvironmentQueryError } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useTextGenerationTargets } from "../../textGenerators";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow, SettingsSection } from "./settingsLayout";

function kindLabel(kind: ProjectMemoryItemKind, gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "goal":
      return gt`Goal`;
    case "outcome":
      return gt`Outcome`;
    case "files":
      return gt`Files`;
    case "unfinished":
      return gt`Unfinished`;
    case "note":
      return gt`Note`;
    case "model_summary":
      return gt`AI summary`;
  }
}

function sourceLabel(source: ProjectMemoryItem["source"], gt: ReturnType<typeof useGT>): string {
  switch (source) {
    case "codex_extract":
      return gt`Codex`;
    case "model_summary":
      return gt`Model`;
    case "user":
      return gt`Edited`;
    case "agent":
      return gt`Agent`;
  }
}

export function ProjectMemorySettings({
  members,
  canEdit,
}: {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
  readonly canEdit: boolean;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const activeMember =
    members.find((member) => `${member.environmentId}:${member.id}` === selectedKey) ?? members[0];
  if (!activeMember) return null;
  return (
    <ProjectMemorySettingsBody
      members={members}
      activeMember={activeMember}
      canEdit={canEdit}
      onSelectKey={setSelectedKey}
    />
  );
}

function ProjectMemorySettingsBody({
  members,
  activeMember,
  canEdit,
  onSelectKey,
}: {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
  readonly activeMember: SidebarProjectGroupMember;
  readonly canEdit: boolean;
  readonly onSelectKey: (key: string) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const registry = useContext(RegistryContext);
  const { startWhereYouLeftOff, importCodexSessions } = useStartFromProjectMemory();

  const extractCommand = useAtomCommand(projectMemoryExtract, { reportFailure: false });
  const updateCommand = useAtomCommand(projectMemoryUpdate, { reportFailure: false });
  const previewCommand = useAtomCommand(projectMemorySummarizePreview, { reportFailure: false });
  const summarizeCommand = useAtomCommand(projectMemorySummarize, { reportFailure: false });
  const restoreCommand = useAtomCommand(projectMemoryRestoreDismissed, { reportFailure: false });

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [summaryDraft, setSummaryDraft] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editBody, setEditBody] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");
  const [newKind, setNewKind] = useState<ProjectMemoryItemKind>("note");
  const [newPinned, setNewPinned] = useState(true);
  const [summarizeConfirm, setSummarizeConfirm] =
    useState<ProjectMemorySummarizePreviewResult | null>(null);
  const [summarizeModelSelection, setSummarizeModelSelection] = useState<ModelSelection | null>(
    null,
  );
  const [skippedExpanded, setSkippedExpanded] = useState(false);

  const serverConfigs = useServerConfigs();
  const serverSettings =
    serverConfigs.get(activeMember.environmentId)?.settings ?? DEFAULT_SERVER_SETTINGS;
  const unifiedSettings = useMergedSettings(serverSettings);
  const providersByEnvironment = useEnvironmentProviders();
  const serverProviders =
    providersByEnvironment.get(activeMember.environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const effectiveSummarizeSelection =
    summarizeModelSelection ??
    summarizeConfirm?.modelSelection ??
    serverSettings.textGenerationModelSelection;
  const textGenerationTargets = useTextGenerationTargets({
    environmentId: activeMember.environmentId,
    settings: serverSettings,
    providers: serverProviders.filter((provider) => provider.supportsTextGeneration !== false),
    projectId: activeMember.id,
    selections: [effectiveSummarizeSelection],
  });
  const textGenerationModelOptionsByInstance = getTextGenerationModelOptionsByInstance(
    unifiedSettings,
    textGenerationTargets.providers,
    effectiveSummarizeSelection.instanceId,
    effectiveSummarizeSelection.model,
  );

  const memoryQueryAtom = projectMemoryGet({
    environmentId: activeMember.environmentId,
    input: { projectId: activeMember.id },
  });
  const queryResult = useAtomValue(memoryQueryAtom);
  const snapshot: ProjectMemorySnapshot | null = AsyncResult.getOrElse(queryResult, () => null);
  const queryError =
    queryResult._tag === "Failure" ? formatEnvironmentQueryError(queryResult.cause, resolve) : null;
  const isLoading = queryResult.waiting || queryResult._tag === "Initial";

  const refresh = () => {
    registry.refresh(memoryQueryAtom);
  };

  const runSave = async (
    actionName: string,
    nextSummary: string,
    nextItems: ReadonlyArray<ProjectMemoryItem>,
    successTitle: string,
  ) => {
    setBusyAction(actionName);
    const result = mapAtomCommandResult(
      await updateCommand({
        environmentId: activeMember.environmentId,
        input: {
          projectId: activeMember.id,
          summary: nextSummary,
          items: nextItems,
        },
      }),
      (value) => value,
    );
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Failed to update project memory`,
        description: thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? undefined,
      });
      return false;
    }
    setSummaryDraft(null);
    refresh();
    toastManager.add({ type: "success", title: successTitle });
    return true;
  };

  const handleExtract = async () => {
    setBusyAction("extract");
    const result = mapAtomCommandResult(
      await extractCommand({
        environmentId: activeMember.environmentId,
        input: { projectId: activeMember.id },
      }),
      (value) => value,
    );
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Failed to extract Codex memory`,
        description: thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? undefined,
      });
      return;
    }
    setSummaryDraft(null);
    refresh();
    toastManager.add({
      type: "success",
      title: gt`Extracted context from Codex sessions`,
    });
  };

  const handleImport = async () => {
    setBusyAction("import");
    await importCodexSessions({
      environmentId: activeMember.environmentId,
      projectId: activeMember.id,
      workspaceRoot: activeMember.workspaceRoot,
    });
    setBusyAction(null);
  };

  const handleRestoreDismissed = async (options?: {
    readonly sessions?: ReadonlyArray<ProjectMemoryDismissedSessionRef>;
    readonly reimport?: boolean;
  }) => {
    setBusyAction("restore");
    const result = mapAtomCommandResult(
      await restoreCommand({
        environmentId: activeMember.environmentId,
        input: {
          projectId: activeMember.id,
          ...(options?.sessions === undefined ? {} : { sessions: options.sessions }),
          ...(options?.reimport === undefined ? {} : { reimport: options.reimport }),
        },
      }),
      (value) => value,
    );
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Failed to restore skipped sessions`,
        description: thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? undefined,
      });
      return;
    }
    refresh();
    if (options?.reimport) {
      toastManager.add({
        type: "success",
        title:
          result.value.importedCount > 0
            ? gt`Restored ${{ count: String(result.value.restoredCount) }} and imported ${{ imported: String(result.value.importedCount) }} session(s)`
            : gt`Restored ${{ count: String(result.value.restoredCount) }} skipped session(s)`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Restored ${{ count: String(result.value.restoredCount) }} skipped session(s)`,
    });
  };

  const handleStartHere = async () => {
    setBusyAction("start-here");
    await startWhereYouLeftOff({
      environmentId: activeMember.environmentId,
      projectId: activeMember.id,
      importLatestSession: true,
    });
    setBusyAction(null);
  };

  const handleRequestSummarizePreview = async (requestedSelection?: ModelSelection) => {
    setBusyAction("preview");
    const result = mapAtomCommandResult(
      await previewCommand({
        environmentId: activeMember.environmentId,
        input: {
          projectId: activeMember.id,
          ...(requestedSelection === undefined ? {} : { modelSelection: requestedSelection }),
        },
      }),
      (value) => value,
    );
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not prepare model summary`,
        description: thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? undefined,
      });
      return;
    }
    if (requestedSelection === undefined && !result.value.canSummarize) {
      toastManager.add({
        type: "warning",
        title: gt`Model summary unavailable`,
        description: result.value.unavailableReason ?? undefined,
      });
      return;
    }
    setSummarizeModelSelection(
      requestedSelection ??
        result.value.modelSelection ??
        serverSettings.textGenerationModelSelection,
    );
    setSummarizeConfirm(result.value);
  };

  const handleConfirmSummarize = async () => {
    const chosenSelection = effectiveSummarizeSelection;
    setSummarizeConfirm(null);
    setBusyAction("summarize");
    const result = mapAtomCommandResult(
      await summarizeCommand({
        environmentId: activeMember.environmentId,
        input: {
          projectId: activeMember.id,
          modelSelection: chosenSelection,
          confirmProviderShare: true,
        },
      }),
      (value) => value,
    );
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Model summarization failed`,
        description: thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? undefined,
      });
      return;
    }
    setSummaryDraft(null);
    setSummarizeModelSelection(null);
    refresh();
    toastManager.add({ type: "success", title: gt`Summarized project memory with AI model` });
  };

  const currentSummary = summaryDraft ?? snapshot?.summary ?? "";
  const currentItems = snapshot?.items ?? [];
  const summaryDirty = summaryDraft !== null && summaryDraft !== (snapshot?.summary ?? "");
  const latest = snapshot?.latestCodexSession ?? null;

  return (
    <div id="project-memory">
      <SettingsSection
        title={gt`Codex History & Project Memory`}
        description={gt`Stored privately in LDE server SQLite (never written to your repository). Injected once into the first turn of new threads.`}
      >
        {members.length > 1 ? (
          <SettingsRow
            title={gt`Environment checkout`}
            description={gt`Select which machine or checkout to inspect Codex history on.`}
            control={
              <Select
                value={`${activeMember.environmentId}:${activeMember.id}`}
                onValueChange={(value) => {
                  if (typeof value === "string") {
                    onSelectKey(value);
                    setSummaryDraft(null);
                    setEditingItemId(null);
                  }
                }}
              >
                <SelectTrigger className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {members.map((member) => (
                    <SelectItem
                      key={`${member.environmentId}:${member.id}`}
                      value={`${member.environmentId}:${member.id}`}
                    >
                      {member.environmentLabel}: {member.workspaceRoot}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        ) : null}

        <SettingsRow
          title={gt`Start where you left off`}
          description={
            latest
              ? gt`Latest Codex session: "${{ title: latest.title }}"${latest.branch ? ` (${latest.branch})` : ""}`
              : gt`Starts a fresh thread preloaded with your stored project memory.`
          }
          control={
            <div className="flex flex-wrap items-center gap-2">
              {latest?.dismissed ? (
                <Badge variant="outline">{gt`Dismissed`}</Badge>
              ) : latest?.alreadyImported ? (
                <Badge variant="secondary">{gt`Imported`}</Badge>
              ) : latest ? (
                <Badge variant="outline">{gt`Ready`}</Badge>
              ) : null}
              <Button
                size="sm"
                disabled={!canEdit || busyAction !== null}
                onClick={() => void handleStartHere()}
              >
                <PlayIcon />
                {gt`Start where you left off`}
              </Button>
            </div>
          }
        />

        <SettingsRow
          title={gt`Codex sessions & memory extraction`}
          description={
            snapshot
              ? gt`${{ count: String(snapshot.sessionCount) }} Codex session(s) indexed locally without using a model.`
              : gt`Scan ~/.codex sessions for goals, outcomes, touched files, and unfinished items.`
          }
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!canEdit || busyAction !== null}
                onClick={() => void handleImport()}
              >
                <HistoryIcon />
                {gt`Import Codex sessions`}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!canEdit || busyAction !== null}
                onClick={() => void handleExtract()}
              >
                <RefreshCwIcon />
                {gt`Re-extract`}
              </Button>
              {snapshot && snapshot.dismissedCount > 0 ? (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canEdit || busyAction !== null}
                    onClick={() => void handleRestoreDismissed({ reimport: true })}
                  >
                    <RotateCcwIcon />
                    {gt`Restore & re-import (${{ count: String(snapshot.dismissedCount) }})`}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!canEdit || busyAction !== null}
                    onClick={() => setSkippedExpanded(!skippedExpanded)}
                  >
                    {skippedExpanded ? gt`Hide skipped` : gt`Manage skipped`}
                  </Button>
                </>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                disabled={!canEdit || busyAction !== null || (snapshot?.sessionCount ?? 0) === 0}
                onClick={() => void handleRequestSummarizePreview()}
              >
                <FileTextIcon />
                {gt`Summarize with AI`}
              </Button>
            </div>
          }
        />

        {skippedExpanded && snapshot && snapshot.dismissedSessions.length > 0 ? (
          <div className="space-y-2 border-t border-border/60 bg-muted/15 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                {gt`Skipped deleted sessions (${{ count: String(snapshot.dismissedSessions.length) }})`}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canEdit || busyAction !== null}
                  onClick={() => void handleRestoreDismissed({ reimport: false })}
                >
                  {gt`Unskip all`}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canEdit || busyAction !== null}
                  onClick={() => void handleRestoreDismissed({ reimport: true })}
                >
                  <RotateCcwIcon className="size-3.5" />
                  {gt`Restore & re-import all`}
                </Button>
              </div>
            </div>
            <div className="space-y-1.5">
              {snapshot.dismissedSessions.map((session) => {
                const sessionRef: ProjectMemoryDismissedSessionRef = {
                  providerInstanceId: session.providerInstanceId,
                  providerSessionId: session.providerSessionId,
                };
                return (
                  <div
                    key={`${session.providerInstanceId}:${session.providerSessionId}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-background/60 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <Badge variant="outline">{session.providerInstanceId}</Badge>
                        <span className="truncate text-xs font-medium text-foreground">
                          {session.title ?? session.providerSessionId}
                        </span>
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        {session.providerSessionId}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={!canEdit || busyAction !== null}
                        onClick={() =>
                          void handleRestoreDismissed({ sessions: [sessionRef], reimport: false })
                        }
                      >
                        {gt`Unskip`}
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!canEdit || busyAction !== null}
                        onClick={() =>
                          void handleRestoreDismissed({ sessions: [sessionRef], reimport: true })
                        }
                      >
                        <RotateCcwIcon className="size-3.5" />
                        {gt`Restore & re-import`}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {queryError ? (
          <div className="px-4 py-3 text-xs text-destructive">{queryError}</div>
        ) : isLoading && snapshot === null ? (
          <div className="px-4 py-3 text-xs text-muted-foreground">
            <T>Loading project memory…</T>
          </div>
        ) : null}

        <div className="space-y-3 border-t border-border/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              <T>Overview injected into new threads</T>
            </span>
            {summaryDirty ? (
              <div className="flex items-center gap-2">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busyAction !== null}
                  onClick={() => setSummaryDraft(null)}
                >
                  {gt`Cancel`}
                </Button>
                <Button
                  size="xs"
                  disabled={!canEdit || busyAction !== null}
                  onClick={() =>
                    void runSave(
                      "save-summary",
                      currentSummary,
                      currentItems,
                      gt`Saved project memory summary`,
                    )
                  }
                >
                  {gt`Save summary`}
                </Button>
              </div>
            ) : null}
          </div>
          <Textarea
            value={currentSummary}
            disabled={!canEdit || busyAction !== null}
            placeholder={gt`No project memory summary yet. Re-extract from Codex or add notes below.`}
            rows={4}
            onChange={(event) => setSummaryDraft(event.target.value)}
          />
        </div>

        <div className="space-y-3 border-t border-border/60 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-foreground">
              <T>Memory items</T>
            </span>
            <span className="text-xs text-muted-foreground">
              {gt`Pinned or edited items stay preserved across Codex re-extractions.`}
            </span>
          </div>

          {currentItems.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No structured memory items recorded yet.</T>
            </p>
          ) : (
            <div className="space-y-2">
              {currentItems.map((item) => {
                const isEditing = editingItemId === item.id;
                return (
                  <div
                    key={item.id}
                    className="rounded-lg border border-border/70 bg-muted/20 p-3 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="secondary">{kindLabel(item.kind, gt)}</Badge>
                        <Badge variant="outline">{sourceLabel(item.source, gt)}</Badge>
                        {item.pinned ? <Badge variant="outline">{gt`Pinned`}</Badge> : null}
                        {!isEditing ? (
                          <span className="text-xs font-medium text-foreground">{item.title}</span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={!canEdit || busyAction !== null}
                          title={item.pinned ? gt`Unpin` : gt`Pin`}
                          onClick={() => {
                            const updated = currentItems.map((candidate) =>
                              candidate.id === item.id
                                ? { ...candidate, pinned: !candidate.pinned }
                                : candidate,
                            );
                            void runSave(
                              "toggle-pin",
                              currentSummary,
                              updated,
                              item.pinned ? gt`Unpinned memory item` : gt`Pinned memory item`,
                            );
                          }}
                        >
                          {item.pinned ? (
                            <PinOffIcon className="size-3.5" />
                          ) : (
                            <PinIcon className="size-3.5" />
                          )}
                        </Button>
                        {!isEditing ? (
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={!canEdit || busyAction !== null}
                            onClick={() => {
                              setEditingItemId(item.id);
                              setEditTitle(item.title);
                              setEditBody(item.body);
                            }}
                          >
                            {gt`Edit`}
                          </Button>
                        ) : null}
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={!canEdit || busyAction !== null}
                          title={gt`Remove item`}
                          onClick={() => {
                            const remaining = currentItems.filter(
                              (candidate) => candidate.id !== item.id,
                            );
                            void runSave(
                              "remove-item",
                              currentSummary,
                              remaining,
                              gt`Removed memory item`,
                            );
                          }}
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>
                    </div>

                    {isEditing ? (
                      <div className="space-y-2">
                        <Input
                          value={editTitle}
                          onChange={(event) => setEditTitle(event.target.value)}
                          placeholder={gt`Title`}
                        />
                        <Textarea
                          value={editBody}
                          rows={4}
                          onChange={(event) => setEditBody(event.target.value)}
                          placeholder={gt`Memory details`}
                        />
                        <div className="flex items-center justify-end gap-2">
                          <Button size="xs" variant="ghost" onClick={() => setEditingItemId(null)}>
                            {gt`Cancel`}
                          </Button>
                          <Button
                            size="xs"
                            disabled={
                              !canEdit ||
                              busyAction !== null ||
                              editTitle.trim().length === 0 ||
                              editBody.trim().length === 0
                            }
                            onClick={() => {
                              const nowIso = new Date().toISOString();
                              const updated = currentItems.map((candidate) =>
                                candidate.id === item.id
                                  ? {
                                      ...candidate,
                                      title: editTitle.trim(),
                                      body: editBody.trim(),
                                      source: "user" as const,
                                      pinned: true,
                                      updatedAt: nowIso,
                                    }
                                  : candidate,
                              );
                              void runSave(
                                "edit-item",
                                currentSummary,
                                updated,
                                gt`Updated memory item`,
                              ).then((ok) => {
                                if (ok) setEditingItemId(null);
                              });
                            }}
                          >
                            {gt`Save`}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <pre className="whitespace-pre-wrap font-sans text-xs text-muted-foreground">
                        {item.body}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="space-y-2 rounded-lg border border-dashed border-border/70 p-3">
            <span className="text-xs font-medium text-foreground">
              <T>Add memory note</T>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={newKind}
                onValueChange={(value) => {
                  if (
                    value === "goal" ||
                    value === "outcome" ||
                    value === "files" ||
                    value === "unfinished" ||
                    value === "note"
                  ) {
                    setNewKind(value);
                  }
                }}
              >
                <SelectTrigger className="w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="note">{gt`Note`}</SelectItem>
                  <SelectItem value="goal">{gt`Goal`}</SelectItem>
                  <SelectItem value="outcome">{gt`Outcome`}</SelectItem>
                  <SelectItem value="files">{gt`Files`}</SelectItem>
                  <SelectItem value="unfinished">{gt`Unfinished`}</SelectItem>
                </SelectPopup>
              </Select>
              <Input
                className="min-w-48 flex-1"
                value={newTitle}
                disabled={!canEdit || busyAction !== null}
                placeholder={gt`Short title (e.g. Architecture constraint)`}
                onChange={(event) => setNewTitle(event.target.value)}
              />
              <Button
                size="xs"
                variant={newPinned ? "secondary" : "ghost"}
                type="button"
                onClick={() => setNewPinned(!newPinned)}
              >
                <PinIcon className="size-3.5" />
                {newPinned ? gt`Pinned` : gt`Unpinned`}
              </Button>
            </div>
            <Textarea
              value={newBody}
              rows={2}
              disabled={!canEdit || busyAction !== null}
              placeholder={gt`Remember key setup steps, conventions, or next steps for future threads…`}
              onChange={(event) => setNewBody(event.target.value)}
            />
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="outline"
                disabled={
                  !canEdit ||
                  busyAction !== null ||
                  newTitle.trim().length === 0 ||
                  newBody.trim().length === 0
                }
                onClick={() => {
                  const item: ProjectMemoryItem = {
                    id: `user:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
                    kind: newKind,
                    title: newTitle.trim(),
                    body: newBody.trim(),
                    source: "user",
                    pinned: newPinned,
                    updatedAt: new Date().toISOString(),
                  };
                  void runSave(
                    "add-item",
                    currentSummary,
                    [...currentItems, item],
                    gt`Added project memory item`,
                  ).then((ok) => {
                    if (ok) {
                      setNewTitle("");
                      setNewBody("");
                    }
                  });
                }}
              >
                <PlusIcon />
                {gt`Add item`}
              </Button>
            </div>
          </div>
        </div>
      </SettingsSection>

      <Dialog
        open={summarizeConfirm !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSummarizeConfirm(null);
            setSummarizeModelSelection(null);
          }
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt`Summarize Codex history with AI model?`}</DialogTitle>
            <DialogDescription>
              {summarizeConfirm
                ? gt`This will send ${{ count: String(summarizeConfirm.excerptCount) }} session excerpt(s) (~${{ kb: String(Math.max(1, Math.round(summarizeConfirm.approxBytes / 1024))) }} KB) to ${{ provider: summarizeConfirm.provider ?? "provider" }} (${{ model: summarizeConfirm.model ?? "default" }}). Nothing is written to your repository.`
                : null}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  {gt`Model for this summary`}
                </span>
                <ProviderModelPicker
                  environmentId={activeMember.environmentId}
                  activeInstanceId={effectiveSummarizeSelection.instanceId}
                  model={effectiveSummarizeSelection.model}
                  lockedProvider={null}
                  instanceEntries={textGenerationTargets.entries}
                  modelOptionsByInstance={textGenerationModelOptionsByInstance}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  onInstanceModelChange={(instanceId, model) => {
                    const nextSelection = pickModelSelection(
                      effectiveSummarizeSelection,
                      instanceId,
                      model,
                    );
                    setSummarizeModelSelection(nextSelection);
                    void handleRequestSummarizePreview(nextSelection);
                  }}
                />
              </div>
              {summarizeConfirm &&
              !summarizeConfirm.canSummarize &&
              summarizeConfirm.unavailableReason ? (
                <p className="text-xs text-destructive">{summarizeConfirm.unavailableReason}</p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost">{gt`Cancel`}</Button>} />
            <Button
              disabled={busyAction !== null || !(summarizeConfirm?.canSummarize ?? false)}
              onClick={() => void handleConfirmSummarize()}
            >
              <FileTextIcon />
              {gt`Send excerpts & summarize`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
