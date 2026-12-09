import type {
  TeamDetail,
  TeamMember,
  TeamMemberRole,
  TeamMemberStatus,
  TeamStatus,
  TeamSummary,
  ThreadId,
} from "@t3tools/contracts";
import { copySorted } from "@t3tools/shared/Array";
import { mFallback, msg, part, plural, type M, type Msg } from "gt-i18n";

import {
  resolveSubagentPillSegment,
  type SubagentPillSegment,
  type ThreadTurnSubagents,
} from "./threadSubagents.ts";

const TEAM_ROLE_LABELS: Readonly<Record<TeamMemberRole, string | Msg>> = {
  implementation: msg({ context: "team worker role" })`Implementation`,
  research: msg({ context: "team worker role" })`Research`,
  review: msg({ context: "team worker role" })`Review`,
  design: msg({ context: "team worker role" })`Design`,
  test: msg({ context: "team worker role" })`Test`,
  general: msg({ context: "team worker role" })`General`,
};

const TEAM_MEMBER_STATUS_LABELS: Readonly<
  Record<Exclude<TeamMemberStatus, "removed">, string | Msg>
> = {
  idle: msg({ context: "team worker status" })`Idle`,
  working: msg({ context: "team worker status" })`Working`,
  stopped: msg({ context: "team worker status" })`Stopped`,
};

const TEAM_STATUS_LABELS: Readonly<Record<TeamStatus, string | Msg>> = {
  active: msg({ context: "team lineage status" })`Active`,
  completed: msg({ context: "team lineage status" })`Done`,
  cancelled: msg({ context: "team lineage status" })`Cancelled`,
};

/** Teams linked to `threadId` (as orchestrator or worker), ordered active-first then newest. */
export function teamsForThread(
  teams: ReadonlyArray<TeamSummary>,
  threadId: ThreadId,
): ReadonlyArray<TeamSummary> {
  return copySorted(
    teams.filter(
      (entry) =>
        entry.team.orchestratorThreadId === threadId || entry.workerThreadIds.includes(threadId),
    ),
    (left, right) => {
      const leftActive = left.team.status === "active" ? 0 : 1;
      const rightActive = right.team.status === "active" ? 0 : 1;
      if (leftActive !== rightActive) return leftActive - rightActive;
      return right.team.updatedAt.localeCompare(left.team.updatedAt);
    },
  );
}

/** Non-removed workers in a team, sorted alphabetically by name. */
export function visibleTeamWorkers(
  detail: TeamDetail | null | undefined,
): ReadonlyArray<TeamMember> {
  if (!detail) return [];
  return copySorted(
    detail.members.filter((member) => member.status !== "removed"),
    (left, right) => left.name.localeCompare(right.name),
  );
}

/** Total number of workers currently running across active `teams`. */
export function activeTeamWorkersCount(teams: ReadonlyArray<TeamSummary>): number {
  let working = 0;
  for (const entry of teams) {
    if (entry.team.status === "active") {
      working += entry.activeMemberCount;
    }
  }
  return working;
}

/** Localized role label for a team worker. */
export function teamRoleLabel(role: TeamMemberRole, resolve: M = mFallback): string {
  return resolve(TEAM_ROLE_LABELS[role]);
}

/** Localized live status label for a non-removed team worker. */
export function teamMemberStatusLabel(
  status: Exclude<TeamMemberStatus, "removed">,
  resolve: M = mFallback,
): string {
  return resolve(TEAM_MEMBER_STATUS_LABELS[status]);
}

/** Localized team status label. */
export function teamStatusLabel(status: TeamStatus, resolve: M = mFallback): string {
  return resolve(TEAM_STATUS_LABELS[status]);
}

/** Floating status pill combining subagents in the turn and linked teams for mobile threads. */
export function resolveAgentsAndTeamsPillSegment(
  turn: ThreadTurnSubagents | null,
  teams: ReadonlyArray<TeamSummary>,
  resolve: M = mFallback,
): (SubagentPillSegment & { readonly working: boolean }) | null {
  const subagentPill = resolveSubagentPillSegment(turn, resolve);
  const workingWorkers = activeTeamWorkersCount(teams);
  const totalWorkers = teams.reduce((sum, entry) => sum + entry.memberCount, 0);

  if (subagentPill !== null) {
    const liveSubagents = turn?.liveCount ?? 0;
    if (workingWorkers === 0) {
      return {
        ...subagentPill,
        working: liveSubagents > 0,
      };
    }
    const liveCombined = liveSubagents + workingWorkers;
    const totalCombined = (turn?.subagents.length ?? 0) + totalWorkers;
    return {
      label: `${liveCombined}/${totalCombined}`,
      accessibilityLabel: resolve(
        msg`${plural(
          { count: liveCombined },
          {
            one: part`${{ count: liveCombined }} agent working`,
            other: part`${{ count: liveCombined }} agents working`,
          },
        )}`,
      ),
      working: true,
    };
  }

  if (teams.length === 0) return null;
  if (workingWorkers > 0) {
    return {
      label: `${workingWorkers}/${totalWorkers}`,
      accessibilityLabel: resolve(
        msg`${plural(
          { count: workingWorkers },
          {
            one: part`${{ count: workingWorkers }} team worker working`,
            other: part`${{ count: workingWorkers }} team workers working`,
          },
        )}`,
      ),
      working: true,
    };
  }

  const teamCount = teams.length;
  return {
    label: resolve(
      msg`${plural(
        { count: teamCount },
        {
          one: part`${{ count: teamCount }} team`,
          other: part`${{ count: teamCount }} teams`,
        },
      )}`,
    ),
    accessibilityLabel: resolve(
      msg`${plural(
        { count: teamCount },
        {
          one: part`${{ count: teamCount }} team linked`,
          other: part`${{ count: teamCount }} teams linked`,
        },
      )}`,
    ),
    working: false,
  };
}
