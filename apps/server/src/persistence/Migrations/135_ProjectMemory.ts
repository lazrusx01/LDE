import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Server-side per-project memory extracted from external sessions (e.g. Codex),
// dismissed imported-session tracking, and once-per-thread context injection state.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE project_memories (
      project_id TEXT PRIMARY KEY,
      summary TEXT NOT NULL DEFAULT '',
      items_json TEXT NOT NULL DEFAULT '[]',
      session_count INTEGER NOT NULL DEFAULT 0,
      last_extracted_at TEXT,
      last_summarized_at TEXT,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE dismissed_agent_sessions (
      project_id TEXT NOT NULL,
      provider_instance_id TEXT NOT NULL,
      provider_session_id TEXT NOT NULL,
      dismissed_at TEXT NOT NULL,
      PRIMARY KEY (project_id, provider_instance_id, provider_session_id)
    )
  `;
  yield* sql`
    CREATE INDEX dismissed_agent_sessions_project ON dismissed_agent_sessions (project_id)
  `;

  yield* sql`
    CREATE TABLE project_memory_thread_deliveries (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      delivered_at TEXT NOT NULL
    )
  `;
});
