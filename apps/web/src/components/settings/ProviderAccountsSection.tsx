import {
  resolveProviderInstanceEnabled,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { T, useGT } from "gt-react";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Switch } from "../ui/switch";
import { AddAntigravityAccountDialog } from "./AddAntigravityAccountDialog";
import { AddClaudeAccountDialog } from "./AddClaudeAccountDialog";
import { AddManagedCodexAccountDialog, CodexSetupSection } from "./CodexSetupSection";
import { readCodexSetupMode } from "./CodexSetupSection.logic";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export interface ProviderAccountEntry {
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly isDefault: boolean;
  readonly liveProvider: ServerProvider | undefined;
}

export function ProviderAccountsSection({
  driver,
  providerLabel,
  environmentId,
  environmentLabel,
  selectedInstanceId,
  readOnly,
  canWriteSettings,
  accounts,
  onSelectInstance,
  onUpdateInstance,
  onDeleteInstance,
  onOpenAddConnection,
}: {
  readonly driver: ProviderDriverKind;
  readonly providerLabel: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly selectedInstanceId: ProviderInstanceId;
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly accounts: ReadonlyArray<ProviderAccountEntry>;
  readonly onSelectInstance: (instanceId: ProviderInstanceId) => void;
  readonly onUpdateInstance: (
    instanceId: ProviderInstanceId,
    previous: ProviderInstanceConfig,
    next: ProviderInstanceConfig,
  ) => void;
  readonly onDeleteInstance: (
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  ) => void;
  readonly onOpenAddConnection?: (() => void) | undefined;
}) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00Z`);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [expandedInstanceId, setExpandedInstanceId] = useState<ProviderInstanceId | null>(
    selectedInstanceId,
  );

  const connectedCount = accounts.filter(
    (account) =>
      resolveProviderInstanceEnabled(account.instance) &&
      account.liveProvider?.auth.status === "authenticated",
  ).length;

  const sectionTitle =
    driver === "antigravity"
      ? gt`Google accounts`
      : driver === "codex"
        ? gt`ChatGPT & Codex accounts`
        : driver === "claudeAgent"
          ? gt`Claude accounts`
          : gt`${{ provider: providerLabel }} connections`;

  const sectionDescription =
    driver === "antigravity" || driver === "codex" || driver === "claudeAgent"
      ? gt`Connect separate ${{ provider: providerLabel }} accounts (for example Personal and Work) in one place, or assign specific accounts to coworkers.`
      : gt`Manage multiple ${{ provider: providerLabel }} connections and credentials cleanly inside one section.`;

  const supportsDedicatedAddWizard =
    driver === "antigravity" || driver === "codex" || driver === "claudeAgent";
  const canAddAccount =
    !readOnly && (supportsDedicatedAddWizard || onOpenAddConnection !== undefined);

  const handleAddClick = () => {
    if (supportsDedicatedAddWizard) {
      setAddAccountOpen(true);
    } else {
      onOpenAddConnection?.();
    }
  };

  return (
    <SettingsSection
      title={sectionTitle}
      description={sectionDescription}
      headerAction={
        <div className="flex flex-wrap items-center gap-2">
          <Badge size="sm" variant={connectedCount > 0 ? "success" : "secondary"}>
            {gt`${{ connected: connectedCount }} / ${{ total: accounts.length }} connected`}
          </Badge>
          {canAddAccount ? (
            <Button size="xs" variant="outline" onClick={handleAddClick}>
              <PlusIcon className="size-3.5" />
              <T>Add account</T>
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="divide-y divide-border/50">
        {accounts.map((account) => {
          const enabled = resolveProviderInstanceEnabled(account.instance);
          const authenticated = enabled && account.liveProvider?.auth.status === "authenticated";
          const authEmail = account.liveProvider?.auth.email?.trim();
          const authLabel = account.liveProvider?.auth.label?.trim();
          const exhausted =
            enabled &&
            account.liveProvider !== undefined &&
            exhaustedUsageWindow(account.liveProvider, nowMs) !== undefined;
          const label =
            account.instance.displayName?.trim() ||
            (account.isDefault
              ? gt`${{ provider: providerLabel }} (Default)`
              : String(account.instanceId));
          const expanded = expandedInstanceId === account.instanceId;
          const codexManaged =
            driver === "codex" && readCodexSetupMode(account.instance.config) === "managed";

          const statusDotClass = !enabled
            ? "bg-muted-foreground/50"
            : authenticated
              ? exhausted
                ? "bg-warning"
                : "bg-success"
              : "bg-warning";

          const statusText = !enabled
            ? gt`Disabled`
            : authenticated
              ? authEmail
                ? gt`Authenticated · ${{ email: authEmail }}`
                : authLabel
                  ? gt`Authenticated · ${{ detail: authLabel }}`
                  : gt`Authenticated`
              : account.liveProvider?.setup?.canAuthenticate === false && driver !== "codex"
                ? gt`Ready`
                : gt`Sign in required`;

          return (
            <div key={account.instanceId} className="divide-y divide-border/40">
              <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-3 sm:px-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-foreground">{label}</span>
                    {account.isDefault ? (
                      <Badge size="sm" variant="outline">
                        <T>Default</T>
                      </Badge>
                    ) : null}
                    {exhausted ? (
                      <Badge size="sm" variant="warning">
                        <T>Quota reached</T>
                      </Badge>
                    ) : null}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span
                      aria-hidden
                      className={`size-1.5 shrink-0 rounded-full ${statusDotClass}`}
                    />
                    <span className="truncate">{statusText}</span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    size="xs"
                    variant={expanded ? "secondary" : authenticated ? "ghost" : "outline"}
                    onClick={() => {
                      onSelectInstance(account.instanceId);
                      setExpandedInstanceId(expanded ? null : account.instanceId);
                    }}
                  >
                    {expanded ? gt`Close` : authenticated ? gt`Manage` : gt`Sign in`}
                  </Button>
                  <Switch
                    checked={enabled}
                    disabled={readOnly || !canWriteSettings}
                    onCheckedChange={(checked) =>
                      onUpdateInstance(account.instanceId, account.instance, {
                        ...account.instance,
                        enabled: Boolean(checked),
                      })
                    }
                    aria-label={gt`Enable ${{ provider: label }}`}
                  />
                  {!account.isDefault && !readOnly ? (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-destructive"
                      onClick={() => onDeleteInstance(account.instanceId, account.instance)}
                      aria-label={gt`Remove ${{ provider: label }}`}
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              </div>

              {expanded ? (
                <div className="divide-y divide-border/40 bg-muted/15 pl-2 sm:pl-3">
                  <SettingsRow
                    title={gt`Account name`}
                    description={gt`Shown when selecting accounts in the model picker or assigning coworkers.`}
                    control={
                      <DraftInput
                        id={`provider-account-name-${account.instanceId}`}
                        size="sm"
                        className="w-full sm:w-56"
                        disabled={readOnly}
                        value={account.instance.displayName ?? ""}
                        onCommit={(value) => {
                          const trimmed = value.trim();
                          const { displayName: _omit, ...rest } = account.instance;
                          onUpdateInstance(
                            account.instanceId,
                            account.instance,
                            trimmed.length > 0
                              ? ({ ...rest, displayName: trimmed } as ProviderInstanceConfig)
                              : (rest as ProviderInstanceConfig),
                          );
                        }}
                        placeholder={providerLabel}
                        spellCheck={false}
                      />
                    }
                  />
                  {codexManaged ? (
                    <CodexSetupSection
                      environmentId={environmentId}
                      instanceId={account.instanceId}
                      provider={account.liveProvider}
                      mode="managed"
                      enabled={enabled}
                      readOnly={readOnly}
                      onModeChange={(setupMode) =>
                        onUpdateInstance(account.instanceId, account.instance, {
                          ...account.instance,
                          enabled: true,
                          config: {
                            ...(account.instance.config !== null &&
                            typeof account.instance.config === "object"
                              ? account.instance.config
                              : {}),
                            enabled: true,
                            setupMode,
                          },
                        })
                      }
                    />
                  ) : !readOnly && enabled && account.liveProvider?.setup?.canAuthenticate ? (
                    <ProviderAuthenticationSection
                      key={`${environmentId}:${account.instanceId}`}
                      environmentId={environmentId}
                      environmentLabel={environmentLabel}
                      instanceId={account.instanceId}
                      provider={account.liveProvider}
                      readOnly={false}
                    />
                  ) : driver === "codex" && !readOnly && enabled ? (
                    <SettingsRow
                      title={gt`ChatGPT login`}
                      description={gt`Using your local Codex CLI login, or switch to an isolated LDE-managed ChatGPT account for this slot.`}
                      control={
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            onUpdateInstance(account.instanceId, account.instance, {
                              ...account.instance,
                              enabled: true,
                              config: {
                                ...(account.instance.config !== null &&
                                typeof account.instance.config === "object"
                                  ? account.instance.config
                                  : {}),
                                enabled: true,
                                setupMode: "managed",
                              },
                            })
                          }
                        >
                          <T>Use separate ChatGPT login</T>
                        </Button>
                      }
                    />
                  ) : (
                    <SettingsRow
                      title={gt`Account sign-in`}
                      description={
                        readOnly
                          ? gt`Account sign-in is read-only.`
                          : !enabled
                            ? gt`Enable this account to connect.`
                            : account.liveProvider
                              ? gt`Uses the CLI or environment variables configured below.`
                              : gt`Preparing account sign-in.`
                      }
                    />
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {addAccountOpen && driver === "antigravity" ? (
        <AddAntigravityAccountDialog
          environmentId={environmentId}
          onAccountCreated={(createdId) => {
            onSelectInstance(createdId);
            setExpandedInstanceId(createdId);
          }}
          onClose={() => setAddAccountOpen(false)}
        />
      ) : null}

      {addAccountOpen && driver === "claudeAgent" ? (
        <AddClaudeAccountDialog
          environmentId={environmentId}
          onAccountCreated={(createdId) => {
            onSelectInstance(createdId);
            setExpandedInstanceId(createdId);
          }}
          onClose={() => setAddAccountOpen(false)}
        />
      ) : null}

      {addAccountOpen && driver === "codex" ? (
        <AddManagedCodexAccountDialog
          environmentId={environmentId}
          onAccountCreated={(createdId) => {
            onSelectInstance(createdId);
            setExpandedInstanceId(createdId);
          }}
          onClose={() => setAddAccountOpen(false)}
        />
      ) : null}
    </SettingsSection>
  );
}
