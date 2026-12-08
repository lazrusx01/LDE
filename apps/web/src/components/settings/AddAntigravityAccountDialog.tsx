import { AuthProvidersManageScope } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { ProviderDriverKind, ProviderInstanceId, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { randomUUID } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../ui/wizard";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { SettingsRow } from "./settingsLayout";

const ANTIGRAVITY_DRIVER_KIND = ProviderDriverKind.make("antigravity");

export function AddAntigravityAccountDialog({
  environmentId,
  onClose,
  onAccountCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  readonly onAccountCreated?:
    | ((instanceId: ProviderInstanceId, displayName: string) => void)
    | undefined;
}) {
  const gt = useGT();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings, "Add Antigravity account");
  const [name, setName] = useState(
    () => gt({ context: "default name for an Antigravity Google account" })`Work`,
  );
  const displayName = `Antigravity - ${name.trim()}`;
  const [instanceId, setInstanceId] = useState<ProviderInstanceId | null>(null);
  const [pending, setPending] = useState(false);
  const provider = providers?.find((candidate) => candidate.instanceId === instanceId);
  const connected = provider?.auth.status === "authenticated";

  const createAccount = async () => {
    if (pending || !name.trim() || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) {
      return;
    }
    setPending(true);
    const id = ProviderInstanceId.make(`antigravity_${randomUUID()}`);
    const result = await update({
      environmentId,
      input: {
        patch: {
          providerInstances: {
            ...settings.providerInstances,
            [id]: {
              driver: ANTIGRAVITY_DRIVER_KIND,
              displayName,
              enabled: true,
              config: { enabled: true, authMethod: "oauth-personal" },
            },
          },
        },
      },
    });
    if (result._tag === "Success") {
      onAccountCreated?.(id, displayName);
      setInstanceId(id);
    }
    setPending(false);
  };

  return (
    <Dialog
      open={!connected}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onOpenChangeComplete={(open) => {
        if (!open && connected) onClose();
      }}
    >
      <WizardPopup size="wide">
        <WizardHeader
          title={instanceId ? displayName : gt`Add Antigravity Google account`}
          description={gt`Each account keeps its own Google profile (for example Personal and Work) so you can sign in separately or assign separate accounts to coworkers.`}
        />
        <WizardPanel>
          {instanceId ? (
            provider?.setup ? (
              <ProviderAuthenticationSection
                key={instanceId}
                environmentId={environmentId}
                environmentLabel={displayName}
                instanceId={instanceId}
                provider={provider}
                readOnly={!canManageProviders}
              />
            ) : (
              <SettingsRow
                title={gt`Antigravity account`}
                description={gt`Preparing sign-in for the new Google profile.`}
              />
            )
          ) : (
            <form
              id="add-antigravity-account"
              className="grid gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void createAccount();
              }}
            >
              <SettingsRow
                title={gt`Account name`}
                description={gt`Shown in provider lists, the model picker, and coworker setup.`}
                control={
                  <Input
                    aria-label={gt`Account name`}
                    value={name}
                    disabled={pending}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={gt`e.g. Work or Personal 2`}
                  />
                }
              />
            </form>
          )}
        </WizardPanel>
        <WizardFooter>
          {instanceId ? (
            <Button variant="outline" onClick={onClose}>
              <T>Finish later</T>
            </Button>
          ) : (
            <>
              <Button variant="outline" disabled={pending} onClick={onClose}>
                <T>Cancel</T>
              </Button>
              <Button
                type="submit"
                form="add-antigravity-account"
                disabled={pending || !name.trim() || !canManageProviders}
              >
                {pending ? gt`Adding account…` : gt`Continue`}
              </Button>
            </>
          )}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
