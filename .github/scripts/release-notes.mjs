import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const INSTALLER_FOOTER =
  "Unsigned desktop installers for Windows (x64), Linux (x64 AppImage), and macOS (arm64 DMG).";

const VERSION_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const CONVENTIONAL_COMMIT_RE = /^([a-zA-Z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/;
const VERSION_BUMP_NOISE_RE =
  /^(?:chore(?:\(release\))?:\s*(?:bump version|prepare v?\d)|release:\s*v?\d)/i;

function parseSemverTag(tag) {
  const match = VERSION_TAG_RE.exec(tag.trim());
  if (!match) return null;
  const [, major, minor, patch, prerelease] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease ? prerelease.split(".") : [],
  };
}

function compareIdentifiers(left, right) {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    return Number(left) - Number(right);
  }
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return left.localeCompare(right);
}

export function compareSemverTags(leftTag, rightTag) {
  const left = parseSemverTag(leftTag);
  const right = parseSemverTag(rightTag);
  if (!left || !right) return leftTag.localeCompare(rightTag);
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  if (left.patch !== right.patch) return left.patch - right.patch;
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const maxLen = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < maxLen; index += 1) {
    const a = left.prerelease[index];
    const b = right.prerelease[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const diff = compareIdentifiers(a, b);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Resolves the newest version tag strictly lower than `currentTag`. */
export function resolvePreviousVersionTag(currentTag, tags) {
  const currentParsed = parseSemverTag(currentTag);
  if (!currentParsed) return null;
  const currentIsPrerelease = currentParsed.prerelease.length > 0;

  const candidates = tags
    .map((tag) => ({ tag: tag.trim(), parsed: parseSemverTag(tag) }))
    .filter((entry) => entry.parsed !== null)
    .filter((entry) => currentIsPrerelease || entry.parsed.prerelease.length === 0)
    .filter((entry) => compareSemverTags(entry.tag, currentTag) < 0)
    .sort((left, right) => compareSemverTags(right.tag, left.tag));

  return candidates[0]?.tag ?? null;
}

function capitalize(value) {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Categorizes raw `sha\tsubject` commit entries into Added, Changed, and Fixed sections. */
export function formatReleaseNotes({ tag, previousTag = null, repository = "", commits }) {
  const added = [];
  const changed = [];
  const fixed = [];
  const seen = new Set();

  for (const commit of commits) {
    const subject = commit.subject.trim();
    const shortSha = commit.sha.trim().slice(0, 7);
    if (!subject || VERSION_BUMP_NOISE_RE.test(subject)) continue;

    const match = CONVENTIONAL_COMMIT_RE.exec(subject);
    let bucket = changed;
    let formattedBody;

    if (match) {
      const [, rawType, scope, breaking, description] = match;
      const type = rawType.toLowerCase();
      if (type === "feat" || type === "feature" || type === "add") {
        bucket = added;
      } else if (type === "fix" || type === "bugfix" || type === "hotfix") {
        bucket = fixed;
      } else {
        bucket = changed;
      }
      const cleanDescription = capitalize(description.trim());
      const breakingPrefix = breaking ? "**Breaking:** " : "";
      const scopePrefix = scope ? `**${scope.trim()}:** ` : "";
      formattedBody = `${breakingPrefix}${scopePrefix}${cleanDescription}`;
    } else {
      formattedBody = capitalize(subject);
    }

    const dedupeKey = formattedBody.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const shaSuffix = shortSha ? ` (${shortSha})` : "";
    bucket.push(`- ${formattedBody}${shaSuffix}`);
  }

  const sections = ["## What's Changed"];
  if (added.length > 0) {
    sections.push("", "### Added", ...added);
  }
  if (changed.length > 0) {
    sections.push("", "### Changed", ...changed);
  }
  if (fixed.length > 0) {
    sections.push("", "### Fixed", ...fixed);
  }
  if (added.length === 0 && changed.length === 0 && fixed.length === 0) {
    sections.push("", "### Changed", "- Maintenance and release updates.");
  }

  sections.push("", "---", INSTALLER_FOOTER);
  if (previousTag && repository) {
    sections.push(
      "",
      `**Full Changelog**: https://github.com/${repository}/compare/${previousTag}...${tag}`,
    );
  }

  return `${sections.join("\n")}\n`;
}

function runGit(args, cwd) {
  return NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function gitRefExists(ref, cwd) {
  try {
    NodeChildProcess.execFileSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      cwd,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function resolveGitHubRepository(cwd) {
  const envRepo = process.env.GITHUB_REPOSITORY?.trim();
  if (envRepo) return envRepo;
  try {
    const remote = runGit(["remote", "get-url", "origin"], cwd);
    const match = /github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i.exec(remote);
    return match?.[1] ?? "";
  } catch {
    return "";
  }
}

export function generateReleaseNotesFromGit({
  tag,
  previousTag,
  targetRef,
  repository,
  cwd = process.cwd(),
}) {
  const allTagsOutput = runGit(["tag", "--list"], cwd);
  const allTags = allTagsOutput ? allTagsOutput.split(/\r?\n/).filter(Boolean) : [];
  const resolvedPreviousTag =
    previousTag !== undefined ? previousTag : resolvePreviousVersionTag(tag, allTags);
  const resolvedTarget = targetRef || (gitRefExists(tag, cwd) ? tag : "HEAD");

  const rangeArgs =
    resolvedPreviousTag && gitRefExists(resolvedPreviousTag, cwd)
      ? ["log", "--no-merges", "--format=%H%x09%s", `${resolvedPreviousTag}..${resolvedTarget}`]
      : ["log", "--no-merges", "-n", "20", "--format=%H%x09%s", resolvedTarget];

  const logOutput = runGit(rangeArgs, cwd);
  const commits = logOutput
    ? logOutput
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const tabIndex = line.indexOf("\t");
          return tabIndex === -1
            ? { sha: "", subject: line }
            : { sha: line.slice(0, tabIndex), subject: line.slice(tabIndex + 1) };
        })
    : [];

  return formatReleaseNotes({
    tag,
    previousTag: resolvedPreviousTag,
    repository: repository ?? resolveGitHubRepository(cwd),
    commits,
  });
}

function parseCliArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = argv[index + 1];
    if ((arg === "--tag" || arg === "-t") && next) {
      options.tag = next;
      index += 1;
    } else if (arg === "--previous-tag" && next) {
      options.previousTag = next;
      index += 1;
    } else if (arg === "--target" && next) {
      options.targetRef = next;
      index += 1;
    } else if (arg === "--repository" && next) {
      options.repository = next;
      index += 1;
    } else if ((arg === "--out" || arg === "-o") && next) {
      options.out = next;
      index += 1;
    }
  }
  return options;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  NodePath.resolve(process.argv[1]) === NodePath.resolve(NodeURL.fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!cli.tag) {
    console.error("Usage: node .github/scripts/release-notes.mjs --tag <vX.Y.Z> [--out <file>]");
    process.exit(1);
  }
  const markdown = generateReleaseNotesFromGit(cli);
  if (cli.out) {
    NodeFS.writeFileSync(cli.out, markdown, "utf8");
  } else {
    process.stdout.write(markdown);
  }
}
