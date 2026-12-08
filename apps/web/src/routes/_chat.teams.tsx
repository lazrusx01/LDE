import { createFileRoute } from "@tanstack/react-router";

import { TeamsPage, type TeamsSearch } from "../components/teams/TeamsPage";

export const Route = createFileRoute("/_chat/teams")({
  validateSearch: (raw: Record<string, unknown>): TeamsSearch => ({
    ...(typeof raw.env === "string" && raw.env.trim() ? { env: raw.env.trim() } : {}),
    ...(typeof raw.team === "string" && raw.team.trim() ? { team: raw.team.trim() } : {}),
  }),
  component: TeamsPage,
});
