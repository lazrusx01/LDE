import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  compareSemverTags,
  formatReleaseNotes,
  resolvePreviousVersionTag,
} from "./release-notes.mjs";

NodeTest.test("compareSemverTags orders stable and prerelease tags cleanly", () => {
  NodeAssert.equal(compareSemverTags("v0.1.17", "v0.1.18") < 0, true);
  NodeAssert.equal(compareSemverTags("v0.1.9", "v0.1.10") < 0, true);
  NodeAssert.equal(compareSemverTags("v0.1.18-rc.1", "v0.1.18") < 0, true);
});

NodeTest.test("resolvePreviousVersionTag picks newest stable tag below target", () => {
  const tags = ["v0.1.15", "v0.1.16", "v0.1.17", "v0.1.18-nightly.20261209.1", "v0.1.18"];
  NodeAssert.equal(resolvePreviousVersionTag("v0.1.18", tags), "v0.1.17");
  NodeAssert.equal(resolvePreviousVersionTag("v0.1.16", tags), "v0.1.15");
  NodeAssert.equal(resolvePreviousVersionTag("v0.1.15", tags), null);
});

NodeTest.test(
  "formatReleaseNotes groups Added, Changed, Fixed and omits version bump noise",
  () => {
    const notes = formatReleaseNotes({
      tag: "v0.1.18",
      previousTag: "v0.1.17",
      repository: "lazrusx01/LDE",
      commits: [
        { sha: "9945a026f3", subject: "chore: bump version to 0.1.18" },
        { sha: "dd7fa02e93", subject: "feat(branding): rename t3_ to lde_" },
        { sha: "fe3791abc8", subject: "fix(vcs): count only uncommitted changes" },
        { sha: "8ba57ab945", subject: "chore(ci): simplify fork workflows" },
        { sha: "aaaaaaa111", subject: "chore(release): prepare v0.1.18" },
      ],
    });

    NodeAssert.match(notes, /### Added\n- \*\*branding:\*\* Rename t3_ to lde_ \(dd7fa02\)/);
    NodeAssert.match(notes, /### Changed\n- \*\*ci:\*\* Simplify fork workflows \(8ba57ab\)/);
    NodeAssert.match(notes, /### Fixed\n- \*\*vcs:\*\* Count only uncommitted changes \(fe3791a\)/);
    NodeAssert.doesNotMatch(notes, /bump version/);
    NodeAssert.doesNotMatch(notes, /prepare v0\.1\.18/);
    NodeAssert.match(
      notes,
      /\*\*Full Changelog\*\*: https:\/\/github\.com\/lazrusx01\/LDE\/compare\/v0\.1\.17\.\.\.v0\.1\.18/,
    );
  },
);
