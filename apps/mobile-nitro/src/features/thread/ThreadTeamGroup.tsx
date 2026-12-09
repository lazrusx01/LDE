import { useAtomValue } from "@effect/atom-react";
import {
  teamMemberStatusLabel,
  teamRoleLabel,
  teamStatusLabel,
  visibleTeamWorkers,
} from "@t3tools/client-runtime/state/team-lineage";
import type { EnvironmentId, TeamMemberStatus, TeamSummary, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, part, plural } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

function teamStatusColor(
  status: TeamSummary["team"]["status"],
  activeWorkers: number,
  theme: ReturnType<typeof useTheme>,
): string {
  if (status === "active") return activeWorkers > 0 ? theme.working : theme.done;
  if (status === "completed") return theme.done;
  return theme.muted;
}

function workerStatusColor(
  status: Exclude<TeamMemberStatus, "removed">,
  theme: ReturnType<typeof useTheme>,
): string {
  switch (status) {
    case "working":
      return theme.working;
    case "idle":
      return theme.done;
    case "stopped":
      return theme.muted;
  }
}

export function ThreadTeamGroup({
  environmentId,
  currentThreadId,
  summary,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly currentThreadId: ThreadId;
  readonly summary: TeamSummary;
  readonly onOpen: (threadId: ThreadId, title: string) => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const detailResult = useAtomValue(
    serverEnvironment.teamDetail({
      environmentId,
      input: { teamId: summary.team.id },
    }),
  );
  const detail = AsyncResult.getOrElse(detailResult, () => null);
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
  const headerStatus =
    activeWorkers > 0
      ? m(msg`${{ count: activeWorkers }}/${{ total: totalCount }} working`)
      : teamStatusLabel(summary.team.status, m);
  const headerDotColor = teamStatusColor(summary.team.status, activeWorkers, theme);

  return (
    <View layout={{ gap: 6 }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingLeft: 4,
          paddingRight: 4,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <View
            layout={{ width: 8, height: 8 }}
            style={{ background: headerDotColor, cornerRadius: 4 }}
          />
          <Text
            fontSize={13}
            fontWeight="medium"
            color={theme.secondary}
            numberOfLines={1}
            layout={{ flexShrink: 1 }}
          >
            {summary.team.title}
          </Text>
        </View>
        <Text fontSize={12} fontWeight="medium" color={theme.muted}>
          {headerStatus}
        </Text>
      </View>

      <View
        layout={{ overflow: "hidden" }}
        style={{ background: theme.groupedCard, cornerRadius: 16 }}
      >
        {showOrchestratorRow ? (
          <View>
            <Pressable
              onPress={() => onOpen(orchestratorThreadId, m(msg("Orchestrator")))}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                paddingLeft: 14,
                paddingRight: 14,
                paddingTop: 11,
                paddingBottom: 11,
              }}
            >
              <View
                layout={{ width: 7, height: 7 }}
                style={{
                  background: summary.team.status === "active" ? theme.working : theme.done,
                  cornerRadius: 4,
                }}
              />
              <View layout={{ flexDirection: "row", alignItems: "baseline", gap: 6, flex: 1 }}>
                <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
                  {m(msg("Orchestrator"))}
                </Text>
                <Text fontSize={12} color={theme.muted}>
                  {`· ${m(msg("Lead"))}`}
                </Text>
              </View>
              <Icon name="chevron.right" size={12} color={theme.muted} />
            </Pressable>
            {workers.length > 0 || detail === null ? (
              <View
                layout={{ height: 1, marginLeft: 31 }}
                style={{ background: theme.separator }}
              />
            ) : null}
          </View>
        ) : null}

        {detail === null ? (
          <View
            layout={{
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 11,
              paddingBottom: 11,
            }}
          >
            <Text fontSize={12} color={theme.muted}>
              {m(
                msg`${plural(
                  { count: summary.memberCount },
                  {
                    one: part`Loading ${{ count: summary.memberCount }} worker…`,
                    other: part`Loading ${{ count: summary.memberCount }} workers…`,
                  },
                )}`,
              )}
            </Text>
          </View>
        ) : workers.length === 0 ? (
          showOrchestratorRow ? null : (
            <View
              layout={{
                paddingLeft: 14,
                paddingRight: 14,
                paddingTop: 11,
                paddingBottom: 11,
              }}
            >
              <Text fontSize={12} color={theme.muted}>
                {m(msg("No active workers."))}
              </Text>
            </View>
          )
        ) : (
          workers.map((worker, index) => {
            const workerThreadId = worker.threadId;
            const isCurrent = workerThreadId === currentThreadId;
            const canOpen = workerThreadId !== null && !isCurrent;
            const status = worker.status === "removed" ? "stopped" : worker.status;
            const dotColor = workerStatusColor(status, theme);
            const roleLabel = teamRoleLabel(worker.role, m);
            const statusLabel = isCurrent ? m(msg("Current")) : teamMemberStatusLabel(status, m);

            const rowLayout = {
              flexDirection: "row" as const,
              alignItems: "center" as const,
              gap: 10,
              paddingLeft: 14,
              paddingRight: 14,
              paddingTop: 11,
              paddingBottom: 11,
            };
            const rowContent = (
              <>
                <View
                  layout={{ width: 7, height: 7 }}
                  style={{ background: dotColor, cornerRadius: 4 }}
                />
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "baseline",
                    gap: 6,
                    flex: 1,
                  }}
                >
                  <Text
                    fontSize={14}
                    fontWeight="medium"
                    color={theme.foreground}
                    numberOfLines={1}
                    layout={{ flexShrink: 1 }}
                  >
                    {worker.name}
                  </Text>
                  <Text fontSize={12} color={theme.muted} numberOfLines={1}>
                    {`· ${roleLabel}`}
                  </Text>
                </View>
                <Text
                  fontSize={12}
                  fontWeight="medium"
                  color={!isCurrent && status === "working" ? dotColor : theme.muted}
                >
                  {statusLabel}
                </Text>
                {canOpen ? <Icon name="chevron.right" size={12} color={theme.muted} /> : null}
              </>
            );

            return (
              <View key={worker.name}>
                {index > 0 ? (
                  <View
                    layout={{ height: 1, marginLeft: 31 }}
                    style={{ background: theme.separator }}
                  />
                ) : null}
                {canOpen ? (
                  <Pressable onPress={() => onOpen(workerThreadId, worker.name)} layout={rowLayout}>
                    {rowContent}
                  </Pressable>
                ) : (
                  <View layout={rowLayout}>{rowContent}</View>
                )}
              </View>
            );
          })
        )}
      </View>

      {summary.team.goal.trim().length > 0 ? (
        <Text
          fontSize={12}
          color={theme.muted}
          numberOfLines={2}
          layout={{ paddingLeft: 4, paddingRight: 4 }}
        >
          {summary.team.goal}
        </Text>
      ) : null}
    </View>
  );
}
