import { describe, expect, it } from "@effect/vitest";

import {
  presentConnectionDiagnosis,
  shouldSuggestTailscaleForFailure,
  shouldSuggestTailscaleForHost,
} from "./diagnosis.ts";
import { BearerConnectionProfile } from "./catalog.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  ConnectionTransientError,
  type ConnectionAttemptError,
  type SupervisorConnectionState,
} from "./model.ts";
import * as Option from "effect/Option";
import { EnvironmentId } from "@lde/contracts";

const backoff = (lastFailure: ConnectionAttemptError): SupervisorConnectionState => ({
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  network: "online",
  phase: "backoff",
  attempt: 3,
  lastFailure,
  retryAt: Date.UTC(2026, 9, 19, 12, 0, 30),
});

const diagnose = (state: SupervisorConnectionState) =>
  presentConnectionDiagnosis({ hostLabel: "Mac mini", state });

describe("presentConnectionDiagnosis", () => {
  it("names the server when it does not answer", () => {
    const failure = new ConnectionTransientError({
      reason: "network",
      hop: "server",
      detail: "Failed to fetch",
    });
    const diagnosis = diagnose(backoff(failure));
    expect(diagnosis?.headline).toBe("LDE on Mac mini did not answer");
    expect(diagnosis?.hops.map((hop) => `${hop.hop}:${hop.result}`)).toEqual([
      "device:ok",
      "server:failed",
    ]);
  });

  it("stops at this device when it is offline", () => {
    const diagnosis = diagnose({ ...AVAILABLE_CONNECTION_STATE, network: "offline" });
    expect(diagnosis?.headline).toBe("This device is offline");
  });

  it("suggests Tailscale only for non-offline LAN/Tailnet connection failures and private hosts", () => {
    const lanEntry = {
      environmentId: EnvironmentId.make("env-1"),
      enabled: true,
      target: new BearerConnectionTarget({
        connectionId: "conn-1",
        environmentId: EnvironmentId.make("env-1"),
        label: "Desktop",
      }),
      profile: Option.some(
        new BearerConnectionProfile({
          connectionId: "conn-1",
          environmentId: EnvironmentId.make("env-1"),
          label: "Desktop",
          httpBaseUrl: "http://192.168.1.20:3773",
          wsBaseUrl: "ws://192.168.1.20:3773",
        }),
      ),
    };
    const networkFailure = new ConnectionTransientError({
      reason: "network",
      detail: "Network request failed",
    });

    expect(
      shouldSuggestTailscaleForFailure({ entry: lanEntry, state: backoff(networkFailure) }),
    ).toBe(true);
    expect(
      shouldSuggestTailscaleForFailure({
        entry: lanEntry,
        state: { ...backoff(networkFailure), phase: "offline", network: "offline" },
      }),
    ).toBe(false);

    expect(shouldSuggestTailscaleForHost("192.168.1.20:3773")).toBe(true);
    expect(shouldSuggestTailscaleForHost("https://box.tail.ts.net")).toBe(true);
    expect(shouldSuggestTailscaleForHost("127.0.0.1:3773")).toBe(false);
    expect(shouldSuggestTailscaleForHost("app.example.com")).toBe(false);
  });
});
