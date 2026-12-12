import {
  IsoDateTime,
  ProjectId,
  ProjectMemoryItem,
  type ProjectMemoryDismissedSessionRef,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { decodeImportedTranscriptPayload } from "./AgentSessionScanner.ts";

const ProjectMemoryDbRow = Schema.Struct({
  projectId: ProjectId,
  summary: Schema.String,
  itemsJson: Schema.String,
  sessionCount: Schema.Number,
  lastExtractedAt: Schema.NullOr(IsoDateTime),
  lastSummarizedAt: Schema.NullOr(IsoDateTime),
  updatedAt: IsoDateTime,
});

const DismissedAgentSessionDbRow = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  providerSessionId: Schema.String,
  dismissedAt: Schema.String,
});

const ThreadProjectDbRow = Schema.Struct({
  projectId: ProjectId,
  historyOrigin: Schema.NullOr(Schema.String),
});

const RuntimePayloadDbRow = Schema.Struct({
  runtimePayloadJson: Schema.NullOr(Schema.String),
});

const decodeMemoryItems = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ProjectMemoryItem)),
);
const encodeMemoryItems = Schema.encodeSync(Schema.fromJsonString(Schema.Array(ProjectMemoryItem)));

const MAX_INJECTED_MEMORY_CHARS = 6000;
const IMPORT_THREAD_PREFIX = "import:";

