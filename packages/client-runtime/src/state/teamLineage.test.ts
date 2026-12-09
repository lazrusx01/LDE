import { describe, expect, it } from "vite-plus/test";
import {
  IsoDateTime,
  ProjectId,
  TeamId,
  ThreadId,
  type TeamDetail,
  type TeamMember,
  type TeamRun,
  type TeamSummary,
} from "@t3tools/contracts";

import {
  activeTeamWorkersCount,
  resolveAgentsAndTeamsPillSegment,
  teamMemberStatusLabel,
  teamRoleLabel,
  teamsForThread,
  teamStatusLabel,
  visibleTeamWorkers,
} from "./teamLineage.ts";

const NOW = IsoDateTime.make("2026-12-09T12:00:00.000Z");
const EARLIER = IsoDateTime.make("2026-12-09T11:00:00.000Z");

function makeTeamSummary(overrides: {
  readonly id: string;
  readonly orchestratorThreadId?: ThreadId | null;
  readonly status?: TeamRun["status"];
  readonly updatedAt?: IsoDateTime;
  readonly memberCount?: number;
  readonly activeMemberCount?: number;
  readonly workerThreadIds?: ReadonlyArray<ThreadId>;
}): TeamSummary {
  return {
    team: {
      id: TeamId.make(overrides.id),
      title: `Team ${overrides.id}`,
      goal: "Ship feature",
      projectId: ProjectId.make("project-1"),
      orchestratorThreadId:
        overrides.orchestratorThreadId === undefined
          ? ThreadId.make("thread-orchestrator")
          : overrides.orchestratorThreadId,
      status: overrides.status ?? "active",
      createdAt: EARLIER,
      updatedAt: overrides.updatedAt ?? NOW,
      endedAt: null,
    },
    counts: {
      total: 2,
      pending: 0,
      inProgress: 1,
      handoff: 0,
      accepted: 1,
      rejected: 0,
      cancelled: 0,
      ready: 0,
    },
    memberCount: overrides.memberCount ?? 2,
    activeMemberCount: overrides.activeMemberCount ?? 1,
    workerThreadIds: overrides.workerThreadIds ?? [],
  };
}

function makeMember(
  name: string,
  status: TeamMember["status"],
  role: TeamMember["role"] = "implementation",
): TeamMember {
  return {
    teamId: TeamId.make("team-1"),
    name,
    role,
    threadId: ThreadId.make(`thread-${name}`),
    modelSelection: null,
    isolation: "worktree",
    status,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe("teamLineage", () => {
  it("filters teams linked to orchestrator or worker threads and sorts active first", () => {
    const orchestratorId = ThreadId.make("thread-orch");
    const workerId = ThreadId.make("thread-worker");
    const unrelatedId = ThreadId.make("thread-other");

    const completedOlder = makeTeamSummary({
      id: "done-team",
      orchestratorThreadId: orchestratorId,
      status: "completed",
      updatedAt: NOW,
      activeMemberCount: 1,
    });
    const activeWorkerLinked = makeTeamSummary({
      id: "worker-team",
      orchestratorThreadId: unrelatedId,
      workerThreadIds: [workerId],
      status: "active",
      updatedAt: EARLIER,
      activeMemberCount: 2,
    });
    const unrelated = makeTeamSummary({
      id: "unrelated-team",
      orchestratorThreadId: unrelatedId,
      workerThreadIds: [],
    });

    expect(
      teamsForThread([completedOlder, unrelated, activeWorkerLinked], orchestratorId).map(
        (t) => t.team.id,
      ),
    ).toEqual(["done-team"]);
    expect(
      teamsForThread([completedOlder, activeWorkerLinked], workerId).map((t) => t.team.id),
    ).toEqual(["worker-team"]);

    const both = teamsForThread(
      [
        completedOlder,
        makeTeamSummary({
          id: "active-orch-team",
          orchestratorThreadId: orchestratorId,
          status: "active",
          updatedAt: EARLIER,
        }),
      ],
      orchestratorId,
    );
    expect(both.map((t) => t.team.id)).toEqual(["active-orch-team", "done-team"]);
  });

  it("excludes removed workers and sorts remaining workers alphabetically", () => {
    const detail: TeamDetail = {
      team: makeTeamSummary({ id: "team-1" }).team,
      members: [
        makeMember("ui", "working", "design"),
        makeMember("stale", "removed", "general"),
        makeMember("backend", "idle", "implementation"),
      ],
      tasks: [],
      messages: [],
    };

    expect(visibleTeamWorkers(detail).map((m) => m.name)).toEqual(["backend", "ui"]);
    expect(visibleTeamWorkers(null)).toEqual([]);
  });

  it("counts active workers only on active teams and resolves labels", () => {
    const teams = [
      makeTeamSummary({ id: "t1", status: "active", activeMemberCount: 2, memberCount: 3 }),
      makeTeamSummary({ id: "t2", status: "completed", activeMemberCount: 1, memberCount: 2 }),
    ];

    expect(activeTeamWorkersCount(teams)).toBe(2);
    expect(teamRoleLabel("review")).toBe("Review");
    expect(teamMemberStatusLabel("working")).toBe("Working");
    expect(teamStatusLabel("completed")).toBe("Done");

    expect(resolveAgentsAndTeamsPillSegment(null, teams)).toEqual({
      label: "2/5",
      accessibilityLabel: "2 team workers working",
      working: true,
    });

    expect(
      resolveAgentsAndTeamsPillSegment(null, [
        makeTeamSummary({ id: "t2", status: "completed", activeMemberCount: 0, memberCount: 2 }),
      ]),
    ).toEqual({
      label: "1 team",
      accessibilityLabel: "1 team linked",
      working: false,
    });

    expect(resolveAgentsAndTeamsPillSegment(null, [])).toBeNull();
  });
});
