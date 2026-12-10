import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Track when a team's worktree branches were cleanly merged so completed teams stop showing pending merge prompts.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE teams ADD COLUMN merged_at TEXT`;
});
