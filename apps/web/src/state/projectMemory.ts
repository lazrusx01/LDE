import { WS_METHODS } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

export const projectMemoryGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:project-memory:get",
  tag: WS_METHODS.projectMemoryGet,
  staleTimeMs: 15_000,
  idleTtlMs: 5 * 60_000,
});

export const projectMemoryExtract = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:project-memory:extract",
  tag: WS_METHODS.projectMemoryExtract,
});

export const projectMemoryUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:project-memory:update",
  tag: WS_METHODS.projectMemoryUpdate,
});

export const projectMemorySummarizePreview = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:project-memory:summarize-preview",
  tag: WS_METHODS.projectMemorySummarizePreview,
});

export const projectMemorySummarize = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:project-memory:summarize",
  tag: WS_METHODS.projectMemorySummarize,
});

export const projectMemoryStartHere = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:project-memory:start-here",
  tag: WS_METHODS.projectMemoryStartHere,
});

export const projectMemoryRestoreDismissed = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:project-memory:restore-dismissed",
  tag: WS_METHODS.projectMemoryRestoreDismissed,
});
