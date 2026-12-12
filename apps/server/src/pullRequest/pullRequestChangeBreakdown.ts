import type { PullRequestChangeBreakdown } from "@lde/contracts";
import { summarizeChangedFiles } from "@lde/shared/changedFileKind";
import type { ProviderFileStats } from "@lde/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
