// @effect-diagnostics-next-line nodeBuiltinImport:off -- streams large rollout lines incrementally with readline.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeReadline from "node:readline";
import * as NodeSqlite from "node:sqlite";
import * as NodeZlib from "node:zlib";

import {
  AgentSessionImportSource,
  CodexSettings,
  ProjectMemoryItem,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettingsError,
  resolveProviderInstanceEnabled,
  type IsoDateTime,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { parseOriginUrlFromGitConfig } from "@t3tools/shared/git";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { repositoryPathFromRemoteUrl } from "@t3tools/source-control-core/server/SourceControlProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveCodexHomeLayout } from "../provider/Drivers/CodexHomeLayout.ts";
import * as ServerSettings from "../serverSettings.ts";
import { parseGitfileTarget } from "./worktreeContainer.ts";

class CodexRolloutReadError extends Schema.TaggedError<CodexRolloutReadError>()(
  "CodexRolloutReadError",
  { filePath: Schema.String, cause: Schema.Defect() },
) {}

const CODEX_STATE_DATABASE = "state_5.sqlite";
const CODEX_ROLLOUT_ID_PATTERN =
  /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?\.jsonl(?:\.zst)?$/i;
const MAX_LINE_CHARS = 2 * 1024 * 1024;
const MAX_DEFAULT_SESSIONS = 25;
const MAX_STORED_FILES = 20;
const MAX_UNFINISHED_ITEMS = 8;
const MAX_EXCERPT_CHARS_PER_SESSION = 1800;
const MAX_SUMMARIZE_EXCERPTS_CHARS = 18_000;

const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);

const CodexSessionIndexLine = Schema.Struct({
  id: Schema.String,
  thread_name: Schema.String,
});
const decodeCodexSessionIndexLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(CodexSessionIndexLine),
);

interface TranscriptCandidate {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly birthtimeMs: number | null;
  readonly size: number;
  readonly device: number;
  readonly inode: string | null;
  readonly archived: boolean;
  readonly providerInstanceId: ProviderInstanceId;
  readonly homePath: string;
  readonly projectRoots?: ReadonlyArray<string>;
}

export interface ExtractedCodexMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}

export interface ExtractedCodexSession {
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerSessionId: string;
  readonly title: string;
  readonly model: string | null;
  readonly branch: string | null;
  readonly cwd: string;
  readonly worktreePath: string | null;
  readonly archived: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly firstGoal: string | null;
  readonly lastOutcome: string | null;
  readonly touchedFiles: ReadonlyArray<string>;
  readonly unfinishedItems: ReadonlyArray<string>;
  readonly endedAborted: boolean;
  readonly hasPendingUserTurn: boolean;
  readonly messages: ReadonlyArray<ExtractedCodexMessage>;
  readonly source: AgentSessionImportSource;
}

export interface CodexProjectMemoryExtraction {
  readonly sessionCount: number;
  readonly sessions: ReadonlyArray<ExtractedCodexSession>;
  readonly latestSession: ExtractedCodexSession | null;
  readonly extractedItems: ReadonlyArray<ProjectMemoryItem>;
  readonly deterministicSummary: string;
  readonly excerptCount: number;
  readonly excerptsPromptText: string;
  readonly approxExcerptBytes: number;
}

interface WorkspaceProjectIdentity {
  readonly normalizedRoot: string;
  readonly realNormalizedRoot: string;
  readonly gitCommonDir: string | null;
  readonly remoteKey: string | null;
}

function isCompressedTranscript(filePath: string): boolean {
  return filePath.endsWith(".jsonl.zst");
}

function isCodexRolloutFile(fileName: string): boolean {
  return (
    fileName.startsWith("rollout-") &&
    (fileName.endsWith(".jsonl") || fileName.endsWith(".jsonl.zst"))
  );
}

function isScratchPath(target: string): boolean {
  const normalized = target.replaceAll("\\", "/").toLowerCase();
  return (
    normalized.includes("/.codex/worktrees/") ||
    normalized.includes("/.t3/worktrees/") ||
    normalized.includes("/.lde/worktrees/")
  );
}

const BOILERPLATE_PREFIXES = [
  "<environment_context>",
  "<permissions instructions>",
  "<collaboration_mode>",
  "<user_instructions>",
  "<project_memory>",
  "# agents.md instructions",
] as const;

