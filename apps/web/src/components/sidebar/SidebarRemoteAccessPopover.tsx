import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthStandardClientScopes,
  type AuthClientSession,
  type AuthPairingCredentialResult,
  type AuthPairingLink,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useNavigate } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { CheckIcon, CopyIcon, QrCodeIcon, RefreshCwIcon, ShieldAlertIcon } from "lucide-react";
import { memo, useState } from "react";
import { T, useGT, useMessages, Var, plural, part } from "gt-react";

import { isLocalEnvironmentDisabled } from "~/localEnvironment";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { m as resolveMessage } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { authEnvironment } from "~/state/auth";
import {
  desktopNetworkAccessStateAtom,
  refreshDesktopNetworkAccessState,
  refreshDesktopTailscaleSetupState,
} from "~/state/desktopNetworkAccess";
import { usePrimaryEnvironment } from "~/state/environments";
import { usePrimaryManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentQuery } from "~/state/query";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentSessionState,
} from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useUiStateStore } from "~/uiStateStore";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { TailscaleSetupCard } from "../settings/TailscaleSetupCard";
import {
  buildPairingEndpointOptions,
  canRevokeOtherClients,
  clientSessionDisplayIp,
  clientSessionDisplayLabel,
  isServerNetworkAccessible,
  resolveCurrentOriginPairingUrl,
  resolveVisibleRemoteAccessEndpoints,
  selectQrEndpointOption,
  sortDesktopClientSessions,
  sortDesktopPairingLinks,
  toDesktopClientSessionRecord,
  toDesktopPairingLinkRecord,
} from "../settings/ConnectionsSettings.logic";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { QRCodeSvg } from "../ui/qr-code";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";

