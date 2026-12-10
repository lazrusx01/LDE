import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  EventId,
  ModelSelection,
  ProjectId,
  ProjectMemoryConsentRequiredError,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect, it } from "@effect/vitest";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as CodexMemoryExtractor from "./CodexMemoryExtractor.ts";
import * as AgentSessionImporter from "./AgentSessionImporter.ts";
import * as ProjectMemoryService from "./ProjectMemoryService.ts";
import * as ProjectMemoryStore from "./ProjectMemoryStore.ts";
import * as ProjectService from "./ProjectService.ts";

describe("ProjectMemoryService", () => {
  it.effect(
    "requires explicit consent before model summarization, persists edits, starts from latest session, and gates first-turn injection",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "project-memory-svc-" });
        const repoDir = path.join(tempRoot, "repo");
        const codexHome = path.join(tempRoot, "codex-home");
        yield* fs.makeDirectory(repoDir, { recursive: true });
        const sessionId = "44444444-4444-4444-8444-444444444444";
        const sessionsDir = path.join(codexHome, "sessions", "2026", "08", "10");
        yield* fs.makeDirectory(sessionsDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(sessionsDir, `rollout-2026-08-10T09-00-00-${sessionId}.jsonl`),
          [
            JSON.stringify({
              timestamp: "2026-08-10T09:00:00.000Z",
              type: "session_meta",
              payload: { id: sessionId, cwd: repoDir },
            }),
            JSON.stringify({
              timestamp: "2026-08-10T09:00:01.000Z",
              type: "turn_context",
              payload: { model: "gpt-5.4", cwd: repoDir },
            }),
            JSON.stringify({
              timestamp: "2026-08-10T09:00:02.000Z",
              type: "event_msg",
              payload: { type: "user_message", message: "Implement server-side project memory" },
            }),
            JSON.stringify({
              timestamp: "2026-08-10T09:01:00.000Z",
              type: "event_msg",
              payload: {
                type: "patch_apply_end",
                success: true,
                changes: { [path.join(repoDir, "src/memory.ts")]: { type: "add" } },
              },
            }),
            JSON.stringify({
              timestamp: "2026-08-10T09:02:00.000Z",
              type: "event_msg",
              payload: {
                type: "task_complete",
                last_agent_message: "Finished SQLite table and waiting on UI tests.",
              },
            }),
          ].join("\n") + "\n",
        );

        const projectId = ProjectId.make("proj-memory-1");
        const now = DateTime.makeUnsafe("2026-08-10T09:10:00.000Z");
        let capturedSummarizePrompt = "";
        let importedExternalCalled = false;

        const fakeProject = {
          id: projectId,
          title: "Memory Repo",
          hasCustomTitle: false,
          workspaceRoot: repoDir,
          defaultModelSelection: null,
          defaultThreadEnvMode: "local" as const,
          autoPull: false,
          faviconPath: null,
          projectIcon: null,
          scripts: [],
          trackedFolders: [],
          pinnedAt: null,
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        };

        const dbLayer = SqlitePersistence.layerMemory;
        const envLayer = Layer.mergeAll(
          NodeServices.layer,
          Layer.succeed(HostProcess.HomeDirectory, tempRoot),
          Layer.succeed(HostProcess.Environment, { ...process.env, CODEX_HOME: codexHome }),
        );
        const settingsLayer = ServerSettings.layerTest({});
        const storeLayer = ProjectMemoryStore.layer.pipe(Layer.provideMerge(dbLayer));
        const extractorLayer = CodexMemoryExtractor.layer.pipe(
          Layer.provideMerge(settingsLayer),
          Layer.provideMerge(envLayer),
        );

        const liveLayer = ProjectMemoryService.layer.pipe(
          Layer.provideMerge(storeLayer),
          Layer.provideMerge(extractorLayer),
          Layer.provideMerge(
            Layer.mock(ProjectService.ProjectService)({
              getById: () => Effect.succeed({ _tag: "Some", value: fakeProject } as never),
            }),
          ),
          Layer.provideMerge(
            Layer.mock(AgentSessionImporter.AgentSessionImporter)({
              importRecentAgentThreads: () => Effect.succeed({ importedCount: 0, skippedCount: 0 }),
              importExternalCodexSession: ({ projectId: pid, session }) =>
                Effect.sync(() => {
                  importedExternalCalled = true;
                  return {
                    threadId: ThreadId.make(
                      `import:${session.providerInstanceId}:${session.providerSessionId}`,
                    ),
                    imported: pid === projectId,
                  };
                }),
            }),
          ),
          Layer.provideMerge(
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: () => Effect.fail({ _tag: "NotFound" } as never),
            }),
          ),
          Layer.provideMerge(
            Layer.mock(TextGeneration.TextGeneration)({
              generateTranscriptionPostProcessing: (input) =>
                Effect.sync(() => {
                  capturedSummarizePrompt = input.prompt;
                  return { transcription: "Goal: implement memory. Next: UI tests." };
                }),
            }),
          ),
          Layer.provideMerge(settingsLayer),
          Layer.provideMerge(dbLayer),
        );

        yield* Effect.gen(function* () {
          const service = yield* ProjectMemoryService.ProjectMemoryService;
          const store = yield* ProjectMemoryStore.ProjectMemoryStore;

          const initial = yield* service.get({ projectId });
          expect(initial.sessionCount).toBe(1);
          expect(initial.items.some((item) => item.kind === "goal")).toBe(true);
          expect(initial.latestCodexSession?.providerSessionId).toBe(sessionId);

          const preview = yield* service.summarizePreview({ projectId });
          expect(preview.canSummarize).toBe(true);
          expect(preview.modelSelection?.model).toBeTruthy();
          expect(preview.excerptCount).toBe(1);
          expect(preview.approxBytes).toBeGreaterThan(20);

          const consentExit = yield* Effect.exit(
            service.summarize({ projectId, confirmProviderShare: false }),
          );
          expect(consentExit._tag).toBe("Failure");
          if (consentExit._tag === "Failure") {
            expect(consentExit.cause.toString()).toContain("ProjectMemoryConsentRequiredError");
          }
          expect(capturedSummarizePrompt).toBe("");

          const summarized = yield* service.summarize({
            projectId,
            confirmProviderShare: true,
          });
          expect(capturedSummarizePrompt).toContain("Implement server-side project memory");
          expect(summarized.summary).toBe("Goal: implement memory. Next: UI tests.");
          expect(summarized.items.some((item) => item.kind === "model_summary")).toBe(true);

          const started = yield* service.startHere({ projectId, importLatestSession: true });
          expect(importedExternalCalled).toBe(true);
          expect(started.imported).toBe(true);
          expect(started.threadId).toBe(ThreadId.make(`import:codex:${sessionId}`));

          // First turn injects <project_memory> once per thread
          const threadId = ThreadId.make("thread-fresh-1");
          const firstPeek = yield* store.peekForNewThread({ projectId, threadId });
          expect(firstPeek).toContain("<project_memory>");
          expect(firstPeek).toContain("Goal: implement memory. Next: UI tests.");
          yield* store.markDeliveredForThread({ projectId, threadId });
          const secondPeek = yield* store.peekForNewThread({ projectId, threadId });
          expect(secondPeek).toBe("");

          // Selective dismissal & one-click restore + re-import
          const otherSessionId = "55555555-5555-4555-8555-555555555555";
          yield* store.recordDismissedSession({
            projectId,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerSessionId: sessionId,
          });
          yield* store.recordDismissedSession({
            projectId,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerSessionId: otherSessionId,
          });
          const withDismissed = yield* service.get({ projectId });
          expect(withDismissed.dismissedCount).toBe(2);
          expect(
            withDismissed.dismissedSessions.find((s) => s.providerSessionId === sessionId)?.title,
          ).toBe("Implement server-side project memory");

          importedExternalCalled = false;
          const restoredOne = yield* service.restoreDismissed({
            projectId,
            sessions: [
              {
                providerInstanceId: ProviderInstanceId.make("codex"),
                providerSessionId: sessionId,
              },
            ],
            reimport: true,
          });
          expect(restoredOne.restoredCount).toBe(1);
          expect(restoredOne.importedCount).toBe(1);
          expect(importedExternalCalled).toBe(true);
          expect(restoredOne.snapshot.dismissedCount).toBe(1);
          expect(restoredOne.snapshot.dismissedSessions[0]?.providerSessionId).toBe(otherSessionId);

          const restoredRemaining = yield* service.restoreDismissed({ projectId });
          expect(restoredRemaining.restoredCount).toBe(1);
          expect(restoredRemaining.importedCount).toBe(0);
          expect((yield* store.listDismissedForProject(projectId)).length).toBe(0);
        }).pipe(Effect.provide(liveLayer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

void CommandId;
void DEFAULT_PROVIDER_INTERACTION_MODE;
void DEFAULT_RUNTIME_MODE;
void EventId;
void ModelSelection;
void ProjectMemoryConsentRequiredError;
void ProviderDriverKind;
void EventSink;
void ProjectStore;
void ProjectionStore;
void ProviderSessionRuntime;
