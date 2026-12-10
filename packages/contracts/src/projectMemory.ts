import * as Schema from "effect/Schema";
import { AgentSessionImportSource } from "./agentSessions.ts";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const ProjectMemoryItemKind = Schema.Literals([
  "goal",
  "outcome",
  "files",
  "unfinished",
  "note",
  "model_summary",
]);
export type ProjectMemoryItemKind = typeof ProjectMemoryItemKind.Type;

export const ProjectMemoryItemSource = Schema.Literals([
  "codex_extract",
  "model_summary",
  "user",
  "agent",
]);
export type ProjectMemoryItemSource = typeof ProjectMemoryItemSource.Type;

export const ProjectMemoryItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: ProjectMemoryItemKind,
  title: TrimmedNonEmptyString,
  body: TrimmedNonEmptyString,
  source: ProjectMemoryItemSource,
  pinned: Schema.Boolean,
  updatedAt: IsoDateTime,
  sessionIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type ProjectMemoryItem = typeof ProjectMemoryItem.Type;

export const CodexProjectLatestSession = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  providerSessionId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  model: Schema.NullOr(TrimmedNonEmptyString),
  updatedAt: IsoDateTime,
  branch: Schema.NullOr(TrimmedNonEmptyString),
  cwd: TrimmedNonEmptyString,
  archived: Schema.Boolean,
  alreadyImported: Schema.Boolean,
  dismissed: Schema.Boolean,
  threadId: Schema.NullOr(ThreadId),
  source: AgentSessionImportSource,
});
export type CodexProjectLatestSession = typeof CodexProjectLatestSession.Type;

export const ProjectMemoryDismissedSessionRef = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  providerSessionId: TrimmedNonEmptyString,
});
export type ProjectMemoryDismissedSessionRef = typeof ProjectMemoryDismissedSessionRef.Type;

export const ProjectMemoryDismissedSession = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  providerSessionId: TrimmedNonEmptyString,
  title: Schema.NullOr(TrimmedNonEmptyString),
  updatedAt: Schema.NullOr(IsoDateTime),
  dismissedAt: IsoDateTime,
});
export type ProjectMemoryDismissedSession = typeof ProjectMemoryDismissedSession.Type;

export const ProjectMemorySnapshot = Schema.Struct({
  projectId: ProjectId,
  summary: Schema.String,
  items: Schema.Array(ProjectMemoryItem),
  sessionCount: NonNegativeInt,
  dismissedCount: NonNegativeInt,
  dismissedSessions: Schema.Array(ProjectMemoryDismissedSession),
  lastExtractedAt: Schema.NullOr(IsoDateTime),
  lastSummarizedAt: Schema.NullOr(IsoDateTime),
  latestCodexSession: Schema.NullOr(CodexProjectLatestSession),
  updatedAt: Schema.NullOr(IsoDateTime),
});
export type ProjectMemorySnapshot = typeof ProjectMemorySnapshot.Type;

export const ProjectMemoryGetInput = Schema.Struct({
  projectId: ProjectId,
});
export type ProjectMemoryGetInput = typeof ProjectMemoryGetInput.Type;

export const ProjectMemoryExtractInput = Schema.Struct({
  projectId: ProjectId,
  limitSessions: Schema.optional(NonNegativeInt),
});
export type ProjectMemoryExtractInput = typeof ProjectMemoryExtractInput.Type;

export const ProjectMemoryUpdateInput = Schema.Struct({
  projectId: ProjectId,
  summary: Schema.optional(Schema.String),
  items: Schema.Array(ProjectMemoryItem),
});
export type ProjectMemoryUpdateInput = typeof ProjectMemoryUpdateInput.Type;

export const ProjectMemorySummarizePreviewInput = Schema.Struct({
  projectId: ProjectId,
  modelSelection: Schema.optional(ModelSelection),
});
export type ProjectMemorySummarizePreviewInput = typeof ProjectMemorySummarizePreviewInput.Type;

export const ProjectMemorySummarizePreviewResult = Schema.Struct({
  projectId: ProjectId,
  provider: Schema.NullOr(TrimmedNonEmptyString),
  model: Schema.NullOr(TrimmedNonEmptyString),
  modelSelection: Schema.NullOr(ModelSelection),
  excerptCount: NonNegativeInt,
  approxBytes: NonNegativeInt,
  canSummarize: Schema.Boolean,
  unavailableReason: Schema.NullOr(Schema.String),
});
export type ProjectMemorySummarizePreviewResult = typeof ProjectMemorySummarizePreviewResult.Type;

export const ProjectMemorySummarizeInput = Schema.Struct({
  projectId: ProjectId,
  modelSelection: Schema.optional(ModelSelection),
  confirmProviderShare: Schema.Boolean,
});
export type ProjectMemorySummarizeInput = typeof ProjectMemorySummarizeInput.Type;

export const ProjectMemoryStartHereInput = Schema.Struct({
  projectId: ProjectId,
  importLatestSession: Schema.optional(Schema.Boolean),
});
export type ProjectMemoryStartHereInput = typeof ProjectMemoryStartHereInput.Type;

export const ProjectMemoryStartHereResult = Schema.Struct({
  threadId: Schema.NullOr(ThreadId),
  imported: Schema.Boolean,
  snapshot: ProjectMemorySnapshot,
});
export type ProjectMemoryStartHereResult = typeof ProjectMemoryStartHereResult.Type;

export const ProjectMemoryRestoreDismissedInput = Schema.Struct({
  projectId: ProjectId,
  sessions: Schema.optional(Schema.Array(ProjectMemoryDismissedSessionRef)),
  reimport: Schema.optional(Schema.Boolean),
});
export type ProjectMemoryRestoreDismissedInput = typeof ProjectMemoryRestoreDismissedInput.Type;

export const ProjectMemoryRestoreDismissedResult = Schema.Struct({
  restoredCount: NonNegativeInt,
  importedCount: NonNegativeInt,
  snapshot: ProjectMemorySnapshot,
});
export type ProjectMemoryRestoreDismissedResult = typeof ProjectMemoryRestoreDismissedResult.Type;

export class ProjectMemoryNotFoundError extends Schema.TaggedError<ProjectMemoryNotFoundError>()(
  "ProjectMemoryNotFoundError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project '${this.projectId}' does not exist.`;
  }
}

export class ProjectMemoryConsentRequiredError extends Schema.TaggedError<ProjectMemoryConsentRequiredError>()(
  "ProjectMemoryConsentRequiredError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Confirm sending project '${this.projectId}' session excerpts to the model provider before summarizing.`;
  }
}

export class ProjectMemoryError extends Schema.TaggedError<ProjectMemoryError>()(
  "ProjectMemoryError",
  {
    operation: Schema.Literals([
      "get",
      "extract",
      "update",
      "summarize",
      "start-here",
      "restore-dismissed",
      "append",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Project memory operation '${this.operation}' failed.`;
  }
}
