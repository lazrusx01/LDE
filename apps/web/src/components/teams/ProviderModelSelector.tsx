import type { EnvironmentId, TeamTargetSelection } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { parseModelSelectionKey, useTeamProviderGroups } from "./teamModelOptions";

interface SelectOptionItem {
  readonly value: string;
  readonly label: string;
}

export function ProviderModelSelector({
  environmentId,
  value,
  onChange,
  inheritLabel,
  size = "sm",
  disabled = false,
  layout = "row",
}: {
  readonly environmentId: EnvironmentId;
  readonly value: string;
  readonly onChange: (nextValue: string, target: TeamTargetSelection | undefined) => void;
  readonly inheritLabel?: string | undefined;
  readonly size?: "xs" | "sm";
  readonly disabled?: boolean;
  readonly layout?: "row" | "column";
}) {
  const gt = useGT();
  const groups = useTeamProviderGroups(environmentId);
  const parsed = parseModelSelectionKey(value);
  const selectedGroup =
    parsed === null ? undefined : groups.find((group) => group.instanceId === parsed.instanceId);

  const selectedProviderValue =
    selectedGroup !== undefined
      ? selectedGroup.instanceId
      : inheritLabel !== undefined
        ? "inherit"
        : (groups[0]?.instanceId ?? "");

  const providerItems: Array<SelectOptionItem> = [
    ...(inheritLabel !== undefined ? [{ value: "inherit", label: inheritLabel }] : []),
    ...groups.map((group) => {
      const suffix = group.unauthenticated
        ? ` (${gt`sign in required`})`
        : group.exhausted
          ? ` (${gt`quota reached`})`
          : "";
      return {
        value: group.instanceId,
        label: `${group.displayName}${suffix}`,
      };
    }),
  ];

  const activeGroup = groups.find((group) => group.instanceId === selectedProviderValue);
  const modelItems: ReadonlyArray<SelectOptionItem> =
    activeGroup?.models.map((model) => ({
      value: model.value,
      label: model.name,
    })) ?? [];

  const activeModelValue =
    activeGroup !== undefined
      ? activeGroup.models.some((model) => model.value === value)
        ? value
        : (activeGroup.models[0]?.value ?? "")
      : "";

  const handleProviderChange = (nextProvider: unknown) => {
    if (typeof nextProvider !== "string") return;
    if (nextProvider === "inherit") {
      onChange("inherit", undefined);
      return;
    }
    const group = groups.find((candidate) => candidate.instanceId === nextProvider);
    const preferredModel =
      parsed !== null ? group?.models.find((entry) => entry.slug === parsed.model) : undefined;
    const chosen = preferredModel ?? group?.models[0];
    if (chosen !== undefined) {
      onChange(chosen.value, chosen.target);
    }
  };

  const handleModelChange = (nextModelValue: unknown) => {
    if (typeof nextModelValue !== "string" || activeGroup === undefined) return;
    const chosen = activeGroup.models.find((model) => model.value === nextModelValue);
    if (chosen !== undefined) {
      onChange(chosen.value, chosen.target);
    }
  };

  const containerClass =
    layout === "row"
      ? activeGroup !== undefined
        ? "grid grid-cols-1 gap-2 sm:grid-cols-2"
        : "grid grid-cols-1 gap-2"
      : "flex flex-col gap-2";

  return (
    <div className={containerClass}>
      <div className="flex flex-col gap-1">
        <span className="text-2xs text-muted-foreground">{gt`Provider / Account`}</span>
        <Select
          items={providerItems}
          value={selectedProviderValue}
          disabled={disabled || providerItems.length === 0}
          onValueChange={handleProviderChange}
        >
          <SelectTrigger size={size}>
            <SelectValue placeholder={gt`Select provider`} />
          </SelectTrigger>
          <SelectPopup>
            {providerItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>

      {activeGroup !== undefined ? (
        <div className="flex flex-col gap-1">
          <span className="text-2xs text-muted-foreground">{gt`Model`}</span>
          <Select
            items={modelItems}
            value={activeModelValue}
            disabled={disabled || modelItems.length === 0}
            onValueChange={handleModelChange}
          >
            <SelectTrigger size={size}>
              <SelectValue placeholder={gt`Select model`} />
            </SelectTrigger>
            <SelectPopup>
              {modelItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}
    </div>
  );
}
