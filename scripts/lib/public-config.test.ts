// @effect-diagnostics nodeBuiltinImport:off - Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(NodePath.join(repoRoot, ".env"), "LDE_EXAMPLE=root\nLDE_ROOT_ONLY=root\n");
    NodeFS.writeFileSync(NodePath.join(repoRoot, ".env.local"), "LDE_EXAMPLE=local\n");

    expect(loadRepoEnv({ baseEnv: {}, repoRoot })).toMatchObject({
      LDE_EXAMPLE: "local",
      LDE_ROOT_ONLY: "root",
    });
    expect(loadRepoEnv({ baseEnv: { LDE_EXAMPLE: "ci" }, repoRoot })).toMatchObject({
      LDE_EXAMPLE: "ci",
      LDE_ROOT_ONLY: "root",
    });
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lde-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
