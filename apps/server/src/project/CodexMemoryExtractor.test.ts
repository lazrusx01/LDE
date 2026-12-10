import * as NodeSqlite from "node:sqlite";
import * as NodeZlib from "node:zlib";

import { ProviderInstanceId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect, it } from "@effect/vitest";

import * as ServerSettings from "../serverSettings.ts";
import * as CodexMemoryExtractor from "./CodexMemoryExtractor.ts";

function codexRolloutLines(input: {
  readonly sessionId: string;
  readonly cwd: string;
  readonly goal: string;
  readonly reply: string;
  readonly files?: ReadonlyArray<string>;
  readonly messageCount?: number;
  readonly aborted?: boolean;
}): string {
  const lines: Array<unknown> = [
    {
      timestamp: "2026-08-01T10:00:00.000Z",
      type: "session_meta",
      payload: { id: input.sessionId, cwd: input.cwd, git: { branch: "feat/memory" } },
    },
    {
      timestamp: "2026-08-01T10:00:01.000Z",
      type: "turn_context",
      payload: { model: "gpt-5.4", cwd: input.cwd },
    },
    {
      timestamp: "2026-08-01T10:00:02.000Z",
      type: "event_msg",
      payload: {
        type: "user_message",
        message: `<environment_context>\n  <cwd>${input.cwd}</cwd>\n</environment_context>\n\n${input.goal}`,
      },
    },
  ];
  const extraTurns = input.messageCount ?? 0;
  for (let idx = 0; idx < extraTurns; idx += 1) {
    lines.push(
      {
        timestamp: `2026-08-01T10:01:${String(idx % 60).padStart(2, "0")}.000Z`,
        type: "event_msg",
        payload: { type: "user_message", message: `Intermediate prompt ${idx}` },
      },
      {
        timestamp: `2026-08-01T10:02:${String(idx % 60).padStart(2, "0")}.000Z`,
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: `Intermediate answer ${idx}` }],
        },
      },
    );
  }
  if (input.files && input.files.length > 0) {
    const changes = Object.fromEntries(input.files.map((file) => [file, { type: "update" }]));
    lines.push({
      timestamp: "2026-08-01T10:05:00.000Z",
      type: "event_msg",
      payload: { type: "patch_apply_end", success: true, changes },
    });
  }
  lines.push({
    timestamp: "2026-08-01T10:06:00.000Z",
    type: "response_item",
    payload: {
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: input.reply }],
    },
  });
  if (input.aborted) {
    lines.push({
      timestamp: "2026-08-01T10:07:00.000Z",
      type: "event_msg",
      payload: { type: "turn_aborted" },
    });
  } else {
    lines.push({
      timestamp: "2026-08-01T10:07:00.000Z",
      type: "event_msg",
      payload: { type: "task_complete", last_agent_message: input.reply },
    });
  }
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

