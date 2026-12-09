import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type {
  EnvironmentId,
  ServerProvider,
  TeamDetail,
  TeamId,
  TeamMember,
  TeamMemberRole,
  TeamMemberStatus,
  TeamSummary,
  TeamTask,
  ThreadId,
} from "@t3tools/contracts";
import { ChevronDownIcon, CornerLeftUpIcon, UsersIcon, BotIcon } from "lucide-react";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { useState } from "react";

import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { cn } from "../../lib/utils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadRelationshipIcon } from "./ThreadRelationshipIcon";
import {
  THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS,
} from "./threadDetailsPanelStyles";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const TEAM_STATUS_LABEL = {
  active: msg({ context: "team lineage status" })`Active`,
  completed: msg({ context: "team lineage status" })`Done`,
  cancelled: msg({ context: "team lineage status" })`Cancelled`,
} satisfies Record<TeamSummary["team"]["status"], string | Msg>;

const TEAM_MEMBER_STATUS_LABEL = {
  working: msg({ context: "team worker status" })`Working`,
  idle: msg({ context: "team worker status" })`Idle`,
  stopped: msg({ context: "team worker status" })`Stopped`,
  removed: msg({ context: "team worker status" })`Removed`,
} satisfies Record<TeamMemberStatus, string | Msg>;

const TEAM_ROLE_LABEL = {
  implementation: msg({ context: "team worker role" })`Implementation`,
  research: msg({ context: "team worker role" })`Research`,
  review: msg({ context: "team worker role" })`Review`,
  design: msg({ context: "team worker role" })`Design`,
  test: msg({ context: "team worker role" })`Test`,
  general: msg({ context: "team worker role" })`General`,
} satisfies Record<TeamMemberRole, string | Msg>;

function teamMemberIconStatus(status: TeamMemberStatus): string {
  switch (status) {
    case "working":
      return "running";
    case "idle":
      return "completed";
    case "stopped":
      return "cancelled";
    case "removed":
      return "idle";
  }
}

function teamIconStatus(status: TeamSummary["team"]["status"], activeWorkers: number): string {
  if (status === "active") return activeWorkers > 0 ? "running" : "waiting";
  if (status === "completed") return "completed";
  return "cancelled";
}

function memberAssignedTask(
  member: TeamMember,
  tasks: ReadonlyArray<TeamTask>,
): TeamTask | undefined {
  if (member.threadId !== null) {
    const claimed = tasks.find(
      (task) => task.claimedByThreadId === member.threadId && task.status !== "cancelled",
    );
    if (claimed) return claimed;
  }
  return tasks.find((task) => task.assignee === member.name && task.status !== "cancelled");
}

