import "~/index.css";
import {
  EnvironmentId,
  NodeId,
  ProjectId,
  TeamId,
  TeamTaskId,
  ThreadId,
  type OrchestrationV2ThreadFamily,
  type ServerProvider,
  type TeamDetail,
  type TeamSummary,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  commandSucceeds: false,
  relatedShells: [] as unknown[],
  remoteShells: new Map<string, { title: string }>(),
  connectedEnvironment: null as EnvironmentId | null,
  family: null as OrchestrationV2ThreadFamily | null,
  familyQuery: {},
  teams: [] as ReadonlyArray<TeamSummary>,
  teamsLiveQuery: {},
  teamDetails: new Map<unknown, TeamDetail>(),
  teamDetailAtoms: new Map<string, unknown>(),
  providers: new Map<EnvironmentId, ReadonlyArray<ServerProvider>>(),
  threadTitles: {} as Record<string, string>,
  archivedThreads: [] as unknown[],
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) =>
    atom === null
      ? { data: null, isSuccess: false, isPending: false }
      : {
          data:
            atom === state.familyQuery
              ? state.family
              : atom === state.teamsLiveQuery
                ? { teams: state.teams }
                : state.teamDetails.has(atom)
                  ? state.teamDetails.get(atom)
                  : state.threadTitles,
          isSuccess: true,
          isPending: false,
        }) as never,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      teamsLive: () => state.teamsLiveQuery as never,
      teamDetail: ({ input }: { readonly input: { readonly teamId: string } }) => {
        let token = state.teamDetailAtoms.get(input.teamId);
        if (token === undefined) {
          token = { teamId: input.teamId };
          state.teamDetailAtoms.set(input.teamId, token);
        }
        return token as never;
      },
    },
  };
});

vi.mock(import("../../state/orchestration"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      threadFamily: () => state.familyQuery as never,
    },
  };
});

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => false) as never,
}));

vi.mock(import("../../state/entities"), () => ({
  useReopenedRemoteTasks: () => new Set(),
  useQuietThreadShell: ((ref: { environmentId: EnvironmentId; threadId: ThreadId } | null) =>
    ref ? (state.remoteShells.get(`${ref.environmentId}/${ref.threadId}`) ?? null) : null) as never,
  useQuietThreadProjection: ((ref: unknown) =>
    ref === null ? null : { projection: state.projection }) as never,
  useThreadRelationshipShells: (() =>
    state.projection === null
      ? []
      : [(state.projection as { thread: unknown }).thread, ...state.relatedShells]) as never,
  useProjects: (() => []) as never,
  useHiddenThreadKeys: (() => new Set()) as never,
  useAnyEnvironmentHiding: (() => false) as never,
}));
vi.mock(import("../../state/environments"), () => ({
  // The click rule reads the client setting, whose module asks for these.
  useEnvironments: (() => []) as never,
  usePrimaryEnvironment: (() => null) as never,
  useEnvironment: ((id: EnvironmentId | null) =>
    id !== null && id === state.connectedEnvironment
      ? { label: "Linked machine", connection: { phase: "connected" } }
      : null) as never,
  useEnvironmentProviders: () => state.providers,
}));
vi.mock(import("../../state/peerLinks"), () => ({
  peerLinkEnvironment: { readThread: {} } as never,
  useLinkedEnvironments: (() => new Map()) as never,
}));
vi.mock(import("../../lib/archivedThreadsState"), () => ({
  useArchivedThreadSnapshots: (() => ({
    snapshots: [{ environmentId: "environment", snapshot: { threads: state.archivedThreads } }],
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => async () =>
    state.commandSucceeds
      ? AsyncResult.success(undefined)
      : AsyncResult.failure(Cause.fail(new Error("Connection lost")))) as never,
}));

import { scopeThreadRef } from "@t3tools/client-runtime/environment";

import { render } from "../../../test/render";
import { isMacPlatform } from "../../lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { ToastProvider } from "../ui/toast";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("fork");

function setup() {
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  state.commandSucceeds = false;
  state.relatedShells = [];
  state.remoteShells.clear();
  state.connectedEnvironment = null;
  state.family = null;
  state.teams = [];
  state.teamDetails.clear();
  state.providers = new Map();
  state.threadTitles = { source: "Source" };
  state.archivedThreads = [];
  state.projection = {
    thread: {
      id: threadId,
      title: "Fork",
      activeProviderThreadId: null,
      lineage: { parentThreadId: ThreadId.make("source"), relationshipToParent: "fork" },
      forkedFrom: null,
    },
    runs: [{ id: "run", ordinal: 1, status: "completed" }],
    subagents: [],
    contextTransfers: [],
    providerThreads: [],
    providerSessions: [{ id: "session", status: "ready" }],
  };
}

it.each([["merge", "Could not merge back"]])(
  "clears the previous %s error after a successful retry",
  async (action, title) => {
    setup();
    await using screen = await render(
      <ToastProvider timeout={0}>
        <ThreadRelationshipsPanel
          environmentId={environmentId}
          threadId={threadId}
          showLineage
          showSideChats
        />
      </ToastProvider>,
      { router: "/environment/fork" },
    );

    const runAction = async () => {
      if (action === "merge") {
        await screen.getByRole("button", { name: "Merge back to source conversation" }).click();
      } else {
        await screen.getByRole("button", { name: "More thread actions" }).click();
        await page.getByRole("menuitem", { name: "Disconnect agent session" }).click();
      }
    };

    await runAction();
    await expect.element(page.getByText(title, { exact: true })).toBeVisible();
    expect(screen.router?.state.location.pathname).toBe("/environment/fork");

    state.commandSucceeds = true;
    await runAction();

    await expect.element(page.getByText(title, { exact: true })).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe(
        action === "merge" ? "/environment/source" : "/environment/fork",
      );
    });
    if (action === "disconnect") {
      await expect
        .element(screen.getByRole("button", { name: "More thread actions" }))
        .toBeEnabled();
    }
  },
);

