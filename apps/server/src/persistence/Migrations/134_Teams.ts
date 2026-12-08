import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Durable multi-agent teams: team runs, member roster, dependency task graph, and board messages.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE teams (
      team_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      goal TEXT NOT NULL,
      project_id TEXT NOT NULL,
      orchestrator_thread_id TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT
    )
  `;
  yield* sql`CREATE INDEX teams_status_updated ON teams (status, updated_at)`;
  yield* sql`CREATE INDEX teams_project_updated ON teams (project_id, updated_at)`;
  yield* sql`CREATE INDEX teams_orchestrator_thread ON teams (orchestrator_thread_id)`;

  yield* sql`
    CREATE TABLE team_members (
      team_id TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      thread_id TEXT,
      model_selection_json TEXT,
      isolation TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (team_id, name)
    )
  `;
  yield* sql`CREATE INDEX team_members_thread ON team_members (thread_id)`;

  yield* sql`
    CREATE TABLE team_tasks (
      team_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      acceptance_criteria TEXT,
      status TEXT NOT NULL,
      depends_on_json TEXT NOT NULL,
      assignee TEXT,
      claimed_by_thread_id TEXT,
      handoff_summary TEXT,
      handoff_artifacts_json TEXT NOT NULL,
      acceptance_verdict_json TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      handoff_at TEXT,
      decided_at TEXT,
      PRIMARY KEY (team_id, task_id)
    )
  `;
  yield* sql`CREATE INDEX team_tasks_status ON team_tasks (team_id, status)`;

  yield* sql`
    CREATE TABLE team_messages (
      id TEXT PRIMARY KEY,
      team_id TEXT NOT NULL,
      task_id TEXT,
      sender TEXT NOT NULL,
      recipient TEXT,
      kind TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX team_messages_team_created ON team_messages (team_id, created_at)`;
});