function TeamWorkerRow({
  member,
  task,
  isCurrentThread,
  providers,
  providerEntries,
  onOpenThread,
}: {
  readonly member: TeamMember;
  readonly task: TeamTask | undefined;
  readonly isCurrentThread: boolean;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly onOpenThread: (threadId: ThreadId, intent: SideThreadOpenIntent) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const trigger = useSideThreadTrigger();
  const provider = providers?.find(
    (entry) => entry.instanceId === member.modelSelection?.instanceId,
  );
  const roleLabel = m(TEAM_ROLE_LABEL[member.role]);
  const statusLabel = m(TEAM_MEMBER_STATUS_LABEL[member.status]);
  const threadId = member.threadId;
  const canOpen = threadId !== null && !isCurrentThread;

  return (
    <li className="group relative flex h-8 items-center rounded-lg">
      <Tooltip>
        <TooltipTrigger
          delay={200}
          render={
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              aria-label={gt`${{ name: member.name }} · ${{ role: roleLabel }} · ${{ status: statusLabel }}`}
              disabled={!canOpen}
              {...(canOpen ? trigger((intent) => onOpenThread(threadId, intent)) : {})}
            />
          }
        >
          <ThreadRelationshipIcon
            driver={provider?.driver}
            provider={provider}
            providerEntries={providerEntries}
            fallbackIcon={BotIcon}
            status={teamMemberIconStatus(member.status)}
          />
          <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
            <span className="truncate text-left text-sm font-medium leading-4 text-foreground/85">
              {member.name}
            </span>
            <span className="truncate text-2xs font-normal text-muted-foreground">{roleLabel}</span>
          </span>
          <span
            className={cn(
              "shrink-0 text-2xs",
              member.status === "working" ? "text-info" : "text-muted-foreground",
            )}
          >
            {isCurrentThread ? gt`Current` : statusLabel}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="left">
          <div className="space-y-0.5">
            <span className="block font-medium">
              {member.name} · {roleLabel}
            </span>
            {member.modelSelection ? (
              <span className="block text-muted-foreground">
                {provider?.displayName ?? member.modelSelection.instanceId} ·{" "}
                {member.modelSelection.model}
              </span>
            ) : null}
            <span className="block text-muted-foreground">
              {member.isolation === "worktree" ? gt`Worktree isolation` : gt`Shared workspace`}
              {" · "}
              {statusLabel}
            </span>
            {task ? (
              <span className="block text-muted-foreground">
                {gt`Task`}: {task.title}
              </span>
            ) : null}
          </div>
        </TooltipPopup>
      </Tooltip>
    </li>
  );
}

/** Displays a team linked to the active thread along with each worker's role and live status. */
export function ThreadLineageTeamRow({
  environmentId,
  summary,
  currentThreadId,
  providers,
  providerEntries,
  defaultExpanded,
  onOpenThread,
  onOpenTeamBoard,
}: {
  readonly environmentId: EnvironmentId;
  readonly summary: TeamSummary;
  readonly currentThreadId: ThreadId;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly defaultExpanded: boolean;
  readonly onOpenThread: (threadId: ThreadId, intent: SideThreadOpenIntent) => void;
  readonly onOpenTeamBoard: (teamId: TeamId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const trigger = useSideThreadTrigger();
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
  const expanded = expandedOverride ?? defaultExpanded;

  const detailQuery = useEnvironmentQuery(
    serverEnvironment.teamDetail({
      environmentId,
      input: { teamId: summary.team.id },
    }),
  );
  const detail = detailQuery.data as TeamDetail | undefined;
  const members = (detail?.members ?? []).filter((member) => member.status !== "removed");
  const tasks = detail?.tasks ?? [];
  const activeWorkers =
    detail === undefined
      ? summary.activeMemberCount
      : members.filter((member) => member.status === "working").length;
  const orchestratorThreadId = summary.team.orchestratorThreadId;
  const showOrchestratorLink =
    orchestratorThreadId !== null && orchestratorThreadId !== currentThreadId;
  const countLabel =
    activeWorkers > 0
      ? gt`${{ count: activeWorkers }}/${{ total: members.length || summary.memberCount }} working`
      : m(TEAM_STATUS_LABEL[summary.team.status]);

  return (
    <li className="group" data-team-expanded={expanded ? "" : undefined}>
      <div className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}>
        <Tooltip>
          <TooltipTrigger
            delay={200}
            render={
              <ThreadDetailsControl
                size="sm"
                variant="ghost"
                part="primary"
                aria-label={gt`Open team ${{ title: summary.team.title }}`}
                onClick={() => onOpenTeamBoard(summary.team.id)}
              />
            }
          >
            <ThreadRelationshipIcon
              anyInstanceBadge={false}
              fallbackIcon={UsersIcon}
              status={teamIconStatus(summary.team.status, activeWorkers)}
            />
            <span className="min-w-0 flex-1 truncate text-left text-sm font-medium leading-4 text-foreground/85">
              {summary.team.title}
            </span>
            <span className="shrink-0 text-2xs font-normal tabular-nums text-muted-foreground">
              {countLabel}
            </span>
          </TooltipTrigger>
          <TooltipPopup side="left">
            <div className="space-y-0.5">
              <span className="block font-medium">{summary.team.title}</span>
              <span className="block text-muted-foreground">{summary.team.goal}</span>
              <span className="block text-muted-foreground">{gt`Open team board`}</span>
            </div>
          </TooltipPopup>
        </Tooltip>
        <span aria-hidden="true" className={THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS} />
        <ThreadDetailsControl
          size="sm"
          variant="ghost"
          part="secondary"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? gt`Collapse team ${{ title: summary.team.title }}`
              : gt`Expand team ${{ title: summary.team.title }}`
          }
          onClick={() => setExpandedOverride((current) => !(current ?? defaultExpanded))}
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 text-muted-foreground transition-transform",
              !expanded && "-rotate-90",
            )}
          />
        </ThreadDetailsControl>
      </div>
      {expanded ? (
        <ul aria-label={gt`Team workers`} className="m-0 list-none p-0 ps-4">
          {showOrchestratorLink ? (
            <li className="group relative flex h-8 items-center rounded-lg">
              <ThreadDetailsControl
                size="sm"
                variant="ghost"
                part="row"
                aria-label={gt`Open team orchestrator thread`}
                {...trigger((intent) => onOpenThread(orchestratorThreadId, intent))}
              >
                <ThreadRelationshipIcon
                  fallbackIcon={CornerLeftUpIcon}
                  status={summary.team.status === "active" ? "running" : "completed"}
                />
                <span className="min-w-0 flex-1 truncate text-left text-sm font-medium leading-4 text-foreground/85">
                  {gt`Orchestrator`}
                </span>
                <span className="shrink-0 text-2xs text-muted-foreground">{gt`Lead`}</span>
              </ThreadDetailsControl>
            </li>
          ) : null}
          {members.map((member) => (
            <TeamWorkerRow
              key={member.name}
              member={member}
              task={memberAssignedTask(member, tasks)}
              isCurrentThread={member.threadId === currentThreadId}
              providers={providers}
              providerEntries={providerEntries}
              onOpenThread={onOpenThread}
            />
          ))}
          {members.length === 0 && !showOrchestratorLink ? (
            <li className="px-2.5 py-1.5 text-2xs text-muted-foreground/70">
              {detailQuery.isPending ? gt`Loading workers…` : gt`No workers yet`}
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}
