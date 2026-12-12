import {
  ProjectId,
  ProjectMemoryConsentRequiredError,
  ProjectMemoryError,
  ProjectMemoryNotFoundError,
  ThreadId,
  resolveProviderInstanceEnabled,
  type CodexProjectLatestSession,
  type ProjectMemoryDismissedSession,
  type ProjectMemoryExtractInput,
  type ProjectMemoryGetInput,
  type ProjectMemoryItem,
  type ProjectMemoryItemKind,
  type ProjectMemoryItemSource,
  type ProjectMemoryRestoreDismissedInput,
  type ProjectMemoryRestoreDismissedResult,
  type ProjectMemorySnapshot,
  type ProjectMemoryStartHereInput,
  type ProjectMemoryStartHereResult,
  type ProjectMemorySummarizeInput,
  type ProjectMemorySummarizePreviewInput,
  type ProjectMemorySummarizePreviewResult,
  type ProjectMemoryUpdateInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as AgentSessionImporter from "./AgentSessionImporter.ts";
import * as CodexMemoryExtractor from "./CodexMemoryExtractor.ts";
import * as ProjectMemoryStore from "./ProjectMemoryStore.ts";
import * as ProjectService from "./ProjectService.ts";

function buildSummarizePrompt(input: {
  readonly projectTitle: string;
  readonly excerptsPromptText: string;
  readonly existingItems: ReadonlyArray<ProjectMemoryItem>;
}): string {
  const existingNotes = input.existingItems
    .filter((item) => item.source === "user" || item.source === "agent" || item.pinned)
    .map((item) => `- [${item.kind}] ${item.title}: ${item.body}`)
    .join("\n");
  return [
    `Summarize the recent Codex CLI sessions for project "${input.projectTitle}" into a compact handoff memory for a coding agent starting a new thread.`,
    "Write concise plain text using short sections:",
    "1. Current Goal & Context",
    "2. What Changed & Current State",
    "3. Open / Next Steps",
    "Only cite file paths, symbols, commands, or outcomes stated in the excerpts below. Keep it under 220 words.",
    existingNotes.length > 0 ? `\nExisting pinned/user notes:\n${existingNotes}` : "",
    `\nRecent Codex session excerpts:\n${input.excerptsPromptText}`,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}

const make = Effect.gen(function* () {
  const memoryStore = yield* ProjectMemoryStore.ProjectMemoryStore;
  const codexExtractor = yield* CodexMemoryExtractor.CodexMemoryExtractor;
  const projects = yield* ProjectService.ProjectService;
  const importer = yield* AgentSessionImporter.AgentSessionImporter;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;

  const requireProject = Effect.fn("ProjectMemoryService.requireProject")(function* (
    projectId: ProjectId,
    operation:
      | "get"
      | "extract"
      | "update"
      | "summarize"
      | "start-here"
      | "restore-dismissed"
      | "append",
  ) {
    return yield* projects.getById(projectId).pipe(
      Effect.mapError((cause) => new ProjectMemoryError({ operation, cause })),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new ProjectMemoryNotFoundError({ projectId })),
          onSome: Effect.succeed,
        }),
      ),
    );
  });

  const buildLatestSessionSnapshot = Effect.fn("ProjectMemoryService.buildLatestSessionSnapshot")(
    function* (
      projectId: ProjectId,
      latest: CodexMemoryExtractor.ExtractedCodexSession | null,
      dismissedRows: ReadonlyArray<ProjectMemoryStore.DismissedAgentSessionRecord>,
    ): Effect.fn.Return<CodexProjectLatestSession | null> {
      if (latest === null) return null;
      const candidateThreadId = ThreadId.make(
        `import:${latest.providerInstanceId}:${latest.providerSessionId}`,
      );
      const existingThread = yield* orchestrator
        .getThreadRecords(candidateThreadId, [])
        .pipe(Effect.option);
      const isLiveImported =
        Option.isSome(existingThread) &&
        existingThread.value.thread.projectId === projectId &&
        existingThread.value.thread.deletedAt === null;
      const isDismissed = dismissedRows.some(
        (row) =>
          row.providerInstanceId === latest.providerInstanceId &&
          row.providerSessionId === latest.providerSessionId,
      );
      return {
        providerInstanceId: latest.providerInstanceId,
        providerSessionId: latest.providerSessionId,
        title: latest.title,
        model: latest.model,
        updatedAt: latest.updatedAt,
        branch: latest.branch,
        cwd: latest.cwd,
        archived: latest.archived,
        alreadyImported: isLiveImported,
        dismissed: isDismissed,
        threadId: isLiveImported ? candidateThreadId : null,
        source: latest.source,
      };
    },
  );

  const buildSnapshot = Effect.fn("ProjectMemoryService.buildSnapshot")(function* (input: {
    readonly projectId: ProjectId;
    readonly stored: ProjectMemoryStore.StoredProjectMemory | null;
    readonly extraction: CodexMemoryExtractor.CodexProjectMemoryExtraction;
    readonly dismissedRows: ReadonlyArray<ProjectMemoryStore.DismissedAgentSessionRecord>;
  }): Effect.fn.Return<ProjectMemorySnapshot> {
    const latestCodexSession = yield* buildLatestSessionSnapshot(
      input.projectId,
      input.extraction.latestSession,
      input.dismissedRows,
    );
    const sessionsByKey = new Map(
      input.extraction.sessions.map((session) => [
        `${session.providerInstanceId}\0${session.providerSessionId}`,
        session,
      ]),
    );
    const dismissedSessions: ReadonlyArray<ProjectMemoryDismissedSession> = input.dismissedRows
      .map((row) => {
        const matched = sessionsByKey.get(`${row.providerInstanceId}\0${row.providerSessionId}`);
        return {
          providerInstanceId: row.providerInstanceId,
          providerSessionId: row.providerSessionId,
          title: matched?.title ?? null,
          updatedAt: matched?.updatedAt ?? null,
          dismissedAt: row.dismissedAt,
        } satisfies ProjectMemoryDismissedSession;
      })
      .toSorted((left, right) => right.dismissedAt.localeCompare(left.dismissedAt));
    return {
      projectId: input.projectId,
      summary: input.stored?.summary ?? "",
      items: input.stored?.items ?? [],
      sessionCount: Math.max(input.stored?.sessionCount ?? 0, input.extraction.sessionCount),
      dismissedCount: input.dismissedRows.length,
      dismissedSessions,
      lastExtractedAt: input.stored?.lastExtractedAt ?? null,
      lastSummarizedAt: input.stored?.lastSummarizedAt ?? null,
      latestCodexSession,
      updatedAt: input.stored?.updatedAt ?? null,
    };
  });

  const mergeAndSaveExtraction = Effect.fn("ProjectMemoryService.mergeAndSaveExtraction")(
    function* (input: {
      readonly projectId: ProjectId;
      readonly stored: ProjectMemoryStore.StoredProjectMemory | null;
      readonly extraction: CodexMemoryExtractor.CodexProjectMemoryExtraction;
    }) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const mergedItems = CodexMemoryExtractor.mergeExtractedMemoryItems({
        extractedItems: input.extraction.extractedItems,
        existingItems: input.stored?.items ?? [],
      });
      const previousDeterministic =
        input.stored === null
          ? ""
          : CodexMemoryExtractor.buildDeterministicProjectMemorySummary(input.stored.items);
      const shouldUpdateSummary =
        input.stored === null ||
        input.stored.summary.trim().length === 0 ||
        (input.stored.lastSummarizedAt === null &&
          input.stored.summary.trim() === previousDeterministic.trim());
      const nextSummary = shouldUpdateSummary
        ? CodexMemoryExtractor.buildDeterministicProjectMemorySummary(mergedItems)
        : input.stored.summary;
      const nextStored: ProjectMemoryStore.StoredProjectMemory = {
        projectId: input.projectId,
        summary: nextSummary,
        items: mergedItems,
        sessionCount: input.extraction.sessionCount,
        lastExtractedAt: nowIso,
        lastSummarizedAt: input.stored?.lastSummarizedAt ?? null,
        updatedAt: nowIso,
      };
      yield* memoryStore.saveMemory(nextStored);
      return nextStored;
    },
  );

  const get = Effect.fn("ProjectMemoryService.get")(function* (input: ProjectMemoryGetInput) {
    const project = yield* requireProject(input.projectId, "get");
    const [existingStored, dismissedRows, extraction] = yield* Effect.all([
      memoryStore
        .getMemory(input.projectId)
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "get", cause }))),
      memoryStore
        .listDismissedForProject(input.projectId)
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "get", cause }))),
      codexExtractor
        .scanProjectCodexHistory({ workspaceRoot: project.workspaceRoot })
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "get", cause }))),
    ]);
    // Populate initial deterministic Codex memory automatically on first inspection when sessions exist.
    const stored =
      existingStored === null && extraction.sessionCount > 0
        ? yield* mergeAndSaveExtraction({
            projectId: input.projectId,
            stored: null,
            extraction,
          }).pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "get", cause })))
        : existingStored;
    return yield* buildSnapshot({
      projectId: input.projectId,
      stored,
      extraction,
      dismissedRows,
    });
  });

  const extract = Effect.fn("ProjectMemoryService.extract")(function* (
    input: ProjectMemoryExtractInput,
  ) {
    const project = yield* requireProject(input.projectId, "extract");
    const [existingStored, dismissedRows, extraction] = yield* Effect.all([
      memoryStore
        .getMemory(input.projectId)
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "extract", cause }))),
      memoryStore
        .listDismissedForProject(input.projectId)
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "extract", cause }))),
      codexExtractor
        .scanProjectCodexHistory({
          workspaceRoot: project.workspaceRoot,
          ...(input.limitSessions === undefined ? {} : { limitSessions: input.limitSessions }),
        })
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "extract", cause }))),
    ]);
    const stored = yield* mergeAndSaveExtraction({
      projectId: input.projectId,
      stored: existingStored,
      extraction,
    }).pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "extract", cause })));
    return yield* buildSnapshot({
      projectId: input.projectId,
      stored,
      extraction,
      dismissedRows,
    });
  });

  const update = Effect.fn("ProjectMemoryService.update")(function* (
    input: ProjectMemoryUpdateInput,
  ) {
    const project = yield* requireProject(input.projectId, "update");
    const [existingStored, dismissedRows, extraction] = yield* Effect.all([
      memoryStore
        .getMemory(input.projectId)
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "update", cause }))),
      memoryStore
        .listDismissedForProject(input.projectId)
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "update", cause }))),
      codexExtractor
        .scanProjectCodexHistory({ workspaceRoot: project.workspaceRoot, limitSessions: 5 })
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "update", cause }))),
    ]);
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const cleanedItems = input.items.filter(
      (item) => item.title.trim().length > 0 && item.body.trim().length > 0,
    );
    const nextSummary =
      input.summary !== undefined
        ? input.summary.trim()
        : (existingStored?.summary ??
          CodexMemoryExtractor.buildDeterministicProjectMemorySummary(cleanedItems));
    const nextStored: ProjectMemoryStore.StoredProjectMemory = {
      projectId: input.projectId,
      summary: nextSummary,
      items: cleanedItems,
      sessionCount: Math.max(existingStored?.sessionCount ?? 0, extraction.sessionCount),
      lastExtractedAt: existingStored?.lastExtractedAt ?? null,
      lastSummarizedAt: existingStored?.lastSummarizedAt ?? null,
      updatedAt: nowIso,
    };
    yield* memoryStore
      .saveMemory(nextStored)
      .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "update", cause })));
    return yield* buildSnapshot({
      projectId: input.projectId,
      stored: nextStored,
      extraction,
      dismissedRows,
    });
  });

  const appendItem = Effect.fn("ProjectMemoryService.appendItem")(function* (input: {
    readonly projectId: ProjectId;
    readonly kind: ProjectMemoryItemKind;
    readonly title: string;
    readonly body: string;
    readonly source: ProjectMemoryItemSource;
    readonly pinned?: boolean;
  }) {
    const project = yield* requireProject(input.projectId, "append");
    const [existingStored, dismissedRows, extraction] = yield* Effect.all([
      memoryStore
        .getMemory(input.projectId)
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "append", cause }))),
      memoryStore
        .listDismissedForProject(input.projectId)
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "append", cause }))),
      codexExtractor
        .scanProjectCodexHistory({ workspaceRoot: project.workspaceRoot, limitSessions: 5 })
        .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "append", cause }))),
    ]);
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const suffix = Math.floor((yield* Random.next) * 1e9).toString(36);
    const newItem: ProjectMemoryItem = {
      id: `${input.source}:${DateTime.toEpochMillis(now)}-${suffix}`,
      kind: input.kind,
      title: input.title.trim(),
      body: input.body.trim(),
      source: input.source,
      pinned: input.pinned ?? false,
      updatedAt: nowIso,
    };
    const nextItems = [...(existingStored?.items ?? []), newItem];
    const nextSummary =
      existingStored && existingStored.summary.trim().length > 0
        ? existingStored.summary
        : CodexMemoryExtractor.buildDeterministicProjectMemorySummary(nextItems);
    const nextStored: ProjectMemoryStore.StoredProjectMemory = {
      projectId: input.projectId,
      summary: nextSummary,
      items: nextItems,
      sessionCount: Math.max(existingStored?.sessionCount ?? 0, extraction.sessionCount),
      lastExtractedAt: existingStored?.lastExtractedAt ?? null,
      lastSummarizedAt: existingStored?.lastSummarizedAt ?? null,
      updatedAt: nowIso,
    };
    yield* memoryStore
      .saveMemory(nextStored)
      .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "append", cause })));
    return yield* buildSnapshot({
      projectId: input.projectId,
      stored: nextStored,
      extraction,
      dismissedRows,
    });
  });

  const resolveSummaryModelSelection = Effect.fn(
    "ProjectMemoryService.resolveSummaryModelSelection",
  )(function* (requested?: ProjectMemorySummarizePreviewInput["modelSelection"]) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError((cause) => new ProjectMemoryError({ operation: "summarize", cause })),
    );
    const candidate = requested ?? settings.textGenerationModelSelection;
    const instance = settings.providerInstances[candidate.instanceId];
    const enabled = instance === undefined ? true : resolveProviderInstanceEnabled(instance);
    return {
      selection: enabled ? candidate : null,
      providerLabel: instance?.driver ?? candidate.instanceId,
      unavailableReason: enabled
        ? null
        : `Provider instance '${candidate.instanceId}' is disabled.`,
    };
  });

  const summarizePreview = Effect.fn("ProjectMemoryService.summarizePreview")(function* (
    input: ProjectMemorySummarizePreviewInput,
  ): Effect.fn.Return<
    ProjectMemorySummarizePreviewResult,
    ProjectMemoryNotFoundError | ProjectMemoryError
  > {
    const project = yield* requireProject(input.projectId, "summarize");
    const [resolved, extraction] = yield* Effect.all([
      resolveSummaryModelSelection(input.modelSelection),
      codexExtractor
        .scanProjectCodexHistory({ workspaceRoot: project.workspaceRoot })
        .pipe(
          Effect.mapError((cause) => new ProjectMemoryError({ operation: "summarize", cause })),
        ),
    ]);
    const unavailableReason =
      resolved.unavailableReason ??
      (extraction.excerptCount === 0 ? "No Codex sessions were found for this project." : null);
    return {
      projectId: input.projectId,
      provider: resolved.selection?.instanceId ?? resolved.providerLabel ?? null,
      model: resolved.selection?.model ?? null,
      modelSelection: resolved.selection,
      excerptCount: extraction.excerptCount,
      approxBytes: extraction.approxExcerptBytes,
      canSummarize: resolved.selection !== null && extraction.excerptCount > 0,
      unavailableReason,
    };
  });

  const summarize = Effect.fn("ProjectMemoryService.summarize")(function* (
    input: ProjectMemorySummarizeInput,
  ) {
    const project = yield* requireProject(input.projectId, "summarize");
    if (!input.confirmProviderShare) {
      return yield* new ProjectMemoryConsentRequiredError({ projectId: input.projectId });
    }
    const [resolved, existingStored, dismissedRows, extraction] = yield* Effect.all([
      resolveSummaryModelSelection(input.modelSelection),
      memoryStore
        .getMemory(input.projectId)
        .pipe(
          Effect.mapError((cause) => new ProjectMemoryError({ operation: "summarize", cause })),
        ),
      memoryStore
        .listDismissedForProject(input.projectId)
        .pipe(
          Effect.mapError((cause) => new ProjectMemoryError({ operation: "summarize", cause })),
        ),
      codexExtractor
        .scanProjectCodexHistory({ workspaceRoot: project.workspaceRoot })
        .pipe(
          Effect.mapError((cause) => new ProjectMemoryError({ operation: "summarize", cause })),
        ),
    ]);
    if (resolved.selection === null) {
      return yield* new ProjectMemoryError({
        operation: "summarize",
        cause: new Error(resolved.unavailableReason ?? "No text generation model is available."),
      });
    }
    if (extraction.excerptCount === 0) {
      return yield* new ProjectMemoryError({
        operation: "summarize",
        cause: new Error("No Codex session excerpts are available to summarize."),
      });
    }
    const baseItems = CodexMemoryExtractor.mergeExtractedMemoryItems({
      extractedItems: extraction.extractedItems,
      existingItems: existingStored?.items ?? [],
    });
    const prompt = buildSummarizePrompt({
      projectTitle: project.title,
      excerptsPromptText: extraction.excerptsPromptText,
      existingItems: baseItems,
    });
    const generated = yield* textGeneration
      .generateTranscriptionPostProcessing({
        cwd: project.workspaceRoot,
        prompt,
        modelSelection: resolved.selection,
      })
      .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "summarize", cause })));

    const summaryText = generated.transcription.trim();
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const modelSummaryItem: ProjectMemoryItem = {
      id: "codex:model_summary",
      kind: "model_summary",
      title: `Model Summary (${resolved.selection.model})`,
      body: summaryText,
      source: "model_summary",
      pinned: true,
      updatedAt: nowIso,
      sessionIds: extraction.sessions.slice(0, 8).map((session) => session.providerSessionId),
    };
    const withoutOldModelSummary = baseItems.filter((item) => item.id !== "codex:model_summary");
    const nextStored: ProjectMemoryStore.StoredProjectMemory = {
      projectId: input.projectId,
      summary: summaryText,
      items: [modelSummaryItem, ...withoutOldModelSummary],
      sessionCount: extraction.sessionCount,
      lastExtractedAt: nowIso,
      lastSummarizedAt: nowIso,
      updatedAt: nowIso,
    };
    yield* memoryStore
      .saveMemory(nextStored)
      .pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "summarize", cause })));
    return yield* buildSnapshot({
      projectId: input.projectId,
      stored: nextStored,
      extraction,
      dismissedRows,
    });
  });

  const startHere = Effect.fn("ProjectMemoryService.startHere")(function* (
    input: ProjectMemoryStartHereInput,
  ): Effect.fn.Return<
    ProjectMemoryStartHereResult,
    ProjectMemoryNotFoundError | ProjectMemoryError
  > {
    const project = yield* requireProject(input.projectId, "start-here");
    const [existingStored, dismissedRows, extraction] = yield* Effect.all([
      memoryStore
        .getMemory(input.projectId)
        .pipe(
          Effect.mapError((cause) => new ProjectMemoryError({ operation: "start-here", cause })),
        ),
      memoryStore
        .listDismissedForProject(input.projectId)
        .pipe(
          Effect.mapError((cause) => new ProjectMemoryError({ operation: "start-here", cause })),
        ),
      codexExtractor
        .scanProjectCodexHistory({ workspaceRoot: project.workspaceRoot })
        .pipe(
          Effect.mapError((cause) => new ProjectMemoryError({ operation: "start-here", cause })),
        ),
    ]);
    const stored = yield* mergeAndSaveExtraction({
      projectId: input.projectId,
      stored: existingStored,
      extraction,
    }).pipe(Effect.mapError((cause) => new ProjectMemoryError({ operation: "start-here", cause })));

    let snapshot = yield* buildSnapshot({
      projectId: input.projectId,
      stored,
      extraction,
      dismissedRows,
    });
    const latest = snapshot.latestCodexSession;
    if (latest !== null && latest.threadId !== null) {
      return {
        threadId: latest.threadId,
        imported: false,
        snapshot,
      };
    }
    if (
      latest !== null &&
      extraction.latestSession !== null &&
      input.importLatestSession !== false &&
      !latest.dismissed
    ) {
      const importedResult = yield* importer
        .importExternalCodexSession({
          projectId: input.projectId,
          session: extraction.latestSession,
        })
        .pipe(
          Effect.mapError((cause) => new ProjectMemoryError({ operation: "start-here", cause })),
        );
      if (importedResult.imported) {
        snapshot = yield* buildSnapshot({
          projectId: input.projectId,
          stored,
          extraction,
          dismissedRows,
        });
        return {
          threadId: importedResult.threadId,
          imported: true,
          snapshot,
        };
      }
    }

    return {
      threadId: null,
      imported: false,
      snapshot,
    };
  });

  const restoreDismissed = Effect.fn("ProjectMemoryService.restoreDismissed")(function* (
    input: ProjectMemoryRestoreDismissedInput,
  ): Effect.fn.Return<
    ProjectMemoryRestoreDismissedResult,
    ProjectMemoryNotFoundError | ProjectMemoryError
  > {
    const project = yield* requireProject(input.projectId, "restore-dismissed");
    const restored = yield* memoryStore
      .restoreDismissedForProject(input.projectId, input.sessions)
      .pipe(
        Effect.mapError(
          (cause) => new ProjectMemoryError({ operation: "restore-dismissed", cause }),
        ),
      );
    let extraction = yield* codexExtractor
      .scanProjectCodexHistory({ workspaceRoot: project.workspaceRoot })
      .pipe(
        Effect.mapError(
          (cause) => new ProjectMemoryError({ operation: "restore-dismissed", cause }),
        ),
      );

    let importedCount = 0;
    if (input.reimport === true && restored.restoredCount > 0) {
      const codexByKey = new Map(
        extraction.sessions.map((session) => [
          `${session.providerInstanceId}\0${session.providerSessionId}`,
          session,
        ]),
      );
      let hasUnmatchedRestored = false;
      for (const sessionRef of restored.restoredSessions) {
        const matchedCodex = codexByKey.get(
          `${sessionRef.providerInstanceId}\0${sessionRef.providerSessionId}`,
        );
        if (matchedCodex !== undefined) {
          const imported = yield* importer
            .importExternalCodexSession({ projectId: input.projectId, session: matchedCodex })
            .pipe(
              Effect.mapError(
                (cause) => new ProjectMemoryError({ operation: "restore-dismissed", cause }),
              ),
            );
          if (imported.imported) importedCount += 1;
        } else {
          hasUnmatchedRestored = true;
        }
      }
      if (hasUnmatchedRestored || input.sessions === undefined) {
        const recent = yield* importer
          .importRecentAgentThreads({
            projectId: input.projectId,
            includeDismissed: false,
          })
          .pipe(
            Effect.mapError(
              (cause) => new ProjectMemoryError({ operation: "restore-dismissed", cause }),
            ),
          );
        importedCount += recent.importedCount;
      }
    }

    const [stored, dismissedRows] = yield* Effect.all([
      memoryStore
        .getMemory(input.projectId)
        .pipe(
          Effect.mapError(
            (cause) => new ProjectMemoryError({ operation: "restore-dismissed", cause }),
          ),
        ),
      memoryStore
        .listDismissedForProject(input.projectId)
        .pipe(
          Effect.mapError(
            (cause) => new ProjectMemoryError({ operation: "restore-dismissed", cause }),
          ),
        ),
    ]);
    return {
      restoredCount: restored.restoredCount,
      importedCount,
      snapshot: yield* buildSnapshot({
        projectId: input.projectId,
        stored,
        extraction,
        dismissedRows,
      }),
    };
  });

  return {
    get,
    extract,
    update,
    appendItem,
    summarizePreview,
    summarize,
    startHere,
    restoreDismissed,
  };
});

export class ProjectMemoryService extends Context.Service<
  ProjectMemoryService,
  Effect.Success<typeof make>
>()("lde/project/ProjectMemoryService") {}

export const layer = Layer.effect(ProjectMemoryService, make);
