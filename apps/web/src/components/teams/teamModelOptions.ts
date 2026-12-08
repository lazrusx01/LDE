import { useAtomValue } from "@effect/atom-react";
import {
  type EnvironmentId,
  ProviderInstanceId,
  type RuntimeMode,
  type TeamMemberRole,
  type TeamTargetSelection,
} from "@t3tools/contracts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Cause from "effect/Cause";

import { useNowMinute } from "../../hooks/useNowMinute";
import { serverEnvironment } from "../../state/server";

export interface ProviderModelChoice {
  readonly slug: string;
  readonly name: string;
  readonly value: string;
  readonly target: TeamTargetSelection;
}

export interface TeamProviderGroup {
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly driver: string;
  readonly exhausted: boolean;
  readonly unauthenticated: boolean;
  readonly models: ReadonlyArray<ProviderModelChoice>;
}

export const ROLE_OPTIONS: ReadonlyArray<TeamMemberRole> = [
  "implementation",
  "research",
  "review",
  "design",
  "test",
  "general",
];

export const RUNTIME_MODE_OPTIONS: ReadonlyArray<RuntimeMode> = [
  "full-access",
  "auto",
  "auto-accept-edits",
  "approval-required",
];

export function extractCommandError(cause: Cause.Cause<unknown>): string {
  const squashed = Cause.squash(cause);
  if (squashed instanceof Error && squashed.message.trim().length > 0) {
    return squashed.message;
  }
  if (
    typeof squashed === "object" &&
    squashed !== null &&
    "message" in squashed &&
    typeof squashed.message === "string"
  ) {
    return squashed.message;
  }
  return String(squashed);
}

export function targetSelectionToKey(target: TeamTargetSelection | null | undefined): string {
  if (!target?.providerInstanceId || !target.model) return "inherit";
  return `${target.providerInstanceId}\0${target.model}`;
}

export function parseModelSelectionKey(
  value: string,
): { readonly instanceId: string; readonly model: string } | null {
  if (value === "inherit" || !value.includes("\0")) return null;
  const [instanceId, model] = value.split("\0");
  if (!instanceId || !model) return null;
  return { instanceId, model };
}

export function useTeamProviderGroups(
  environmentId: EnvironmentId,
): ReadonlyArray<TeamProviderGroup> {
  const nowMinute = useNowMinute();
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const nowMs = Date.parse(`${nowMinute}:00Z`);
  const groups: Array<TeamProviderGroup> = [];
  for (const provider of providers) {
    if (!provider.enabled || provider.status === "disabled") continue;
    const models = provider.models
      .filter((model) => !model.isLegacy)
      .map((model) => ({
        slug: model.slug,
        name: model.name,
        value: `${provider.instanceId}\0${model.slug}`,
        target: {
          providerInstanceId: ProviderInstanceId.make(provider.instanceId),
          model: model.slug,
        },
      }));
    if (models.length === 0) continue;
    groups.push({
      instanceId: ProviderInstanceId.make(provider.instanceId),
      displayName: provider.displayName ?? provider.driver,
      driver: provider.driver,
      exhausted: exhaustedUsageWindow(provider, nowMs) !== undefined,
      unauthenticated: provider.auth.status === "unauthenticated",
      models,
    });
  }
  return groups;
}
