import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type TeamSetupRequest,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useState } from "react";

import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { subscribeTeamSetupModal, type TeamSetupModalRequest } from "../../teamSetupBus";
import { SetupCoworkersModal } from "./SetupCoworkersModal";

const setupRequestsAtom = environmentAtomList(
  "web-team-setup-requests",
  (environmentId: EnvironmentId) =>
    serverEnvironment.teamSetupRequestsLive({ environmentId, input: {} }),
);

export function TeamSetupCoordinator() {
  const { environments } = useEnvironments();
  const connected = environments.flatMap((environment) =>
    environment.connection.phase === "connected"
      ? [{ environmentId: environment.environmentId }]
      : [],
  );
  const operable = useEnvironmentsWithScope(connected, AuthOrchestrationOperateScope);
  const hosts = connected.filter((host) => operable.has(host.environmentId));
  const snapshots = useAtomValue(
    setupRequestsAtom(environmentIdsKey(hosts.map((host) => host.environmentId))),
  );

  const [manualState, setManualState] = useState<{
    readonly key: number;
    readonly request: TeamSetupModalRequest;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to imperative /team slash command and button trigger bus
  useEffect(() => {
    let counter = 0;
    return subscribeTeamSetupModal((request) => {
      counter += 1;
      setManualState({ key: counter, request });
    });
  }, []);

  let pendingEntry: {
    readonly environmentId: EnvironmentId;
    readonly request: TeamSetupRequest;
  } | null = null;

  for (let index = 0; index < hosts.length; index += 1) {
    const host = hosts[index];
    const atomResult = snapshots[index];
    if (!host || !atomResult) continue;
    const snapshot = AsyncResult.getOrElse(atomResult, () => null);
    const first = snapshot?.requests[0];
    if (first) {
      pendingEntry = { environmentId: host.environmentId, request: first };
      break;
    }
  }

  if (pendingEntry !== null) {
    return (
      <SetupCoworkersModal
        key={pendingEntry.request.requestId}
        mode="approve"
        environmentId={pendingEntry.environmentId}
        request={pendingEntry.request}
      />
    );
  }

  if (manualState !== null) {
    return (
      <SetupCoworkersModal
        key={`manual-${manualState.key}`}
        mode="create"
        open={true}
        onOpenChange={(open) => {
          if (!open) setManualState(null);
        }}
        environmentId={manualState.request.environmentId}
        initialProjectId={manualState.request.projectId}
        initialGoal={manualState.request.initialGoal}
      />
    );
  }

  return null;
}
