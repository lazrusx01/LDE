import { RegistryContext } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  mapAtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useContext } from "react";
import { useGT, useMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { agentSessionImport } from "../state/agentSessions";
import { projectMemoryGet, projectMemoryStartHere } from "../state/projectMemory";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { useNewThreadHandler } from "./useHandleNewThread";

export function useStartFromProjectMemory() {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const registry = useContext(RegistryContext);
  const handleNewThread = useNewThreadHandler();
  const startHereCommand = useAtomCommand(projectMemoryStartHere, { reportFailure: false });
  const importCommand = useAtomCommand(agentSessionImport, { reportFailure: false });

  const refreshMemory = (environmentId: EnvironmentId, projectId: ProjectId) => {
    registry.refresh(projectMemoryGet({ environmentId, input: { projectId } }));
  };

  const startWhereYouLeftOff = async (input: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly importLatestSession?: boolean;
  }) => {
    const result = mapAtomCommandResult(
      await startHereCommand({
        environmentId: input.environmentId,
        input: {
          projectId: input.projectId,
          ...(input.importLatestSession === undefined
            ? {}
            : { importLatestSession: input.importLatestSession }),
        },
      }),
      (value) => value,
    );
    if (result._tag === "Failure") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not start from project memory`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`An error occurred.`,
        }),
      );
      return null;
    }

    refreshMemory(input.environmentId, input.projectId);
    const { threadId, imported } = result.value;
    if (threadId !== null) {
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(input.environmentId, threadId)),
      });
      toastManager.add({
        type: "success",
        title: imported
          ? gt`Imported latest Codex session with project memory`
          : gt`Opened latest Codex session`,
      });
      return result.value;
    }

    await handleNewThread(scopeProjectRef(input.environmentId, input.projectId));
    toastManager.add({
      type: "success",
      title: gt`Started thread with project memory ready`,
    });
    return result.value;
  };

  const importCodexSessions = async (input: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly workspaceRoot?: string;
    readonly includeDismissed?: boolean;
  }) => {
    const result = mapAtomCommandResult(
      await importCommand({
        environmentId: input.environmentId,
        input: {
          projectId: input.projectId,
          ...(input.workspaceRoot === undefined
            ? {}
            : { expectedWorkspaceRoot: input.workspaceRoot }),
          ...(input.includeDismissed === undefined
            ? {}
            : { includeDismissed: input.includeDismissed }),
        },
      }),
      (value) => value,
    );
    refreshMemory(input.environmentId, input.projectId);
    if (result._tag === "Failure") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not import Codex sessions`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ?? gt`An error occurred.`,
        }),
      );
      return null;
    }
    toastManager.add({
      type: "success",
      title: gt`Imported ${{ count: String(result.value.importedCount) }} session(s)`,
      description:
        result.value.skippedCount > 0
          ? gt`${{ count: String(result.value.skippedCount) }} session(s) skipped.`
          : undefined,
    });
    return result.value;
  };

  return {
    refreshMemory,
    startWhereYouLeftOff,
    importCodexSessions,
  };
}