describe("CodexMemoryExtractor", () => {
  it.effect(
    "extracts structured goals, outcomes, touched files, open tasks, and archived/zst sessions beyond 200 messages",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "codex-memory-test-" });
        const repoDir = path.join(tempRoot, "repo");
        const worktreeDir = path.join(tempRoot, "repo-wt");
        const codexHome = path.join(tempRoot, "codex-home");
        yield* fs.makeDirectory(path.join(repoDir, ".git"), { recursive: true });
        yield* fs.makeDirectory(worktreeDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(repoDir, ".git", "config"),
          '[remote "origin"]\n\turl = https://github.com/acme/project-memory.git\n',
        );
        yield* fs.makeDirectory(path.join(repoDir, ".git", "worktrees", "wt1"), {
          recursive: true,
        });
        yield* fs.writeFileString(
          path.join(worktreeDir, ".git"),
          `gitdir: ${path.join(repoDir, ".git", "worktrees", "wt1")}\n`,
        );
        yield* fs.writeFileString(
          path.join(repoDir, ".git", "worktrees", "wt1", "commondir"),
          "../..\n",
        );

        const activeSessionId = "11111111-1111-4111-8111-111111111111";
        const archivedSessionId = "22222222-2222-4222-8222-222222222222";
        const scratchSessionId = "33333333-3333-4333-8333-333333333333";

        const activeDir = path.join(codexHome, "sessions", "2026", "08", "01");
        const archivedDir = path.join(codexHome, "archived_sessions");
        yield* fs.makeDirectory(activeDir, { recursive: true });
        yield* fs.makeDirectory(archivedDir, { recursive: true });

        yield* fs.writeFileString(
          path.join(codexHome, "session_index.jsonl"),
          `${JSON.stringify({ id: activeSessionId, thread_name: "Auth Migration" })}\n`,
        );

        const stateDb = new NodeSqlite.DatabaseSync(path.join(codexHome, "state_5.sqlite"));
        stateDb.exec(`
          CREATE TABLE project_roots (project_id TEXT, position INTEGER, path TEXT);
          CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT);
        `);
        stateDb
          .prepare("INSERT INTO project_roots (project_id, position, path) VALUES (?, ?, ?)")
          .run("p1", 0, repoDir);
        stateDb
          .prepare("INSERT INTO threads (id, project_id) VALUES (?, ?)")
          .run(scratchSessionId, "p1");
        stateDb.close();

        const activePath = path.join(
          activeDir,
          `rollout-2026-08-01T10-00-00-${activeSessionId}.jsonl`,
        );
        yield* fs.writeFileString(
          activePath,
          codexRolloutLines({
            sessionId: activeSessionId,
            cwd: repoDir,
            goal: "Migrate authentication endpoints to OAuth2",
            reply:
              "Implemented OAuth2 callback.\n- [x] Update schema\n- [ ] Add PKCE verifier test",
            files: [path.join(repoDir, "src/auth.ts"), path.join(repoDir, "src/oauth.ts")],
            messageCount: 120,
          }),
        );
        const activeMtime = DateTime.toDate(DateTime.makeUnsafe("2026-08-05T10:00:00Z"));
        yield* fs.utimes(activePath, activeMtime, activeMtime);

        const archivedPath = path.join(
          archivedDir,
          `rollout-2026-07-01T10-00-00-${archivedSessionId}.jsonl.zst`,
        );
        yield* fs.writeFile(
          archivedPath,
          NodeZlib.zstdCompressSync(
            Buffer.from(
              codexRolloutLines({
                sessionId: archivedSessionId,
                cwd: worktreeDir,
                goal: "Bootstrap billing worker queue",
                reply: "Queue worker scaffolded.",
                files: [path.join(worktreeDir, "src/billing.ts")],
                aborted: true,
              }),
              "utf8",
            ),
          ),
        );
        const archivedMtime = DateTime.toDate(DateTime.makeUnsafe("2026-08-04T10:00:00Z"));
        yield* fs.utimes(archivedPath, archivedMtime, archivedMtime);

        const scratchCwd = path.join(codexHome, "worktrees", "wt-scratch", "repo");
        yield* fs.makeDirectory(scratchCwd, { recursive: true });
        const scratchPath = path.join(
          activeDir,
          `rollout-2026-08-02T10-00-00-${scratchSessionId}.jsonl`,
        );
        yield* fs.writeFileString(
          scratchPath,
          codexRolloutLines({
            sessionId: scratchSessionId,
            cwd: scratchCwd,
            goal: "Fix scratch lint failures",
            reply: "Lint checks clean.",
            files: ["src/lint.ts"],
          }),
        );
        const scratchMtime = DateTime.toDate(DateTime.makeUnsafe("2026-08-03T10:00:00Z"));
        yield* fs.utimes(scratchPath, scratchMtime, scratchMtime);

        const testLayer = CodexMemoryExtractor.layer.pipe(
          Layer.provideMerge(ServerSettings.layerTest({})),
          Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, tempRoot)),
          Layer.provideMerge(
            Layer.succeed(HostProcess.Environment, { ...process.env, CODEX_HOME: codexHome }),
          ),
          Layer.provideMerge(NodeServices.layer),
        );

        const extraction = yield* Effect.gen(function* () {
          const extractor = yield* CodexMemoryExtractor.CodexMemoryExtractor;
          return yield* extractor.scanProjectCodexHistory({ workspaceRoot: repoDir });
        }).pipe(Effect.provide(testLayer));

        expect(extraction.sessionCount).toBe(3);
        expect(extraction.latestSession?.providerSessionId).toBe(activeSessionId);
        expect(extraction.latestSession?.title).toBe("Auth Migration");
        expect(extraction.latestSession?.messages.length).toBeGreaterThan(200);
        expect(
          extraction.sessions.some((s) => s.archived && s.providerSessionId === archivedSessionId),
        ).toBe(true);

        const goalItem = extraction.extractedItems.find((item) => item.kind === "goal");
        const outcomeItem = extraction.extractedItems.find((item) => item.kind === "outcome");
        const filesItem = extraction.extractedItems.find((item) => item.kind === "files");
        const unfinishedItem = extraction.extractedItems.find((item) => item.kind === "unfinished");

        expect(goalItem?.body).toContain("Migrate authentication endpoints to OAuth2");
        expect(outcomeItem?.body).toContain("Implemented OAuth2 callback.");
        expect(filesItem?.body).toContain("src/auth.ts");
        expect(filesItem?.body).toContain("src/billing.ts");
        expect(unfinishedItem?.body).toContain("Add PKCE verifier test");
        expect(unfinishedItem?.body).toContain("Interrupted turn");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("preserves pinned and manual user notes when merging fresh Codex extractions", () => {
    const merged = CodexMemoryExtractor.mergeExtractedMemoryItems({
      extractedItems: [
        {
          id: "codex:goal",
          kind: "goal",
          title: "Recent Codex Goals",
          body: "- New extracted goal",
          source: "codex_extract",
          pinned: false,
          updatedAt: "2026-08-05T10:00:00.000Z",
        },
        {
          id: "codex:files",
          kind: "files",
          title: "Recently Touched Files",
          body: "- src/new.ts",
          source: "codex_extract",
          pinned: false,
          updatedAt: "2026-08-05T10:00:00.000Z",
        },
      ],
      existingItems: [
        {
          id: "codex:goal",
          kind: "goal",
          title: "Edited Goal",
          body: "User customized goal",
          source: "user",
          pinned: true,
          updatedAt: "2026-08-04T10:00:00.000Z",
        },
        {
          id: "user:note-1",
          kind: "note",
          title: "Architecture Constraint",
          body: "Always run migrations offline first.",
          source: "user",
          pinned: false,
          updatedAt: "2026-08-04T10:00:00.000Z",
        },
      ],
    });

    expect(merged.map((item) => item.id)).toEqual(["codex:goal", "user:note-1", "codex:files"]);
    expect(merged[0]?.body).toBe("User customized goal");
    expect(merged[2]?.body).toBe("- src/new.ts");
  });
});

// Keep unused ProviderInstanceId import clean if needed
void ProviderInstanceId;