it("opens an idle child beside the thread, and in its place with the modifier", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const childId = ThreadId.make("omitted-child");
  const environmentId = EnvironmentId.make("local");
  state.projection = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: childId,
        nativeTaskRef: null,
        prompt: "Inspect the change",
        title: "Idle child",
        model: null,
        status: "completed",
        result: null,
        startedAt: null,
        completedAt: projection.thread.updatedAt,
        updatedAt: projection.thread.updatedAt,
      },
    ],
  };
  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );
  await screen.getByRole("button", { name: /Previous agents/ }).click();
  const child = screen.getByRole("button", { name: /Idle child/ });
  await expect.element(child).toBeEnabled();
  const panelRef = scopeThreadRef(environmentId, projection.thread.id);
  const panel = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, panelRef);
  await child.click();
  expect(panel()).toMatchObject({
    isOpen: true,
    activeSurfaceId: "thread:omitted-child",
    surfaces: [{ kind: "thread", threadId: childId }],
  });
  expect(screen.router?.state.location.pathname).toBe("/");
  // Idle children can be omitted from the shell; the route loads the child's own detail.
  await child.click({ modifiers: [isMacPlatform(navigator.platform) ? "Meta" : "Control"] });
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/local/omitted-child"),
  );
  expect(panel().surfaces).toHaveLength(1);
});

it("shows linked teams and workers in Lineage and opens workers or the team board", async () => {
  setup();
  const projection = makeThreadProjectionFixture();
  const environmentId = EnvironmentId.make("local");
  const teamId = TeamId.make("team-1");
  const uiThreadId = ThreadId.make("worker-ui");
  const backendThreadId = ThreadId.make("worker-backend");
  const now = "2026-12-09T00:00:00.000Z";
  const teamRun = {
    id: teamId,
    title: "OTP Settlement",
    goal: "Build UI and API in parallel",
    projectId: ProjectId.make("project-1"),
    orchestratorThreadId: projection.thread.id,
    status: "active" as const,
    createdAt: now,
    updatedAt: now,
    endedAt: null,
  };
  const summary: TeamSummary = {
    team: teamRun,
    counts: {
      total: 2,
      pending: 0,
      inProgress: 1,
      handoff: 1,
      accepted: 0,
      rejected: 0,
      cancelled: 0,
      ready: 0,
    },
    memberCount: 2,
    activeMemberCount: 1,
    workerThreadIds: [uiThreadId, backendThreadId],
  };
  let token = state.teamDetailAtoms.get(teamId);
  if (token === undefined) {
    token = { teamId };
    state.teamDetailAtoms.set(teamId, token);
  }
  state.teams = [summary];
  state.teamDetails.set(token, {
    team: teamRun,
    members: [
      {
        teamId,
        name: "ui",
        role: "design",
        threadId: uiThreadId,
        modelSelection: null,
        isolation: "worktree",
        status: "working",
        createdAt: now,
        updatedAt: now,
      },
      {
        teamId,
        name: "backend",
        role: "implementation",
        threadId: backendThreadId,
        modelSelection: null,
        isolation: "worktree",
        status: "idle",
        createdAt: now,
        updatedAt: now,
      },
    ],
    tasks: [
      {
        teamId,
        id: TeamTaskId.make("task-1"),
        title: "Build filter modal",
        description: "",
        acceptanceCriteria: null,
        status: "in_progress",
        dependsOn: [],
        blockedBy: [],
        ready: true,
        assignee: "ui",
        claimedByThreadId: uiThreadId,
        handoffSummary: null,
        handoffArtifacts: [],
        acceptanceVerdict: null,
        revision: 1,
        createdAt: now,
        updatedAt: now,
        handoffAt: null,
        decidedAt: null,
      },
    ],
    messages: [],
  });

  await using screen = await render(
    <ThreadRelationshipsPanel
      environmentId={environmentId}
      threadId={projection.thread.id}
      showLineage
      showSideChats
    />,
  );

  await expect.element(screen.getByText("Lineage · 1 running")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /OTP Settlement/ })).toBeVisible();
  const uiWorker = screen.getByRole("button", { name: /ui · Design · Working/ });
  const backendWorker = screen.getByRole("button", { name: /backend · Implementation · Idle/ });
  await expect.element(uiWorker).toBeVisible();
  await expect.element(backendWorker).toBeVisible();

  await uiWorker.click();
  expect(
    selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      scopeThreadRef(environmentId, projection.thread.id),
    ),
  ).toMatchObject({
    isOpen: true,
    activeSurfaceId: "thread:worker-ui",
    surfaces: [{ kind: "thread", threadId: uiThreadId }],
  });

  await screen.getByRole("button", { name: /Open team OTP Settlement/ }).click();
  await vi.waitFor(() => {
    expect(screen.router?.state.location.pathname).toBe("/teams");
    expect(screen.router?.state.location.search).toMatchObject({ env: "local", team: "team-1" });
  });
});