export const SidebarRemoteAccessPopover = memo(function SidebarRemoteAccessPopover({
  onBackdrop = false,
}: {
  readonly onBackdrop?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const desktopBridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const primaryEnvironment = usePrimaryEnvironment();
  const primaryEnvironmentId = primaryEnvironment?.environmentId ?? null;
  const primaryServerConfig = primaryEnvironment?.serverConfig ?? null;
  const remoteDenial = managedCapabilityDenial(usePrimaryManagedPolicy(), "remoteClients", m);

  const canReadAccess = useEnvironmentScope(primaryEnvironmentId, AuthAccessReadScope);
  const canWriteAccess = useEnvironmentScope(primaryEnvironmentId, AuthAccessWriteScope);
  const canMaintain = useEnvironmentScope(primaryEnvironmentId, AuthEnvironmentMaintainScope);
  const canManageLocalBackend =
    primaryEnvironmentId !== null && !isLocalEnvironmentDisabled() && canMaintain;

  const sessionState = useEnvironmentSessionState(primaryEnvironmentId);
  const currentSessionScopes = sessionState.data?.authenticated
    ? (sessionState.data.permissions ?? sessionState.data.scopes ?? [])
    : [];
  const currentAuthPolicy = desktopBridge ? null : (sessionState.data?.auth.policy ?? null);

  const [open, setOpen] = useState(false);
  const [createdCredential, setCreatedCredential] = useState<AuthPairingCredentialResult | null>(
    null,
  );
  const [qrEndpointId, setQrEndpointId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);
  const [revokingLinkId, setRevokingLinkId] = useState<string | null>(null);
  const [isRevokingOthers, setIsRevokingOthers] = useState(false);
  const [enableNetworkDialogOpen, setEnableNetworkDialogOpen] = useState(false);
  const [isEnablingNetwork, setIsEnablingNetwork] = useState(false);
  const [isCheckingTailscale, setIsCheckingTailscale] = useState(false);
  const [isEnablingTailscaleServe, setIsEnablingTailscaleServe] = useState(false);
  const [lastCopiedKind, setLastCopiedKind] = useState<"link" | "code" | null>(null);

  const defaultAdvertisedEndpointKey = useUiStateStore(
    (state) => state.defaultAdvertisedEndpointKey,
  );

  const authAccessChanges = useEnvironmentQuery(
    primaryEnvironmentId !== null && canReadAccess
      ? authEnvironment.accessChanges({
          environmentId: primaryEnvironmentId,
          input: null,
        })
      : null,
    m,
  );

  const desktopNetworkAccess = useEnvironmentQuery(
    open && canManageLocalBackend && desktopBridge ? desktopNetworkAccessStateAtom : null,
    m,
  );

  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const revokePairingLink = useAtomCommand(authEnvironment.revokePairingLink, {
    reportFailure: false,
  });
  const revokeClient = useAtomCommand(authEnvironment.revokeClient, { reportFailure: false });
  const revokeOtherClients = useAtomCommand(authEnvironment.revokeOtherClients, {
    reportFailure: false,
  });
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(primaryEnvironmentId);

  const { copyToClipboard, isCopied } = useCopyToClipboard<"link" | "code">({
    onCopy: (kind) => {
      setLastCopiedKind(kind);
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Clipboard copy unavailable`,
          description: error.message,
        }),
      );
    },
  });

  if (primaryEnvironmentId === null || (!canReadAccess && !canWriteAccess)) {
    return null;
  }
  if (remoteDenial !== undefined && !canReadAccess) {
    return null;
  }

  const snapshot =
    authAccessChanges.data?.type === "snapshot" ? authAccessChanges.data.payload : null;
  const clientSessions = snapshot
    ? sortDesktopClientSessions(
        snapshot.clientSessions.map((session: AuthClientSession) =>
          toDesktopClientSessionRecord(session),
        ),
      )
    : [];
  const pairingLinks = snapshot
    ? sortDesktopPairingLinks(
        snapshot.pairingLinks
          .map((link: AuthPairingLink) => toDesktopPairingLinkRecord(link))
          .filter((link) => link.connectDeviceRequest === undefined),
      )
    : [];

  const remoteConnectedCount = clientSessions.filter(
    (session) => !session.current && session.connected,
  ).length;
  const otherClientCount = clientSessions.filter((session) => !session.current).length;

  const desktopServerExposureState = desktopNetworkAccess.data?.serverExposureState ?? null;
  const tailscaleSetupState = desktopNetworkAccess.data?.tailscaleSetupState ?? null;
  const isNetworkAccessible = desktopBridge
    ? desktopServerExposureState?.mode === "network-accessible"
    : isServerNetworkAccessible({
        authPolicy: currentAuthPolicy,
        directEndpoints: primaryServerConfig?.directEndpoints,
      });

  const { tailscaleHttpsEndpoint, visibleEndpoints } = resolveVisibleRemoteAccessEndpoints({
    isDesktop: Boolean(desktopBridge),
    isNetworkAccessible,
    desktopAdvertisedEndpoints: desktopNetworkAccess.data?.advertisedEndpoints ?? [],
    directEndpoints: primaryServerConfig?.directEndpoints,
    resolve: m,
  });

  // Hide a created credential once it is consumed, expired, or revoked in the live snapshot.
  const activeCreatedCredential =
    createdCredential !== null &&
    (snapshot === null || pairingLinks.some((link) => link.id === createdCredential.id))
      ? createdCredential
      : null;

  const endpointOptions = buildPairingEndpointOptions(
    visibleEndpoints,
    activeCreatedCredential?.credential,
    m,
  );
  const selectedQrOption = selectQrEndpointOption(
    endpointOptions,
    qrEndpointId,
    defaultAdvertisedEndpointKey,
  );
  const fallbackOriginUrl = activeCreatedCredential
    ? resolveCurrentOriginPairingUrl(activeCreatedCredential.credential)
    : null;
  const qrPairingUrl = selectedQrOption?.url ?? fallbackOriginUrl;
  const canRenderQr = selectedQrOption?.qrShareable ?? qrPairingUrl !== null;

  const standardScopes = AuthStandardClientScopes.filter((scope) =>
    currentSessionScopes.includes(scope),
  );
  const canCreateLink = canWriteAccess && remoteDenial === undefined && standardScopes.length > 0;

  const canCopyToClipboard =
    typeof window !== "undefined" &&
    window.isSecureContext &&
    navigator.clipboard?.writeText != null;

  const needsNetworkEnable =
    Boolean(desktopBridge) &&
    canManageLocalBackend &&
    desktopServerExposureState !== null &&
    !isNetworkAccessible &&
    tailscaleHttpsEndpoint === null;

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen && desktopBridge) {
      refreshDesktopNetworkAccessState();
    }
  };

  const handleGenerateQr = async () => {
    if (
      !canCreateLink ||
      !readEnvironmentScope(primaryEnvironmentId, AuthAccessWriteScope) ||
      !standardScopes.every((scope) => readEnvironmentScope(primaryEnvironmentId, scope))
    ) {
      return;
    }
    setIsCreating(true);
    const result = await createPairingCredential({
      environmentId: primaryEnvironmentId,
      input: { scopes: standardScopes },
    });
    if (result._tag === "Success") {
      setCreatedCredential(result.value);
      setQrEndpointId(null);
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not create pairing link`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt`Failed to create pairing link.`,
        }),
      );
    }
    setIsCreating(false);
  };

  const handleRevokeSession = async (sessionId: AuthClientSession["sessionId"]) => {
    if (!readEnvironmentScope(primaryEnvironmentId, AuthAccessWriteScope)) return;
    setRevokingSessionId(sessionId);
    const result = await revokeClient({
      environmentId: primaryEnvironmentId,
      input: { sessionId },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not revoke client`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt`Failed to revoke client access.`,
        }),
      );
    }
    setRevokingSessionId(null);
  };

  const handleRevokeLink = async (id: string) => {
    if (!readEnvironmentScope(primaryEnvironmentId, AuthAccessWriteScope)) return;
    setRevokingLinkId(id);
    const result = await revokePairingLink({ environmentId: primaryEnvironmentId, input: { id } });
    if (result._tag === "Success" && createdCredential?.id === id) {
      setCreatedCredential(null);
    } else if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not revoke pairing link`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt`Failed to revoke pairing link.`,
        }),
      );
    }
    setRevokingLinkId(null);
  };

  const handleRevokeOtherClients = async () => {
    if (!readEnvironmentScope(primaryEnvironmentId, AuthAccessWriteScope)) return;
    setIsRevokingOthers(true);
    const result = await revokeOtherClients({ environmentId: primaryEnvironmentId, input: null });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title:
          result.value === 1
            ? gt`Revoked 1 other client`
            : gt`${plural(
                { count: result.value },
                { other: part`Revoked ${{ count: result.value }} clients` },
              )}`,
      });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not revoke other clients`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt`Failed to revoke other clients.`,
        }),
      );
    }
    setIsRevokingOthers(false);
  };

  const handleCheckTailscaleSetup = async () => {
    setIsCheckingTailscale(true);
    const settled = await settlePromise(() => refreshDesktopTailscaleSetupState());
    if (settled._tag === "Failure") {
      const error = Cause.squash(settled.cause);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not check Tailscale`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt`Failed to check Tailscale status.`,
        }),
      );
    }
    setIsCheckingTailscale(false);
  };

  const handleEnableTailscaleServe = async () => {
    if (!desktopBridge || !canManageLocalBackend) return;
    setIsEnablingTailscaleServe(true);
    const settled = await settlePromise(async () => {
      await desktopBridge.setTailscaleServeEnabled({
        enabled: true,
        port: desktopServerExposureState?.tailscaleServePort ?? 443,
      });
      refreshDesktopNetworkAccessState();
    });
    if (settled._tag === "Failure") {
      const error = Cause.squash(settled.cause);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not set up Tailscale HTTPS`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt`Failed to configure Tailscale HTTPS.`,
        }),
      );
    }
    setIsEnablingTailscaleServe(false);
  };

  const handleEnableNetworkAccess = async () => {
    if (!desktopBridge || !canManageLocalBackend) return;
    setIsEnablingNetwork(true);
    const settled = await settlePromise(async () => {
      await desktopBridge.setServerExposureMode("network-accessible");
      refreshDesktopNetworkAccessState();
      setEnableNetworkDialogOpen(false);
    });
    if (settled._tag === "Failure") {
      const error = Cause.squash(settled.cause);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not enable network access`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt`Failed to enable network access.`,
        }),
      );
    }
    setIsEnablingNetwork(false);
  };

  const triggerLabel =
    remoteConnectedCount > 0
      ? gt`Pair device · ${remoteConnectedCount} connected`
      : gt`Pair device & active clients`;

  const unshownPairingLinks = pairingLinks.filter(
    (link) => link.id !== activeCreatedCredential?.id,
  );

  return (
    <>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <SharedTooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  aria-label={triggerLabel}
                  size="icon-sm"
                  variant={onBackdrop ? "media-navigation" : "ghost"}
                  className={cn(
                    "relative shrink-0 [-webkit-app-region:no-drag]",
                    onBackdrop && "relative top-auto translate-y-0",
                  )}
                />
              }
            >
              <QrCodeIcon className="size-3.5" />
              {remoteConnectedCount > 0 ? (
                <span
                  aria-hidden="true"
                  className="bg-success ring-background absolute right-1 top-1 size-1.5 rounded-full ring-2"
                />
              ) : null}
            </PopoverTrigger>
          }
          label={triggerLabel}
          side="bottom"
        />
        <PopoverPopup
          align="start"
          side="bottom"
          width="lg"
          padding="none"
          className="overflow-hidden"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">
                <T>Remote device pairing</T>
              </p>
              <p className="truncate text-2xs text-muted-foreground">
                {tailscaleHttpsEndpoint ? (
                  <T>Tailscale HTTPS &amp; LAN</T>
                ) : isNetworkAccessible ? (
                  <T>Local network (LAN)</T>
                ) : (
                  <T>Local only</T>
                )}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {desktopBridge ? (
                <SharedTooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Refresh network endpoints`}
                      onClick={() => refreshDesktopNetworkAccessState()}
                    />
                  }
                  label={gt`Refresh network endpoints`}
                  side="bottom"
                >
                  <RefreshCwIcon className="size-3" />
                </SharedTooltipTrigger>
              ) : null}
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setOpen(false);
                  void navigate({ to: "/settings/access" });
                }}
              >
                <T>Sharing &amp; access</T>
              </Button>
            </div>
          </div>

          <ScrollArea className="max-h-[28rem]">
            <div className="space-y-3 p-3.5">
              {needsNetworkEnable ? (
                <div className="rounded-lg border border-border/60 bg-muted/25 p-3">
                  <p className="text-xs font-medium text-foreground">
                    <T>Network access is off</T>
                  </p>
                  <p className="mt-0.5 text-2xs text-muted-foreground">
                    <T>Enable network access to pair a phone or browser over Wi-Fi or Tailscale.</T>
                  </p>
                  <Button
                    size="xs"
                    className="mt-2.5"
                    onClick={() => setEnableNetworkDialogOpen(true)}
                  >
                    <T>Turn on network access</T>
                  </Button>
                </div>
              ) : activeCreatedCredential ? (
                <div className="space-y-2.5 rounded-lg border border-border/60 bg-muted/20 p-3">
                  {endpointOptions.length > 1 ? (
                    <div
                      className="flex flex-wrap gap-1"
                      role="radiogroup"
                      aria-label={gt`Endpoint`}
                    >
                      {endpointOptions.map((option) => {
                        const selected = option.id === selectedQrOption?.id;
                        return (
                          <Button
                            key={option.id}
                            type="button"
                            size="xs"
                            variant={selected ? "secondary" : "ghost"}
                            role="radio"
                            aria-checked={selected}
                            onClick={() => setQrEndpointId(option.id)}
                          >
                            {option.label}
                          </Button>
                        );
                      })}
                    </div>
                  ) : selectedQrOption ? (
                    <p className="text-2xs text-muted-foreground">
                      {selectedQrOption.label} · {selectedQrOption.detail}
                    </p>
                  ) : null}

                  {qrPairingUrl && canRenderQr ? (
                    <div className="flex justify-center">
                      <div className="w-fit rounded-xl bg-white p-2.5">
                        <QRCodeSvg
                          value={qrPairingUrl}
                          size={148}
                          level="M"
                          marginSize={1}
                          title={gt`Pairing link. Scan to open on another device`}
                        />
                      </div>
                    </div>
                  ) : (
                    <p className="text-2xs text-muted-foreground">
                      <T>Copy the one-time token below and paste it on your other device.</T>
                    </p>
                  )}

                  {!canCopyToClipboard ? (
                    <code className="block break-all rounded-md border border-border/60 bg-background px-2 py-1.5 font-mono text-2xs text-foreground">
                      {qrPairingUrl ?? activeCreatedCredential.credential}
                    </code>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-1.5">
                    {qrPairingUrl && canCopyToClipboard ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => copyToClipboard(qrPairingUrl, "link")}
                      >
                        {isCopied && lastCopiedKind === "link" ? (
                          <CheckIcon className="size-3" />
                        ) : (
                          <CopyIcon className="size-3" />
                        )}
                        <T>Copy link</T>
                      </Button>
                    ) : null}
                    {canCopyToClipboard ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => copyToClipboard(activeCreatedCredential.credential, "code")}
                      >
                        {isCopied && lastCopiedKind === "code" ? (
                          <CheckIcon className="size-3" />
                        ) : (
                          <CopyIcon className="size-3" />
                        )}
                        <T>Copy code</T>
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      className="ml-auto"
                      disabled={revokingLinkId === activeCreatedCredential.id}
                      onClick={() => void handleRevokeLink(activeCreatedCredential.id)}
                    >
                      {revokingLinkId === activeCreatedCredential.id ? gt`Revoking…` : gt`Discard`}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground">
                      <T>Pair a phone or browser</T>
                    </p>
                    <p className="mt-0.5 text-2xs text-muted-foreground">
                      <T>One-click QR code with standard access.</T>
                    </p>
                  </div>
                  <Button
                    size="xs"
                    disabled={!canCreateLink || isCreating}
                    onClick={() => void handleGenerateQr()}
                  >
                    {isCreating ? (
                      <>
                        <Spinner size="sm" />
                        <T>Creating…</T>
                      </>
                    ) : (
                      <>
                        <QrCodeIcon className="size-3" />
                        <T>Show QR</T>
                      </>
                    )}
                  </Button>
                </div>
              )}

              {(canManageLocalBackend || tailscaleHttpsEndpoint !== null) &&
              remoteDenial === undefined ? (
                <TailscaleSetupCard
                  compact
                  isDesktop={Boolean(desktopBridge)}
                  canManage={canManageLocalBackend && remoteDenial === undefined}
                  tailscaleSetupState={tailscaleSetupState}
                  tailscaleHttpsEndpoint={tailscaleHttpsEndpoint}
                  isChecking={isCheckingTailscale}
                  isEnablingServe={isEnablingTailscaleServe}
                  onCheckAgain={() => void handleCheckTailscaleSetup()}
                  onEnableTailscaleServe={() => void handleEnableTailscaleServe()}
                />
              ) : null}

              {canReadAccess ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-2xs font-medium text-muted-foreground">
                      <T>
                        Connected &amp; paired devices (<Var>{otherClientCount}</Var>)
                      </T>
                    </p>
                    {canWriteAccess && canRevokeOtherClients(clientSessions) ? (
                      <Button
                        size="xs"
                        variant="destructive-outline"
                        disabled={isRevokingOthers}
                        onClick={() => void handleRevokeOtherClients()}
                      >
                        {isRevokingOthers ? gt`Revoking…` : gt`Revoke others`}
                      </Button>
                    ) : null}
                  </div>

                  {clientSessions.length === 0 ? (
                    <p className="py-1 text-2xs text-muted-foreground">
                      {authAccessChanges.isPending ? (
                        <T>Loading devices…</T>
                      ) : (
                        <T>No active device sessions.</T>
                      )}
                    </p>
                  ) : (
                    <div className="divide-y divide-border/50 rounded-lg border border-border/60">
                      {clientSessions.map((session) => {
                        const isLive = session.current || session.connected;
                        const label = clientSessionDisplayLabel(session);
                        const meta = clientSessionDisplayIp(session) ?? "";
                        return (
                          <div
                            key={session.sessionId}
                            className="flex items-center justify-between gap-2 px-2.5 py-2"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <ConnectionStatusDot
                                  tooltipText={isLive ? gt`Connected` : gt`Offline`}
                                  dotClassName={isLive ? "bg-success" : "bg-muted-foreground/30"}
                                  pingClassName={isLive ? "bg-success/60 duration-2000" : null}
                                />
                                <span className="truncate text-xs font-medium text-foreground">
                                  {label}
                                </span>
                                {session.current ? (
                                  <span className="shrink-0 rounded border border-border/60 bg-muted/50 px-1 py-0.5 text-3xs text-muted-foreground">
                                    <T>This device</T>
                                  </span>
                                ) : null}
                              </div>
                              {meta ? (
                                <p className="mt-0.5 truncate pl-3.5 text-2xs text-muted-foreground">
                                  {meta}
                                </p>
                              ) : null}
                            </div>
                            {!session.current && canWriteAccess ? (
                              <Button
                                size="xs"
                                variant="destructive-outline"
                                disabled={revokingSessionId === session.sessionId}
                                onClick={() => void handleRevokeSession(session.sessionId)}
                              >
                                {revokingSessionId === session.sessionId ? gt`…` : gt`Revoke`}
                              </Button>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {unshownPairingLinks.length > 0 ? (
                    <div className="pt-1">
                      <p className="mb-1 text-2xs font-medium text-muted-foreground">
                        <T>
                          Unused pairing links (<Var>{unshownPairingLinks.length}</Var>)
                        </T>
                      </p>
                      <div className="divide-y divide-border/50 rounded-lg border border-border/60">
                        {unshownPairingLinks.map((link) => (
                          <div
                            key={link.id}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5"
                          >
                            <span className="truncate text-2xs text-foreground">
                              {link.label ?? gt`Pairing link`}
                            </span>
                            {canWriteAccess ? (
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={revokingLinkId === link.id}
                                onClick={() => void handleRevokeLink(link.id)}
                              >
                                {revokingLinkId === link.id ? gt`Revoking…` : gt`Revoke`}
                              </Button>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </ScrollArea>

          {primaryServerConfig ? (
            <div className="flex items-center justify-between gap-3 border-t border-border/60 bg-muted/20 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <ShieldAlertIcon className="size-3 shrink-0 text-muted-foreground" />
                  <span className="truncate">
                    <T>Auto-revoke on network change</T>
                  </span>
                </p>
                <p className="mt-0.5 text-2xs text-muted-foreground">
                  <T>Drops LAN clients on Wi-Fi switch (keeps Tailscale).</T>
                </p>
              </div>
              <Switch
                checked={primaryServerConfig.settings.autoRevokeRemoteClientsOnNetworkChange}
                disabled={!canWriteAccess}
                aria-label={gt`Auto-revoke LAN clients on network change`}
                onCheckedChange={(enabled) =>
                  void updateEnvironmentSettings({
                    autoRevokeRemoteClientsOnNetworkChange: enabled,
                  })
                }
              />
            </div>
          ) : null}
        </PopoverPopup>
      </Popover>

      <AlertDialog
        open={enableNetworkDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isEnablingNetwork) setEnableNetworkDialogOpen(false);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Enable network access?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Let your other devices connect to LDE over the network. Pair devices to give them
                access. LDE will restart.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={isEnablingNetwork}
              render={<Button variant="outline" disabled={isEnablingNetwork} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button disabled={isEnablingNetwork} onClick={() => void handleEnableNetworkAccess()}>
              {isEnablingNetwork ? <Spinner size="sm" /> : null}
              <T>Restart and enable</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
});