export class ProjectMemoryStoreError extends Schema.TaggedError<ProjectMemoryStoreError>()(
  "ProjectMemoryStoreError",
  { operation: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Project memory store operation '${this.operation}' failed.`;
  }
}

export interface StoredProjectMemory {
  readonly projectId: ProjectId;
  readonly summary: string;
  readonly items: ReadonlyArray<ProjectMemoryItem>;
  readonly sessionCount: number;
  readonly lastExtractedAt: IsoDateTime | null;
  readonly lastSummarizedAt: IsoDateTime | null;
  readonly updatedAt: IsoDateTime;
}

export interface DismissedAgentSessionRecord {
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerSessionId: string;
  readonly dismissedAt: string;
}

export function formatProjectMemoryForPrompt(input: {
  readonly summary: string;
  readonly items: ReadonlyArray<ProjectMemoryItem>;
}): string {
  const sections: Array<string> = [];
  const trimmedSummary = input.summary.trim();
  if (trimmedSummary.length > 0) {
    sections.push(`Overview:\n${trimmedSummary}`);
  }
  const ordered = [
    ...input.items.filter((item) => item.pinned),
    ...input.items.filter((item) => !item.pinned),
  ];
  for (const item of ordered) {
    const title = item.title.trim();
    const body = item.body.trim();
    if (body.length === 0) continue;
    sections.push(`[${item.kind}] ${title}\n${body}`);
  }
  if (sections.length === 0) return "";
  const body = sections.join("\n\n");
  const clipped =
    body.length <= MAX_INJECTED_MEMORY_CHARS
      ? body
      : `${body.slice(0, MAX_INJECTED_MEMORY_CHARS - 20).trimEnd()}\n...(truncated)`;
  return [
    "<project_memory>",
    "Background project context from earlier sessions on this repository. Verify file paths and details before relying on them.",
    clipped,
    "</project_memory>",
  ].join("\n");
}

function parseImportThreadId(
  threadId: ThreadId,
): { readonly providerInstanceId: ProviderInstanceId; readonly providerSessionId: string } | null {
  if (!threadId.startsWith(IMPORT_THREAD_PREFIX)) return null;
  const rest = threadId.slice(IMPORT_THREAD_PREFIX.length);
  const separator = rest.indexOf(":");
  if (separator <= 0 || separator === rest.length - 1) return null;
  return {
    providerInstanceId: ProviderInstanceId.make(rest.slice(0, separator)),
    providerSessionId: rest.slice(separator + 1),
  };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const getMemory = Effect.fn("ProjectMemoryStore.getMemory")(function* (projectId: ProjectId) {
    const rows = yield* sql<typeof ProjectMemoryDbRow.Type>`
      SELECT
        project_id AS projectId,
        summary,
        items_json AS itemsJson,
        session_count AS sessionCount,
        last_extracted_at AS lastExtractedAt,
        last_summarized_at AS lastSummarizedAt,
        updated_at AS updatedAt
      FROM project_memories
      WHERE project_id = ${projectId}
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => new ProjectMemoryStoreError({ operation: "get", cause })),
    );
    const row = rows[0];
    if (row === undefined) return null;
    const decodedItems = decodeMemoryItems(row.itemsJson);
    return {
      projectId: row.projectId,
      summary: row.summary,
      items: Option.isSome(decodedItems) ? decodedItems.value : [],
      sessionCount: Math.max(0, Math.trunc(row.sessionCount)),
      lastExtractedAt: row.lastExtractedAt,
      lastSummarizedAt: row.lastSummarizedAt,
      updatedAt: row.updatedAt,
    } satisfies StoredProjectMemory;
  });

  const saveMemory = Effect.fn("ProjectMemoryStore.saveMemory")(function* (
    memory: StoredProjectMemory,
  ) {
    const itemsJson = encodeMemoryItems(memory.items);
    yield* sql`
      INSERT INTO project_memories (
        project_id,
        summary,
        items_json,
        session_count,
        last_extracted_at,
        last_summarized_at,
        updated_at
      ) VALUES (
        ${memory.projectId},
        ${memory.summary},
        ${itemsJson},
        ${Math.max(0, Math.trunc(memory.sessionCount))},
        ${memory.lastExtractedAt},
        ${memory.lastSummarizedAt},
        ${memory.updatedAt}
      )
      ON CONFLICT(project_id) DO UPDATE SET
        summary = excluded.summary,
        items_json = excluded.items_json,
        session_count = excluded.session_count,
        last_extracted_at = excluded.last_extracted_at,
        last_summarized_at = excluded.last_summarized_at,
        updated_at = excluded.updated_at
    `.pipe(Effect.mapError((cause) => new ProjectMemoryStoreError({ operation: "save", cause })));
  });

  const listDismissedForProject = Effect.fn("ProjectMemoryStore.listDismissedForProject")(
    function* (projectId: ProjectId) {
      return yield* sql<typeof DismissedAgentSessionDbRow.Type>`
        SELECT
          provider_instance_id AS providerInstanceId,
          provider_session_id AS providerSessionId,
          dismissed_at AS dismissedAt
        FROM dismissed_agent_sessions
        WHERE project_id = ${projectId}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(
          (cause) => new ProjectMemoryStoreError({ operation: "list-dismissed", cause }),
        ),
      );
    },
  );

  const countDismissedForProject = Effect.fn("ProjectMemoryStore.countDismissedForProject")(
    function* (projectId: ProjectId) {
      const rows = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count
        FROM dismissed_agent_sessions
        WHERE project_id = ${projectId}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(
          (cause) => new ProjectMemoryStoreError({ operation: "count-dismissed", cause }),
        ),
      );
      return Math.max(0, Math.trunc(rows[0]?.count ?? 0));
    },
  );

  const recordDismissedSession = Effect.fn("ProjectMemoryStore.recordDismissedSession")(
    function* (input: {
      readonly projectId: ProjectId;
      readonly providerInstanceId: ProviderInstanceId;
      readonly providerSessionId: string;
    }) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
      INSERT INTO dismissed_agent_sessions (
        project_id,
        provider_instance_id,
        provider_session_id,
        dismissed_at
      ) VALUES (
        ${input.projectId},
        ${input.providerInstanceId},
        ${input.providerSessionId},
        ${nowIso}
      )
      ON CONFLICT(project_id, provider_instance_id, provider_session_id) DO UPDATE SET
        dismissed_at = excluded.dismissed_at
    `.pipe(
        Effect.mapError(
          (cause) => new ProjectMemoryStoreError({ operation: "record-dismissed", cause }),
        ),
      );
    },
  );

  const dismissImportedThread = Effect.fn("ProjectMemoryStore.dismissImportedThread")(function* (
    threadId: ThreadId,
  ) {
    const threadRows = yield* sql<typeof ThreadProjectDbRow.Type>`
      SELECT
        project_id AS projectId,
        json_extract(payload_json, '$.historyOrigin') AS historyOrigin
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId}
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => new ProjectMemoryStoreError({ operation: "read-thread", cause })),
    );
    const threadRow = threadRows[0];
    if (threadRow === undefined) return;
    const isImported =
      threadRow.historyOrigin === "v1_import" || threadId.startsWith(IMPORT_THREAD_PREFIX);
    if (!isImported) return;

    const runtimeRows = yield* sql<typeof RuntimePayloadDbRow.Type>`
      SELECT runtime_payload_json AS runtimePayloadJson
      FROM provider_session_runtime
      WHERE thread_id = ${threadId}
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => new ProjectMemoryStoreError({ operation: "read-runtime", cause })),
    );

    const parsedFallback = parseImportThreadId(threadId);
    let recorded = false;
    const rawPayload = runtimeRows[0]?.runtimePayloadJson;
    if (typeof rawPayload === "string" && rawPayload.trim() !== "") {
      const parsedPayload = (() => {
        try {
          return JSON.parse(rawPayload) as unknown;
        } catch {
          return null;
        }
      })();
      const decoded = decodeImportedTranscriptPayload(parsedPayload);
      if (Option.isSome(decoded) && decoded.value.importedTranscripts) {
        for (const transcript of decoded.value.importedTranscripts) {
          yield* recordDismissedSession({
            projectId: threadRow.projectId,
            providerInstanceId: transcript.providerInstanceId,
            providerSessionId: transcript.providerSessionId,
          });
          recorded = true;
        }
      }
    }
    if (!recorded && parsedFallback !== null) {
      yield* recordDismissedSession({
        projectId: threadRow.projectId,
        providerInstanceId: parsedFallback.providerInstanceId,
        providerSessionId: parsedFallback.providerSessionId,
      });
    }
  });

  const restoreDismissedForProject = Effect.fn("ProjectMemoryStore.restoreDismissedForProject")(
    function* (
      projectId: ProjectId,
      sessions?: ReadonlyArray<ProjectMemoryDismissedSessionRef>,
    ): Effect.fn.Return<
      {
        readonly restoredCount: number;
        readonly restoredSessions: ReadonlyArray<ProjectMemoryDismissedSessionRef>;
      },
      ProjectMemoryStoreError
    > {
      const existingRows = yield* listDismissedForProject(projectId);
      if (existingRows.length === 0) {
        return { restoredCount: 0, restoredSessions: [] };
      }
      if (sessions === undefined) {
        yield* sql`
          DELETE FROM dismissed_agent_sessions
          WHERE project_id = ${projectId}
        `.pipe(
          Effect.mapError(
            (cause) => new ProjectMemoryStoreError({ operation: "restore-dismissed", cause }),
          ),
        );
        return {
          restoredCount: existingRows.length,
          restoredSessions: existingRows.map((row) => ({
            providerInstanceId: row.providerInstanceId,
            providerSessionId: row.providerSessionId,
          })),
        };
      }
      if (sessions.length === 0) {
        return { restoredCount: 0, restoredSessions: [] };
      }
      const existingKeys = new Set(
        existingRows.map((row) => `${row.providerInstanceId}\0${row.providerSessionId}`),
      );
      const seenRequested = new Set<string>();
      const targets: Array<ProjectMemoryDismissedSessionRef> = [];
      for (const session of sessions) {
        const key = `${session.providerInstanceId}\0${session.providerSessionId}`;
        if (existingKeys.has(key) && !seenRequested.has(key)) {
          seenRequested.add(key);
          targets.push(session);
        }
      }
      for (const target of targets) {
        yield* sql`
          DELETE FROM dismissed_agent_sessions
          WHERE project_id = ${projectId}
            AND provider_instance_id = ${target.providerInstanceId}
            AND provider_session_id = ${target.providerSessionId}
        `.pipe(
          Effect.mapError(
            (cause) => new ProjectMemoryStoreError({ operation: "restore-dismissed", cause }),
          ),
        );
      }
      return {
        restoredCount: targets.length,
        restoredSessions: targets,
      };
    },
  );

  const peekForNewThread = Effect.fn("ProjectMemoryStore.peekForNewThread")(function* (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
  }) {
    const delivered = yield* sql<{ readonly threadId: ThreadId }>`
      SELECT thread_id AS threadId
      FROM project_memory_thread_deliveries
      WHERE thread_id = ${input.threadId}
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(
        (cause) => new ProjectMemoryStoreError({ operation: "check-delivery", cause }),
      ),
    );
    if (delivered.length > 0) return "";
    const memory = yield* getMemory(input.projectId);
    if (memory === null) return "";
    return formatProjectMemoryForPrompt(memory);
  });

  const markDeliveredForThread = Effect.fn("ProjectMemoryStore.markDeliveredForThread")(
    function* (input: { readonly projectId: ProjectId; readonly threadId: ThreadId }) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO project_memory_thread_deliveries (
          thread_id,
          project_id,
          delivered_at
        ) VALUES (
          ${input.threadId},
          ${input.projectId},
          ${nowIso}
        )
        ON CONFLICT(thread_id) DO NOTHING
      `.pipe(
        Effect.mapError(
          (cause) => new ProjectMemoryStoreError({ operation: "mark-delivery", cause }),
        ),
      );
    },
  );

  return {
    getMemory,
    saveMemory,
    listDismissedForProject,
    countDismissedForProject,
    recordDismissedSession,
    dismissImportedThread,
    restoreDismissedForProject,
    peekForNewThread,
    markDeliveredForThread,
  };
});

export class ProjectMemoryStore extends Context.Service<
  ProjectMemoryStore,
  Effect.Success<typeof make>
>()("lde/project/ProjectMemoryStore") {}

export const layer = Layer.effect(ProjectMemoryStore, make);
