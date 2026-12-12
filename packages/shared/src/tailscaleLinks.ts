import type { TailscaleHostPlatform } from "@lde/contracts";

const TAILSCALE_DOWNLOAD_URLS: Record<TailscaleHostPlatform, string> = {
  darwin: "https://tailscale.com/download/mac",
  win32: "https://tailscale.com/download/windows",
  linux: "https://tailscale.com/download/linux",
  other: "https://tailscale.com/download",
};

export const TAILSCALE_MOBILE_STORE_URLS = {
  ios: "https://apps.apple.com/app/tailscale/id1470499037",
  android: "https://play.google.com/store/apps/details?id=com.tailscale.ipn",
} as const;

export const TAILSCALE_ADMIN_DNS_URL = "https://login.tailscale.com/admin/dns";

export function tailscaleDownloadUrlForPlatform(platform: TailscaleHostPlatform): string {
  return TAILSCALE_DOWNLOAD_URLS[platform];
}
