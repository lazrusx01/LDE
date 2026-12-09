import {
  teamMemberStatusLabel,
  teamRoleLabel,
  teamStatusLabel,
  visibleTeamWorkers,
} from "@t3tools/client-runtime/state/team-lineage";
import type { EnvironmentId, TeamMemberStatus, TeamSummary, ThreadId } from "@t3tools/contracts";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListSection } from "../../components/ui/ListSection";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { SUBAGENT_TONE_TEXT_CLASS, SubagentStatusDot } from "./SubagentStatusDot";

type TeamDotTone = keyof typeof SUBAGENT_TONE_TEXT_CLASS;

function teamDotTone(status: TeamSummary["team"]["status"], activeWorkers: number): TeamDotTone {
  if (status === "active") return activeWorkers > 0 ? "working" : "completed";
  if (status === "completed") return "completed";
  return "stopped";
}

function teamMemberDotTone(status: Exclude<TeamMemberStatus, "removed">): TeamDotTone {
  switch (status) {
    case "working":
      return "working";
    case "idle":
      return "completed";
    case "stopped":
      return "stopped";
  }
}

export function ThreadTeamGroup({
  environmentId,
  currentThreadId,
  summary,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly currentThreadId: ThreadId;
  readonly summary: TeamSummary;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const detailQuery = useEnvironmentQuery(
    serverEnvironment.teamDetail({
      environmentId,
      input: { teamId: summary.team.id },
    }),
  );
  const detail = detailQuery.data;
  const workers = visibleTeamWorkers(detail);
  const activeWorkers =
    detail === null
      ? summary.team.status === "active"
        ? summary.activeMemberCount
        : 0
      : summary.team.status === "active"
        ? workers.filter((worker) => worker.status === "working").length
        : 0;
  const orchestratorThreadId = summary.team.orchestratorThreadId;
  const showOrchestratorRow =
    orchestratorThreadId !== null && orchestratorThreadId !== currentThreadId;
  const totalCount = detail === null ? summary.memberCount : workers.length;
  const statusBadge =
    activeWorkers > 0
      ? gt`${activeWorkers}/${totalCount} working`
      : teamStatusLabel(summary.team.status, messages);

  return (
    <ListSection
      title={summary.team.title}
      titleIcon={
        <SubagentStatusDot
          tone={teamDotTone(summary.team.status, activeWorkers)}
          placement="sheet"
        />
      }
      trailing={
        <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
          {statusBadge}
        </Text>
      }
      footer={summary.team.goal.trim().length > 0 ? summary.team.goal : undefined}
    >
      {showOrchestratorRow ? (
        <RowPressable
          accessibilityRole="button"
          accessibilityLabel={gt`Open team orchestrator thread`}
          className={cn(
            "px-4 py-3",
            (workers.length > 0 || detail === null) && "border-b border-border",
          )}
          onPress={() => onOpenThread(orchestratorThreadId)}
        >
          <View className="flex-row items-center gap-3">
            <SubagentStatusDot
              tone={summary.team.status === "active" ? "working" : "completed"}
              placement="sheet"
            />
            <View className="min-w-0 flex-1 flex-row items-baseline gap-1.5">
              <Text numberOfLines={1} className="font-t3-medium text-sm text-foreground">
                <T>Orchestrator</T>
              </Text>
              <Text className="text-xs text-foreground-muted">·</Text>
              <Text className="text-xs text-foreground-muted">
                <T>Lead</T>
              </Text>
            </View>
            <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-subtle" />
          </View>
        </RowPressable>
      ) : null}

      {detail === null ? (
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {gt`${plural(
              { count: summary.memberCount },
              {
                one: part`Loading ${{ count: summary.memberCount }} worker…`,
                other: part`Loading ${{ count: summary.memberCount }} workers…`,
              },
            )}`}
          </Text>
        </View>
      ) : workers.length === 0 ? (
        showOrchestratorRow ? null : (
          <View className="px-4 py-3">
            <Text className="text-xs text-foreground-muted">
              <T>No active workers.</T>
            </Text>
          </View>
        )
      ) : (
        workers.map((worker, index) => {
          const workerThreadId = worker.threadId;
          const isCurrent = workerThreadId === currentThreadId;
          const canOpen = workerThreadId !== null && !isCurrent;
          const status = worker.status === "removed" ? "stopped" : worker.status;
          const tone = teamMemberDotTone(status);
          const role = teamRoleLabel(worker.role, messages);
          const statusText = isCurrent ? gt`Current` : teamMemberStatusLabel(status, messages);

          return (
            <RowPressable
              key={worker.name}
              disabled={!canOpen}
              accessibilityRole={canOpen ? "button" : undefined}
              accessibilityLabel={`${worker.name} · ${role} · ${statusText}`}
              className={cn("px-4 py-3", index < workers.length - 1 && "border-b border-border")}
              onPress={() => {
                if (canOpen) {
                  onOpenThread(workerThreadId);
                }
              }}
            >
              <View className="flex-row items-center gap-3">
                <SubagentStatusDot tone={tone} placement="sheet" />
                <View className="min-w-0 flex-1 flex-row items-baseline gap-1.5">
                  <Text numberOfLines={1} className="shrink font-t3-medium text-sm text-foreground">
                    {worker.name}
                  </Text>
                  <Text
                    accessibilityElementsHidden
                    importantForAccessibility="no"
                    className="shrink-0 text-xs text-foreground-muted"
                  >
                    ·
                  </Text>
                  <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
                    {role}
                  </Text>
                </View>
                <Text
                  className={cn(
                    "shrink-0 text-xs font-t3-medium",
                    !isCurrent && status === "working"
                      ? SUBAGENT_TONE_TEXT_CLASS[tone]
                      : "text-foreground-muted",
                  )}
                >
                  {statusText}
                </Text>
                {canOpen ? (
                  <SymbolView
                    name="chevron.right"
                    size={12}
                    tintColorClassName="accent-icon-subtle"
                  />
                ) : null}
              </View>
            </RowPressable>
          );
        })
      )}
    </ListSection>
  );
}
