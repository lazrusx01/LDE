import type { ServerSettingsError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isSharedAddressSpaceHost } from "@t3tools/shared/hostClassification";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as NodeOS from "node:os";

import * as ServerConfig from "../config.ts";
import { isAdvertisableAddress, isTailscaleInterface } from "../environment/DirectEndpoints.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isLoopbackHost, isVirtualInterface, WINDOWS_HOST_ADAPTER_MAC } from "../startupAccess.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";

export type NetworkInterfacesMap = ReturnType<typeof NodeOS.networkInterfaces>;

export interface NetworkChangeRevocationResult {
  readonly changed: boolean;
  readonly revokedSessions: number;
  readonly revokedPairingLinks: number;
}

export class NetworkInterfacesReader extends Context.Service<
  NetworkInterfacesReader,
  () => NetworkInterfacesMap
>()("lde/auth/NetworkChangeRevocation/NetworkInterfacesReader") {}

export const liveNetworkInterfacesReaderLayer = Layer.succeed(NetworkInterfacesReader, () =>
  NodeOS.networkInterfaces(),
);

/**
 * Deterministic signature of the host's active non-Tailscale LAN IPv4 addresses.
 * Returns `null` when no LAN address is active so transient disconnects do not
 * count as switching to a new network.
 */
function resolveLanNetworkSignature(
  interfaces: NetworkInterfacesMap,
  platform: NodeJS.Platform,
): string | null {
  const entries = new Set<string>();
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!addresses || isVirtualInterface(name, platform) || isTailscaleInterface(name, addresses)) {
      continue;
    }
    for (const entry of addresses) {
      if (
        entry.internal ||
        entry.family !== "IPv4" ||
        !isAdvertisableAddress(entry.address) ||
        isSharedAddressSpaceHost(entry.address) ||
        (platform === "win32" && WINDOWS_HOST_ADAPTER_MAC.test(entry.mac))
      ) {
        continue;
      }
      entries.add(`${name}=${entry.address}`);
    }
  }
  if (entries.size === 0) {
    return null;
  }
  return [...entries].toSorted().join(",");
}

export class NetworkChangeRevocation extends Context.Service<
  NetworkChangeRevocation,
  {
    readonly checkOnce: () => Effect.Effect<
      NetworkChangeRevocationResult,
      EnvironmentAuth.ServerAuthInternalError | ServerSettingsError
    >;
  }
>()("lde/auth/NetworkChangeRevocation") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const platform = yield* HostProcess.Platform;
  const readInterfaces = yield* NetworkInterfacesReader;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const lastSignatureRef = yield* Ref.make<string | null>(null);

  const checkOnce = Effect.fn("NetworkChangeRevocation.checkOnce")(function* () {
    if (isLoopbackHost(config.host)) {
      return { changed: false, revokedSessions: 0, revokedPairingLinks: 0 };
    }
    const nextSignature = resolveLanNetworkSignature(readInterfaces(), platform);
    if (nextSignature === null) {
      return { changed: false, revokedSessions: 0, revokedPairingLinks: 0 };
    }
    const previousSignature = yield* Ref.getAndSet(lastSignatureRef, nextSignature);
    if (previousSignature === null || previousSignature === nextSignature) {
      return { changed: false, revokedSessions: 0, revokedPairingLinks: 0 };
    }
    const settings = yield* serverSettings.getSettings;
    if (!settings.autoRevokeRemoteClientsOnNetworkChange) {
      return { changed: true, revokedSessions: 0, revokedPairingLinks: 0 };
    }
    const revoked = yield* environmentAuth.revokeRemoteLanAccess();
    if (revoked.revokedSessions > 0 || revoked.revokedPairingLinks > 0) {
      yield* Effect.logInfo("Revoked remote LAN access after network change", {
        previousSignature,
        nextSignature,
        ...revoked,
      });
    }
    return {
      changed: true,
      revokedSessions: revoked.revokedSessions,
      revokedPairingLinks: revoked.revokedPairingLinks,
    };
  });

  return NetworkChangeRevocation.of({ checkOnce });
});

export const layer = Layer.effect(NetworkChangeRevocation, make);