function stripPromptScaffolding(rawText: string): string {
  let remaining = rawText.trim();
  while (remaining.length > 0) {
    const lower = remaining.toLowerCase();
    const matchedTag = [
      "environment_context",
      "permissions instructions",
      "collaboration_mode",
      "user_instructions",
      "project_memory",
    ].find((tag) => lower.startsWith(`<${tag}>`) || lower.startsWith(`<${tag} `));
    if (matchedTag !== undefined) {
      const closing = `</${matchedTag.split(" ")[0]}>`;
      const endIndex = lower.indexOf(closing);
      if (endIndex >= 0) {
        remaining = remaining.slice(endIndex + closing.length).trim();
        continue;
      }
      return "";
    }
    if (BOILERPLATE_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
      return "";
    }
    break;
  }
  return remaining;
}

function extractMessageContentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: Array<string> = [];
  for (const item of content) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.text === "string" && record.text.trim().length > 0) {
      parts.push(record.text);
    }
  }
  return parts.join("\n").trim();
}

function normalizeTimestamp(raw: unknown, fallbackIso: string): string {
  if (typeof raw !== "string" || raw.trim().length === 0) return fallbackIso;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? DateTime.formatIso(DateTime.makeUnsafe(parsed)) : fallbackIso;
}

function truncateMiddleOrEnd(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

function deriveSessionTitle(goal: string | null): string {
  if (goal === null) return "Codex session";
  const singleLine = goal.replaceAll(/\s+/g, " ").trim();
  if (singleLine.length === 0) return "Codex session";
  return truncateMiddleOrEnd(singleLine, 84);
}

function extractChecklistStatus(
  messages: ReadonlyArray<ExtractedCodexMessage>,
): ReadonlyArray<string> {
  const assistantMessages = messages.filter((message) => message.role === "assistant").slice(-3);
  if (assistantMessages.length === 0) return [];
  const checked = new Set<string>();
  const unchecked: Array<string> = [];
  for (const message of assistantMessages) {
    for (const line of message.text.split(/\r?\n/)) {
      const checkedMatch = /^\s*[-*]\s+\[[xX]\]\s+(.+?)\s*$/.exec(line);
      if (checkedMatch?.[1]) {
        checked.add(checkedMatch[1].trim().toLowerCase());
        continue;
      }
      const openMatch = /^\s*[-*]\s+\[\s\]\s+(.+?)\s*$/.exec(line);
      if (openMatch?.[1]) {
        const label = openMatch[1].trim();
        if (label.length > 0 && !checked.has(label.toLowerCase())) {
          unchecked.push(truncateMiddleOrEnd(label, 140));
        }
      }
    }
  }
  return Array.from(new Set(unchecked)).slice(0, MAX_UNFINISHED_ITEMS);
}

function relativizeTouchedFile(rawPath: string, workspaceRoot: string, sessionCwd: string): string {
  const cleaned = rawPath.trim();
  if (cleaned.length === 0) return cleaned;
  const normFile = cleaned.replaceAll("\\", "/");
  for (const base of [workspaceRoot, sessionCwd]) {
    const normBase = base.replaceAll("\\", "/").replace(/\/+$/, "");
    if (normBase.length > 0 && normFile.startsWith(`${normBase}/`)) {
      return normFile.slice(normBase.length + 1);
    }
  }
  return normFile;
}

function buildRemoteKey(remoteUrl: string): string | null {
  const repo = repositoryPathFromRemoteUrl(remoteUrl);
  return repo ? repo.toLowerCase() : null;
}

async function streamJsonlLines(filePath: string, onLine: (line: string) => void): Promise<void> {
  const rawStream = NodeFS.createReadStream(filePath);
  const inputStream = isCompressedTranscript(filePath)
    ? rawStream.pipe(NodeZlib.createZstdDecompress())
    : rawStream;
  const rl = NodeReadline.createInterface({
    input: inputStream,
    crlfDelay: Infinity,
  });
  try {
    for await (const line of rl) {
      if (line.length > 0 && line.length <= MAX_LINE_CHARS) {
        onLine(line);
      }
    }
  } finally {
    rl.close();
    inputStream.destroy();
    rawStream.destroy();
  }
}

export function buildDeterministicProjectMemorySummary(
  items: ReadonlyArray<ProjectMemoryItem>,
): string {
  const lines: Array<string> = [];
  for (const item of items) {
    if (item.kind === "model_summary") continue;
    const summaryLine = item.body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (summaryLine !== undefined) {
      lines.push(`${item.title}: ${truncateMiddleOrEnd(summaryLine, 220)}`);
    }
  }
  return lines.join("\n");
}

export function mergeExtractedMemoryItems(input: {
  readonly extractedItems: ReadonlyArray<ProjectMemoryItem>;
  readonly existingItems: ReadonlyArray<ProjectMemoryItem>;
}): ReadonlyArray<ProjectMemoryItem> {
  const preserved = input.existingItems.filter(
    (item) => item.source !== "codex_extract" || item.pinned,
  );
  const preservedIds = new Set(preserved.map((item) => item.id));
  const preservedKinds = new Set(preserved.map((item) => item.kind));
  const freshExtracted = input.extractedItems.filter(
    (item) => !preservedIds.has(item.id) && !preservedKinds.has(item.kind),
  );
  return [...preserved, ...freshExtracted];
}

export function buildExtractedProjectMemory(input: {
  readonly sessions: ReadonlyArray<ExtractedCodexSession>;
  readonly nowIso: IsoDateTime;
}): CodexProjectMemoryExtraction {
  const { sessions, nowIso } = input;
  const items: Array<ProjectMemoryItem> = [];
  const latestSession = sessions[0] ?? null;

  const recentGoals = sessions
    .slice(0, 3)
    .flatMap((session) =>
      session.firstGoal
        ? [
            `- ${session.title}: ${truncateMiddleOrEnd(session.firstGoal.replaceAll(/\s+/g, " "), 220)}`,
          ]
        : [],
    );
  if (recentGoals.length > 0) {
    items.push({
      id: "codex:goal",
      kind: "goal",
      title: "Recent Codex Goals",
      body: recentGoals.join("\n"),
      source: "codex_extract",
      pinned: false,
      updatedAt: nowIso,
      sessionIds: sessions.slice(0, 3).map((session) => session.providerSessionId),
    });
  }

  const recentOutcomes = sessions
    .slice(0, 2)
    .flatMap((session) =>
      session.lastOutcome
        ? [`- ${session.title}:\n  ${truncateMiddleOrEnd(session.lastOutcome, 650)}`]
        : [],
    );
  if (recentOutcomes.length > 0) {
    items.push({
      id: "codex:outcome",
      kind: "outcome",
      title: "Latest Codex Outcomes",
      body: recentOutcomes.join("\n\n"),
      source: "codex_extract",
      pinned: false,
      updatedAt: nowIso,
      sessionIds: sessions.slice(0, 2).map((session) => session.providerSessionId),
    });
  }

  const uniqueFiles = new Set<string>();
  const fileSessionIds: Array<string> = [];
  for (const session of sessions) {
    if (session.touchedFiles.length > 0) fileSessionIds.push(session.providerSessionId);
    for (const file of session.touchedFiles) {
      uniqueFiles.add(file);
      if (uniqueFiles.size >= MAX_STORED_FILES) break;
    }
    if (uniqueFiles.size >= MAX_STORED_FILES) break;
  }
  if (uniqueFiles.size > 0) {
    items.push({
      id: "codex:files",
      kind: "files",
      title: "Recently Touched Files",
      body: Array.from(uniqueFiles)
        .map((file) => `- ${file}`)
        .join("\n"),
      source: "codex_extract",
      pinned: false,
      updatedAt: nowIso,
      sessionIds: fileSessionIds.slice(0, 5),
    });
  }

  const unfinishedLines: Array<string> = [];
  const unfinishedSessionIds = new Set<string>();
  for (const session of sessions.slice(0, 5)) {
    for (const openItem of session.unfinishedItems) {
      unfinishedLines.push(`- [ ] ${openItem} (${session.title})`);
      unfinishedSessionIds.add(session.providerSessionId);
    }
    if (session.hasPendingUserTurn && session.firstGoal !== null) {
      const lastUser = session.messages.findLast((message) => message.role === "user");
      if (lastUser !== undefined) {
        unfinishedLines.push(
          `- Pending request in "${session.title}": ${truncateMiddleOrEnd(lastUser.text.replaceAll(/\s+/g, " "), 200)}`,
        );
        unfinishedSessionIds.add(session.providerSessionId);
      }
    } else if (session.endedAborted) {
      unfinishedLines.push(`- Interrupted turn at end of "${session.title}"`);
      unfinishedSessionIds.add(session.providerSessionId);
    }
    if (unfinishedLines.length >= MAX_UNFINISHED_ITEMS) break;
  }
  if (unfinishedLines.length > 0) {
    items.push({
      id: "codex:unfinished",
      kind: "unfinished",
      title: "Open & Unfinished Work",
      body: unfinishedLines.slice(0, MAX_UNFINISHED_ITEMS).join("\n"),
      source: "codex_extract",
      pinned: false,
      updatedAt: nowIso,
      sessionIds: Array.from(unfinishedSessionIds),
    });
  }

  const excerptBlocks: Array<string> = [];
  let excerptBytes = 0;
  for (const session of sessions.slice(0, 8)) {
    const parts = [
      `Session: ${session.title} (${session.updatedAt}${session.branch ? `, branch ${session.branch}` : ""})`,
      session.firstGoal ? `User goal: ${truncateMiddleOrEnd(session.firstGoal, 500)}` : null,
      session.lastOutcome ? `Outcome: ${truncateMiddleOrEnd(session.lastOutcome, 800)}` : null,
      session.touchedFiles.length > 0
        ? `Files: ${session.touchedFiles.slice(0, 12).join(", ")}`
        : null,
      session.unfinishedItems.length > 0
        ? `Open items: ${session.unfinishedItems.join("; ")}`
        : null,
    ].filter((value): value is string => value !== null);
    const block = truncateMiddleOrEnd(parts.join("\n"), MAX_EXCERPT_CHARS_PER_SESSION);
    if (excerptBytes + block.length > MAX_SUMMARIZE_EXCERPTS_CHARS && excerptBlocks.length > 0) {
      break;
    }
    excerptBlocks.push(block);
    excerptBytes += Buffer.byteLength(block, "utf8");
  }
  const excerptsPromptText = excerptBlocks.join("\n\n---\n\n");

  return {
    sessionCount: sessions.length,
    sessions,
    latestSession,
    extractedItems: items,
    deterministicSummary: buildDeterministicProjectMemorySummary(items),
    excerptCount: excerptBlocks.length,
    excerptsPromptText,
    approxExcerptBytes: Buffer.byteLength(excerptsPromptText, "utf8"),
  };
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const hostHomeOption = yield* Effect.serviceOption(HostProcess.HomeDirectory);
  const hostEnvOption = yield* Effect.serviceOption(HostProcess.Environment);
  const homeDir = Option.getOrElse(hostHomeOption, () => NodeOS.homedir());
  const hostEnvironment = Option.getOrElse(hostEnvOption, () => process.env);

  const listDirectory = (directory: string) =>
    fileSystem.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));

  const statOption = (target: string) =>
    fileSystem.stat(target).pipe(Effect.asSome, Effect.orElseSucceed(Option.none));

  const realPathOf = (target: string) =>
    fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)));

  const readGitIdentity = Effect.fn("CodexMemoryExtractor.readGitIdentity")(function* (
    directory: string,
  ): Effect.fn.Return<WorkspaceProjectIdentity> {
    const resolved = path.resolve(directory);
    const normalizedRoot = normalizeProjectPathForComparison(resolved);
    const realNormalizedRoot = normalizeProjectPathForComparison(yield* realPathOf(resolved));
    const dotGit = path.join(resolved, ".git");
    const stats = yield* statOption(dotGit);
    if (Option.isNone(stats)) {
      return { normalizedRoot, realNormalizedRoot, gitCommonDir: null, remoteKey: null };
    }

    let gitDir: string | null = null;
    if (stats.value.type === "Directory") {
      gitDir = dotGit;
    } else if (stats.value.type === "File") {
      const content = yield* fileSystem.readFileString(dotGit).pipe(Effect.orElseSucceed(() => ""));
      const target = parseGitfileTarget(content);
      gitDir = target === undefined ? null : path.resolve(resolved, target);
    }
    if (gitDir === null) {
      return { normalizedRoot, realNormalizedRoot, gitCommonDir: null, remoteKey: null };
    }

    const commonDirRaw = yield* fileSystem
      .readFileString(path.join(gitDir, "commondir"))
      .pipe(Effect.orElseSucceed(() => ""));
    const resolvedCommonDir =
      commonDirRaw.trim().length > 0 ? path.resolve(gitDir, commonDirRaw.trim()) : gitDir;
    const realCommonDir = normalizeProjectPathForComparison(yield* realPathOf(resolvedCommonDir));
    const configText = yield* fileSystem
      .readFileString(path.join(resolvedCommonDir, "config"))
      .pipe(Effect.orElseSucceed(() => ""));
    const originUrl = parseOriginUrlFromGitConfig(configText);
    return {
      normalizedRoot,
      realNormalizedRoot,
      gitCommonDir: realCommonDir,
      remoteKey: originUrl === null ? null : buildRemoteKey(originUrl),
    };
  });

  const discoverCodexHomes = Effect.fn("CodexMemoryExtractor.discoverCodexHomes")(function* () {
    const settings = yield* serverSettings.getSettings;
    const instances: Array<{
      readonly instanceId: ProviderInstanceId;
      readonly config: ProviderInstanceConfig;
    }> = Object.entries(settings.providerInstances)
      .filter(
        ([, instance]) => instance.driver === "codex" && resolveProviderInstanceEnabled(instance),
      )
      .map(([instanceId, config]) => ({
        instanceId: ProviderInstanceId.make(instanceId),
        config,
      }));
    if (!Object.hasOwn(settings.providerInstances, "codex")) {
      const defaultInstance = {
        instanceId: ProviderInstanceId.make("codex"),
        config: { driver: ProviderDriverKind.make("codex") },
      };
      if (resolveProviderInstanceEnabled(defaultInstance.config)) {
        instances.push(defaultInstance);
      }
    }
    instances.sort((left, right) => {
      const leftDefault = left.instanceId === "codex" ? 0 : 1;
      const rightDefault = right.instanceId === "codex" ? 0 : 1;
      return leftDefault - rightDefault;
    });

    const homes: Array<{
      readonly homePath: string;
      readonly providerInstanceId: ProviderInstanceId;
    }> = [];
    const seenHomes = new Set<string>();
    for (const { instanceId, config } of instances) {
      const decoded = decodeCodexSettings(config.config ?? {});
      if (Option.isNone(decoded)) continue;
      const configuredHomeVar = config.environment?.findLast(
        (variable) => variable.name === "CODEX_HOME",
      )?.value;
      const envHome =
        typeof configuredHomeVar === "string" ? configuredHomeVar : hostEnvironment.CODEX_HOME;
      const codexSettings =
        decoded.value.homePath.trim().length === 0 &&
        decoded.value.shadowHomePath.trim().length === 0 &&
        typeof envHome === "string" &&
        envHome.trim().length > 0
          ? { ...decoded.value, homePath: envHome }
          : decoded.value;
      const layout = yield* resolveCodexHomeLayout(codexSettings).pipe(
        Effect.provideService(Path.Path, path),
      );
      const realHome = normalizeProjectPathForComparison(yield* realPathOf(layout.sharedHomePath));
      if (seenHomes.has(realHome)) continue;
      seenHomes.add(realHome);
      homes.push({ homePath: layout.sharedHomePath, providerInstanceId: instanceId });
    }
    return homes;
  });

  const readCodexSessionIndex = Effect.fn("CodexMemoryExtractor.readCodexSessionIndex")(function* (
    homePath: string,
  ) {
    const names = new Map<string, string>();
    const content = yield* fileSystem
      .readFileString(path.join(homePath, "session_index.jsonl"))
      .pipe(Effect.orElseSucceed(() => ""));
    for (const line of content.split(/\r?\n/)) {
      if (line.trim().length === 0) continue;
      const entry = decodeCodexSessionIndexLine(line);
      if (Option.isSome(entry) && entry.value.thread_name.trim().length > 0) {
        names.set(entry.value.id, entry.value.thread_name.trim());
      }
    }
    return names;
  });

  const readCodexProjectRoots = Effect.fn("CodexMemoryExtractor.readCodexProjectRoots")(function* (
    homePath: string,
  ) {
    const databasePath = path.join(homePath, CODEX_STATE_DATABASE);
    return yield* Effect.try({
      try: () => {
        const rootsByThread = new Map<string, Array<string>>();
        const database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
        try {
          database.exec("PRAGMA busy_timeout = 100");
          const rows = database
            .prepare(
              `SELECT threads.id AS id, project_roots.path AS path
               FROM threads JOIN project_roots ON project_roots.project_id = threads.project_id
               ORDER BY threads.rowid DESC, project_roots.position LIMIT 20000`,
            )
            .all();
          for (const { id, path: root } of rows) {
            if (typeof id !== "string" || typeof root !== "string" || root.trim().length === 0) {
              continue;
            }
            const list = rootsByThread.get(id);
            if (list === undefined) rootsByThread.set(id, [root]);
            else list.push(root);
          }
          return rootsByThread;
        } finally {
          database.close();
        }
      },
      catch: () => new Map<string, Array<string>>(),
    }).pipe(Effect.orElseSucceed((): ReadonlyMap<string, ReadonlyArray<string>> => new Map()));
  });

  const collectRolloutsUnder = Effect.fn("CodexMemoryExtractor.collectRolloutsUnder")(function* (
    rootDir: string,
    archived: boolean,
    providerInstanceId: ProviderInstanceId,
    homePath: string,
    projectRoots: ReadonlyMap<string, ReadonlyArray<string>>,
  ) {
    const candidates: Array<TranscriptCandidate> = [];
    const walk = Effect.fnUntraced(function* (dir: string, depth: number): Effect.fn.Return<void> {
      const entries = (yield* listDirectory(dir)).toSorted().toReversed();
      for (const entry of entries) {
        const fullPath = path.join(dir, entry);
        if (isCodexRolloutFile(entry)) {
          const stats = yield* statOption(fullPath);
          if (
            Option.isSome(stats) &&
            stats.value.type === "File" &&
            Option.isSome(stats.value.mtime)
          ) {
            const idMatch = CODEX_ROLLOUT_ID_PATTERN.exec(fullPath);
            const rolloutThreadId = idMatch?.[2] ?? idMatch?.[1];
            const roots =
              rolloutThreadId === undefined ? undefined : projectRoots.get(rolloutThreadId);
            candidates.push({
              filePath: fullPath,
              mtimeMs: stats.value.mtime.value.getTime(),
              birthtimeMs: Option.isSome(stats.value.birthtime)
                ? stats.value.birthtime.value.getTime()
                : null,
              size: Number(stats.value.size),
              device: Number(stats.value.dev ?? 0),
              inode: Option.isSome(stats.value.ino) ? stats.value.ino.value.toString() : null,
              archived,
              providerInstanceId,
              homePath,
              ...(roots === undefined ? {} : { projectRoots: roots }),
            });
          }
          continue;
        }
        if (depth < 3 && !entry.includes(".")) {
          yield* walk(fullPath, depth + 1);
        }
      }
    });
    yield* walk(rootDir, 0);
    return candidates;
  });

  const directoryIdentities = new Map<string, WorkspaceProjectIdentity>();
  const matchesWorkspaceProject = Effect.fn("CodexMemoryExtractor.matchesWorkspaceProject")(
    function* (candidateCwd: string, target: WorkspaceProjectIdentity): Effect.fn.Return<boolean> {
      const expanded = expandHomePath(candidateCwd.trim(), homeDir);
      if (!path.isAbsolute(expanded)) return false;
      const resolved = path.resolve(expanded);
      const normalized = normalizeProjectPathForComparison(resolved);
      if (normalized === target.normalizedRoot || normalized === target.realNormalizedRoot) {
        return true;
      }
      if (normalized.startsWith(`${target.normalizedRoot}/`)) {
        return true;
      }
      let identity = directoryIdentities.get(resolved);
      if (identity === undefined) {
        identity = yield* readGitIdentity(resolved);
        directoryIdentities.set(resolved, identity);
      }
      if (
        identity.realNormalizedRoot === target.realNormalizedRoot ||
        identity.realNormalizedRoot === target.normalizedRoot
      ) {
        return true;
      }
      if (
        target.gitCommonDir !== null &&
        identity.gitCommonDir !== null &&
        identity.gitCommonDir === target.gitCommonDir
      ) {
        return true;
      }
      if (
        target.remoteKey !== null &&
        identity.remoteKey !== null &&
        identity.remoteKey === target.remoteKey &&
        !isScratchPath(resolved)
      ) {
        return true;
      }
      return false;
    },
  );

  const parseCodexRollout = Effect.fn("CodexMemoryExtractor.parseCodexRollout")(function* (input: {
    readonly candidate: TranscriptCandidate;
    readonly targetProject: WorkspaceProjectIdentity;
    readonly targetWorkspaceRoot: string;
    readonly sessionIndex: ReadonlyMap<string, string>;
  }): Effect.fn.Return<ExtractedCodexSession | null> {
    const { candidate, targetProject, targetWorkspaceRoot, sessionIndex } = input;
    const fallbackTimestamp = DateTime.formatIso(DateTime.makeUnsafe(candidate.mtimeMs));
    const idMatch = CODEX_ROLLOUT_ID_PATTERN.exec(candidate.filePath);
    let providerSessionId = idMatch?.[1] ?? "";
    let rolloutCwd: string | null = null;
    let model: string | null = null;
    let branch: string | null = null;
    let createdAt = fallbackTimestamp;
    let updatedAt = fallbackTimestamp;
    let firstGoal: string | null = null;
    let lastAssistantMessage: string | null = null;
    let lastTaskCompleteMessage: string | null = null;
    let endedAborted = false;
    let lastConversationRole: "user" | "assistant" | null = null;
    const touchedFiles: Array<string> = [];
    const seenFiles = new Set<string>();
    const messages: Array<ExtractedCodexMessage> = [];
    const recentTurnUserTexts: Array<string> = [];

    yield* Effect.tryPromise({
      try: () =>
        streamJsonlLines(candidate.filePath, (line) => {
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(line) as Record<string, unknown>;
          } catch {
            return;
          }
          if (typeof parsed !== "object" || parsed === null) return;
          const recordType = typeof parsed.type === "string" ? parsed.type : "";
          const timestamp = normalizeTimestamp(parsed.timestamp, updatedAt);
          if (messages.length === 0 && typeof parsed.timestamp === "string") {
            createdAt = timestamp;
          }
          updatedAt = timestamp;
          if (rolloutCwd === null && typeof parsed.cwd === "string" && parsed.cwd.trim() !== "") {
            rolloutCwd = parsed.cwd.trim();
          }
          const payload =
            typeof parsed.payload === "object" && parsed.payload !== null
              ? (parsed.payload as Record<string, unknown>)
              : null;
          if (
            rolloutCwd === null &&
            payload !== null &&
            typeof payload.cwd === "string" &&
            payload.cwd.trim() !== ""
          ) {
            rolloutCwd = payload.cwd.trim();
          }

          if (recordType === "session_meta" && payload !== null) {
            const metaId =
              typeof payload.id === "string"
                ? payload.id.trim()
                : typeof payload.session_id === "string"
                  ? payload.session_id.trim()
                  : "";
            if (metaId.length > 0 && providerSessionId.length === 0) {
              providerSessionId = metaId;
            }
            const git =
              typeof payload.git === "object" && payload.git !== null
                ? (payload.git as Record<string, unknown>)
                : null;
            if (git !== null && typeof git.branch === "string" && git.branch.trim() !== "") {
              branch = git.branch.trim();
            }
            return;
          }

          if (recordType === "turn_context" && payload !== null) {
            if (typeof payload.model === "string" && payload.model.trim() !== "") {
              model = payload.model.trim();
            }
            if (typeof payload.cwd === "string" && payload.cwd.trim() !== "") {
              rolloutCwd ??= payload.cwd.trim();
            }
            return;
          }

          if (recordType === "event_msg" && payload !== null) {
            const eventType = typeof payload.type === "string" ? payload.type : "";
            if (eventType === "user_message" && typeof payload.message === "string") {
              const text = stripPromptScaffolding(payload.message);
              if (text.length === 0) return;
              firstGoal ??= text;
              lastConversationRole = "user";
              endedAborted = false;
              recentTurnUserTexts.push(text.trim());
              messages.push({ role: "user", text, createdAt: timestamp });
              return;
            }
            if (eventType === "agent_message" && typeof payload.message === "string") {
              const text = payload.message.trim();
              if (text.length === 0) return;
              lastAssistantMessage = text;
              lastConversationRole = "assistant";
              endedAborted = false;
              return;
            }
            if (eventType === "task_complete") {
              if (
                typeof payload.last_agent_message === "string" &&
                payload.last_agent_message.trim() !== ""
              ) {
                lastTaskCompleteMessage = payload.last_agent_message.trim();
              }
              lastConversationRole = "assistant";
              endedAborted = false;
              return;
            }
            if (eventType === "turn_aborted") {
              endedAborted = true;
              return;
            }
            if (
              eventType === "patch_apply_end" &&
              typeof payload.changes === "object" &&
              payload.changes !== null
            ) {
              const baseCwd = rolloutCwd ?? targetWorkspaceRoot;
              for (const changedFile of Object.keys(payload.changes)) {
                const rel = relativizeTouchedFile(changedFile, targetWorkspaceRoot, baseCwd);
                if (rel.length > 0 && !seenFiles.has(rel)) {
                  seenFiles.add(rel);
                  touchedFiles.push(rel);
                }
              }
            }
            return;
          }

          if (recordType === "response_item" && payload !== null && payload.type === "message") {
            const role =
              payload.role === "user" || payload.role === "assistant" ? payload.role : null;
            if (role === null) return;
            const rawText = extractMessageContentText(payload.content);
            const text = role === "user" ? stripPromptScaffolding(rawText) : rawText.trim();
            if (text.length === 0) return;
            if (role === "user") {
              const normalized = text.trim();
              if (recentTurnUserTexts.includes(normalized)) return;
              recentTurnUserTexts.push(normalized);
              firstGoal ??= text;
            } else {
              lastAssistantMessage = text;
              recentTurnUserTexts.length = 0;
            }
            lastConversationRole = role;
            endedAborted = false;
            messages.push({ role, text, createdAt: timestamp });
          }
        }),
      catch: (cause) => new CodexRolloutReadError({ filePath: candidate.filePath, cause }),
    }).pipe(Effect.orElseSucceed(() => undefined));

    if (providerSessionId.trim().length === 0 || (firstGoal === null && messages.length === 0)) {
      return null;
    }

    const effectiveCwd =
      rolloutCwd !== null && isScratchPath(rolloutCwd) && candidate.projectRoots?.[0]
        ? candidate.projectRoots[0]
        : (rolloutCwd ?? candidate.projectRoots?.[0] ?? null);
    if (effectiveCwd === null) return null;

    const candidateRoots = [effectiveCwd, ...(candidate.projectRoots ?? [])];
    let belongs = false;
    for (const root of candidateRoots) {
      if (yield* matchesWorkspaceProject(root, targetProject)) {
        belongs = true;
        break;
      }
    }
    if (!belongs) return null;

    const worktreePath =
      normalizeProjectPathForComparison(path.resolve(effectiveCwd)) !==
        targetProject.normalizedRoot &&
      normalizeProjectPathForComparison(path.resolve(effectiveCwd)) !==
        targetProject.realNormalizedRoot &&
      !isScratchPath(effectiveCwd)
        ? path.resolve(effectiveCwd)
        : null;

    const title =
      sessionIndex.get(providerSessionId) ??
      deriveSessionTitle(firstGoal ?? messages[0]?.text ?? null);
    const lastOutcome = lastTaskCompleteMessage ?? lastAssistantMessage;
    const unfinishedItems = extractChecklistStatus(messages);
    const hasPendingUserTurn = lastConversationRole === "user";

    return {
      providerInstanceId: candidate.providerInstanceId,
      providerSessionId,
      title,
      model,
      branch,
      cwd: effectiveCwd,
      worktreePath,
      archived: candidate.archived,
      createdAt,
      updatedAt,
      firstGoal,
      lastOutcome,
      touchedFiles: touchedFiles.toReversed().slice(0, MAX_STORED_FILES),
      unfinishedItems,
      endedAborted,
      hasPendingUserTurn,
      messages,
      source: {
        provider: "codex",
        providerInstanceId: candidate.providerInstanceId,
        providerSessionId,
        filePath: candidate.filePath,
        size: candidate.size,
        mtimeMs: candidate.mtimeMs,
        device: candidate.device,
        inode: candidate.inode,
        birthtimeMs: candidate.birthtimeMs,
      },
    } satisfies ExtractedCodexSession;
  });

  const scanProjectCodexHistory = Effect.fn("CodexMemoryExtractor.scanProjectCodexHistory")(
    function* (input: {
      readonly workspaceRoot: string;
      readonly limitSessions?: number;
    }): Effect.fn.Return<CodexProjectMemoryExtraction, ServerSettingsError> {
      directoryIdentities.clear();
      const targetProject = yield* readGitIdentity(input.workspaceRoot);
      const homes = yield* discoverCodexHomes();
      const sessionLimit = Math.max(1, Math.min(input.limitSessions ?? MAX_DEFAULT_SESSIONS, 100));

      const allCandidates: Array<{
        readonly candidate: TranscriptCandidate;
        readonly sessionIndex: ReadonlyMap<string, string>;
      }> = [];
      for (const { homePath, providerInstanceId } of homes) {
        const [sessionIndex, projectRoots] = yield* Effect.all([
          readCodexSessionIndex(homePath),
          readCodexProjectRoots(homePath),
        ]);
        const [active, archived] = yield* Effect.all([
          collectRolloutsUnder(
            path.join(homePath, "sessions"),
            false,
            providerInstanceId,
            homePath,
            projectRoots,
          ),
          collectRolloutsUnder(
            path.join(homePath, "archived_sessions"),
            true,
            providerInstanceId,
            homePath,
            projectRoots,
          ),
        ]);
        for (const candidate of [...active, ...archived]) {
          allCandidates.push({ candidate, sessionIndex });
        }
      }

      allCandidates.sort((left, right) => {
        if (left.candidate.mtimeMs !== right.candidate.mtimeMs) {
          return right.candidate.mtimeMs - left.candidate.mtimeMs;
        }
        return left.candidate.filePath.localeCompare(right.candidate.filePath);
      });

      const matchedSessions: Array<ExtractedCodexSession> = [];
      const seenSessionIds = new Set<string>();
      for (const entry of allCandidates) {
        const parsed = yield* parseCodexRollout({
          candidate: entry.candidate,
          targetProject,
          targetWorkspaceRoot: path.resolve(input.workspaceRoot),
          sessionIndex: entry.sessionIndex,
        });
        if (parsed === null) continue;
        const dedupeKey = `${parsed.providerInstanceId}\0${parsed.providerSessionId}`;
        if (seenSessionIds.has(dedupeKey)) continue;
        seenSessionIds.add(dedupeKey);
        matchedSessions.push(parsed);
        if (matchedSessions.length >= sessionLimit) break;
      }

      const nowIso = DateTime.formatIso(yield* DateTime.now);
      return buildExtractedProjectMemory({
        sessions: matchedSessions,
        nowIso,
      });
    },
  );

  return { scanProjectCodexHistory };
});

export class CodexMemoryExtractor extends Context.Service<
  CodexMemoryExtractor,
  Effect.Success<typeof make>
>()("lde/project/CodexMemoryExtractor") {}

export const layer = Layer.effect(CodexMemoryExtractor, make);
