import { useState } from "react";
import { T, useGT } from "gt-react";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  SmartphoneIcon,
} from "lucide-react";
import type { AdvertisedEndpoint, TailscaleSetupState } from "@t3tools/contracts";
import {
  TAILSCALE_ADMIN_DNS_URL,
  TAILSCALE_MOBILE_STORE_URLS,
  tailscaleDownloadUrlForPlatform,
} from "@t3tools/shared/tailscaleLinks";

import { ensureLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { CommandBlock } from "../CommandBlock";
import { QRCodeSvg } from "../ui/qr-code";
import { Spinner } from "../ui/spinner";

const TAILSCALE_OPERATOR_COMMAND = "sudo tailscale set --operator=$USER";

export interface TailscaleSetupCardProps {
  readonly compact?: boolean;
  readonly isDesktop: boolean;
  readonly canManage: boolean;
  readonly tailscaleSetupState: TailscaleSetupState | null;
  readonly tailscaleHttpsEndpoint: AdvertisedEndpoint | null;
  readonly isChecking?: boolean;
  readonly isEnablingServe?: boolean;
  readonly onCheckAgain: () => void;
  readonly onEnableTailscaleServe?: () => void;
}

export function TailscaleSetupCard({
  compact = false,
  isDesktop,
  canManage,
  tailscaleSetupState,
  tailscaleHttpsEndpoint,
  isChecking = false,
  isEnablingServe = false,
  onCheckAgain,
  onEnableTailscaleServe,
}: TailscaleSetupCardProps) {
  const gt = useGT();
  const [mobilePlatform, setMobilePlatform] = useState<"ios" | "android">("ios");
  const isHttpsActive = tailscaleHttpsEndpoint?.status === "available";
  const [showPhoneQrWhenReady, setShowPhoneQrWhenReady] = useState(false);

  const openExternal = (url: string) => {
    void ensureLocalApi()
      .shell.openExternal(url)
      .catch(() => undefined);
  };

  const status = tailscaleSetupState?.status ?? (isDesktop ? "unchecked" : null);
  const platform = tailscaleSetupState?.platform ?? "other";
  const hostDownloadUrl = tailscaleDownloadUrlForPlatform(platform);
  const showPhoneQr = !isHttpsActive || showPhoneQrWhenReady;
  const paddingClass = compact ? "p-3" : "p-3.5";

  if (isHttpsActive) {
    const activeUrl = tailscaleHttpsEndpoint?.httpBaseUrl ?? tailscaleSetupState?.httpsUrl ?? null;
    return (
      <div className={cn("rounded-lg border border-border/60 bg-muted/20", paddingClass)}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <CheckCircle2Icon className="size-3.5 shrink-0 text-success" />
              <span>
                <T>Tailscale HTTPS ready</T>
              </span>
            </p>
            {activeUrl ? (
              <p className="mt-0.5 truncate pl-5 text-2xs text-muted-foreground">{activeUrl}</p>
            ) : null}
          </div>
          <Button
            size="xs"
            variant="outline"
            onClick={() => setShowPhoneQrWhenReady((current) => !current)}
          >
            <SmartphoneIcon className="size-3" />
            <T>Phone app QR</T>
            <ChevronDownIcon
              className={cn(
                "size-3 transition-transform duration-150",
                showPhoneQrWhenReady && "rotate-180",
              )}
            />
          </Button>
        </div>

        {showPhoneQr ? (
          <PhoneInstallQrBlock
            compact={compact}
            mobilePlatform={mobilePlatform}
            onSelectPlatform={setMobilePlatform}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className={cn("space-y-3 rounded-lg border border-border/60 bg-muted/20", paddingClass)}>
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-foreground">
          <T>Reach LDE on any Wi-Fi with Tailscale</T>
        </p>

        {!isDesktop ? (
          <>
            <p className="text-2xs text-muted-foreground">
              <T>
                Install Tailscale on this host computer, enable HTTPS certificates in Tailscale DNS
                settings, then start LDE with Tailscale Serve enabled.
              </T>
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Button size="xs" variant="outline" onClick={() => openExternal(hostDownloadUrl)}>
                <ExternalLinkIcon className="size-3" />
                <T>Open download page</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => openExternal(TAILSCALE_ADMIN_DNS_URL)}
              >
                <ExternalLinkIcon className="size-3" />
                <T>Tailscale DNS settings</T>
              </Button>
            </div>
          </>
        ) : status === "unchecked" ? (
          <>
            <p className="text-2xs text-muted-foreground">
              <T>
                Check whether Tailscale is installed and signed in on this computer so you can
                connect from different Wi-Fi or cellular networks.
              </T>
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Button size="xs" disabled={isChecking} onClick={onCheckAgain}>
                {isChecking ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3" />}
                {isChecking ? gt`Checking…` : gt`Check Tailscale`}
              </Button>
              <Button size="xs" variant="outline" onClick={() => openExternal(hostDownloadUrl)}>
                <ExternalLinkIcon className="size-3" />
                <T>Install Tailscale</T>
              </Button>
            </div>
          </>
        ) : status === "not-installed" ? (
          <>
            <p className="text-2xs text-muted-foreground">
              <T>
                Step 1: Tailscale was not found on this computer. Install Tailscale, open it, and
                sign in, then check again.
              </T>
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Button size="xs" onClick={() => openExternal(hostDownloadUrl)}>
                <ExternalLinkIcon className="size-3" />
                <T>Open download page</T>
              </Button>
              <Button size="xs" variant="outline" disabled={isChecking} onClick={onCheckAgain}>
                {isChecking ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3" />}
                {isChecking ? gt`Checking…` : gt`Check again`}
              </Button>
            </div>
          </>
        ) : status === "installed-stopped" ? (
          <>
            <p className="text-2xs text-muted-foreground">
              <T>
                Step 2: Tailscale is installed, but it is not running yet. Start Tailscale on this
                computer, then check again.
              </T>
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Button size="xs" disabled={isChecking} onClick={onCheckAgain}>
                {isChecking ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3" />}
                {isChecking ? gt`Checking…` : gt`Check again`}
              </Button>
            </div>
          </>
        ) : status === "needs-login" ? (
          <>
            <p className="text-2xs text-muted-foreground">
              <T>
                Step 2: Tailscale is running, but this computer is not signed in. Sign in inside the
                Tailscale app, then check again.
              </T>
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Button size="xs" disabled={isChecking} onClick={onCheckAgain}>
                {isChecking ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3" />}
                {isChecking ? gt`Checking…` : gt`Check again`}
              </Button>
            </div>
          </>
        ) : status === "running-https-off" ? (
          <>
            <p className="text-2xs text-muted-foreground">
              <T>
                Step 3: Tailscale HTTPS certificates are off for this tailnet. Enable HTTPS in your
                Tailscale DNS settings so your phone can pair securely over Tailscale.
              </T>
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Button size="xs" onClick={() => openExternal(TAILSCALE_ADMIN_DNS_URL)}>
                <ExternalLinkIcon className="size-3" />
                <T>Open Tailscale DNS settings</T>
              </Button>
              <Button size="xs" variant="outline" disabled={isChecking} onClick={onCheckAgain}>
                {isChecking ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3" />}
                {isChecking ? gt`Checking…` : gt`Check again`}
              </Button>
            </div>
          </>
        ) : tailscaleSetupState?.serveNeedsOperator ? (
          <>
            <p className="text-2xs text-muted-foreground">
              <T>
                Step 4: Tailscale only lets an administrator change its HTTPS settings until you
                allow your user once. Run this in a terminal, then check again.
              </T>
            </p>
            <CommandBlock command={TAILSCALE_OPERATOR_COMMAND} className="mt-1.5" />
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Button size="xs" disabled={isChecking} onClick={onCheckAgain}>
                {isChecking ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3" />}
                {isChecking ? gt`Checking…` : gt`Check again`}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-2xs text-muted-foreground">
              <T>
                Step 4: Tailscale is signed in on this computer. Turn on Tailscale HTTPS so LDE runs
                tailscale serve automatically.
              </T>
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {onEnableTailscaleServe ? (
                <Button
                  size="xs"
                  disabled={!canManage || isEnablingServe}
                  onClick={onEnableTailscaleServe}
                >
                  {isEnablingServe ? (
                    <>
                      <Spinner size="sm" />
                      <T>Restarting…</T>
                    </>
                  ) : (
                    <T>Enable Tailscale HTTPS</T>
                  )}
                </Button>
              ) : null}
              <Button size="xs" variant="outline" disabled={isChecking} onClick={onCheckAgain}>
                {isChecking ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3" />}
                {isChecking ? gt`Checking…` : gt`Check again`}
              </Button>
            </div>
          </>
        )}
      </div>

      <PhoneInstallQrBlock
        compact={compact}
        mobilePlatform={mobilePlatform}
        onSelectPlatform={setMobilePlatform}
      />
    </div>
  );
}

function PhoneInstallQrBlock({
  compact,
  mobilePlatform,
  onSelectPlatform,
}: {
  readonly compact: boolean;
  readonly mobilePlatform: "ios" | "android";
  readonly onSelectPlatform: (platform: "ios" | "android") => void;
}) {
  const gt = useGT();
  const qrUrl = TAILSCALE_MOBILE_STORE_URLS[mobilePlatform];
  const qrSize = compact ? 104 : 116;

  return (
    <div className="border-t border-border/50 pt-2.5">
      <div className="flex items-start gap-3">
        <div className="w-fit shrink-0 rounded-lg bg-white p-1.5">
          <QRCodeSvg
            value={qrUrl}
            size={qrSize}
            level="M"
            marginSize={1}
            title={
              mobilePlatform === "ios"
                ? gt`Scan to install Tailscale on iPhone or iPad`
                : gt`Scan to install Tailscale on Android`
            }
          />
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-foreground">
              <T>Install Tailscale on your phone</T>
            </p>
          </div>
          <div className="flex gap-1" role="radiogroup" aria-label={gt`Phone operating system`}>
            <Button
              type="button"
              size="xs"
              variant={mobilePlatform === "ios" ? "secondary" : "ghost"}
              role="radio"
              aria-checked={mobilePlatform === "ios"}
              onClick={() => onSelectPlatform("ios")}
            >
              <T>iPhone</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant={mobilePlatform === "android" ? "secondary" : "ghost"}
              role="radio"
              aria-checked={mobilePlatform === "android"}
              onClick={() => onSelectPlatform("android")}
            >
              <T>Android</T>
            </Button>
          </div>
          <p className="text-2xs text-foreground">
            <T>Sign in with the same account as your computer.</T>
          </p>
          <p className="text-2xs text-muted-foreground">
            <T>Then scan your LDE pairing QR to connect from any network.</T>
          </p>
        </div>
      </div>
    </div>
  );
}
