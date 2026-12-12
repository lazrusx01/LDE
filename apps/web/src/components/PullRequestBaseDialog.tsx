import { trimAsciiWhitespace, type EnvironmentId, type VcsRef } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, GitBranchIcon } from "lucide-react";
import { useState } from "react";

import { usePaginatedBranches } from "../state/queries";
import { useEnvironmentQuery } from "../state/query";
import { vcsEnvironment } from "../state/vcs";
import { BranchPicker, BranchPickerRefItem } from "./BranchPicker";
import { sanitizeNewRefName } from "./BranchToolbar.logic";
import { Button } from "./ui/button";
import { ComboboxTrigger } from "./ui/combobox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { MiddleTruncate } from "./ui/middle-truncate";

/** The name a host knows a ref by: remote-tracking refs lose their remote prefix. */
export function pullRequestBaseName(ref: Pick<VcsRef, "name" | "isRemote" | "remoteName">): string {
  const prefix = ref.isRemote && ref.remoteName ? `${ref.remoteName}/` : null;
  return prefix !== null && ref.name.startsWith(prefix) ? ref.name.slice(prefix.length) : ref.name;
}

function BaseBranchPicker({
  environmentId,
  cwd,
  value,
  onValueChange,
}: {
  environmentId: EnvironmentId;
  cwd: string;
  value: string;
  onValueChange: (branch: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const branches = usePaginatedBranches(
    { environmentId, cwd: open ? cwd : null, query: sanitizeNewRefName(query) },
    messages,
  );
  const localNames = new Set(
    branches.refs.filter((ref) => ref.isRemote !== true).map((ref) => ref.name),
  );
  // A remote-tracking ref whose branch exists locally would only repeat that branch.
  const refs = branches.refs.filter(
    (ref) =>
      !ref.name.endsWith("/HEAD") &&
      (ref.isRemote !== true || !localNames.has(pullRequestBaseName(ref))),
  );
  const refByName = new Map(refs.map((ref) => [ref.name, ref]));
  const items = [...refByName.keys()];
  const hasNextPage = branches.data?.nextCursor != null;
  const choose = (ref: VcsRef) => {
    onValueChange(pullRequestBaseName(ref));
    setOpen(false);
    setQuery("");
  };
  return (
    <BranchPicker
      items={items}
      filteredItems={items}
      value={value || null}
      query={query}
      onQueryChange={setQuery}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      onSelectItem={(name) => {
        const ref = refByName.get(name);
        if (ref) choose(ref);
      }}
      hasNextPage={hasNextPage}
      isFetchingNextPage={branches.isFetchingNextPage}
      onLoadNext={branches.loadNext}
      statusText={branches.error ?? (branches.isLoadingFirstPage ? gt`Loading refs...` : null)}
      isLoadingRefs={branches.isLoadingFirstPage}
      popupProps={{ align: "start", side: "bottom", className: "flex w-80 flex-col" }}
      renderItem={(name, index) => {
        const ref = refByName.get(name);
        return ref ? (
          <BranchPickerRefItem
            branch={ref}
            projectCwd={cwd}
            index={index}
            onClick={() => choose(ref)}
          />
        ) : null;
      }}
    >
      <ComboboxTrigger
        render={<Button variant="outline" size="sm" />}
        className="w-full justify-between"
      >
        <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <MiddleTruncate value={value || gt`Select branch`} className="flex-1 text-left" />
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </ComboboxTrigger>
    </BranchPicker>
  );
}

function PullRequestBaseDialogBody({
  environmentId,
  cwd,
  headBranch,
  onConfirm,
  onCancel,
}: {
  environmentId: EnvironmentId;
  cwd: string;
  headBranch: string | null;
  onConfirm: (baseBranch: string | undefined) => void;
  onCancel: () => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const defaults = useEnvironmentQuery(
    vcsEnvironment.listRefs({ environmentId, input: { cwd, limit: 100 } }),
  );
  const defaultRef = defaults.data?.refs.find((ref) => ref.isDefault);
  const defaultBase = defaultRef ? pullRequestBaseName(defaultRef) : "";
  const base = trimAsciiWhitespace(chosen ?? defaultBase);
  const sameAsHead = headBranch !== null && base === headBranch;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Which branch should the pull request target?</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            The pull request merges your branch into the one you pick here. Leave it as the default
            branch or choose another.
          </T>
        </DialogDescription>
      </DialogHeader>
      <div className="px-6 pb-2">
        <BaseBranchPicker
          environmentId={environmentId}
          cwd={cwd}
          value={base}
          onValueChange={setChosen}
        />
        {sameAsHead ? (
          <p className="mt-2 text-xs text-destructive-foreground">
            <T>The pull request cannot target the branch it comes from.</T>
          </p>
        ) : null}
      </div>
      <DialogFooter variant="bare" className="sm:items-center">
        <Button
          className="w-full sm:mr-auto sm:w-auto"
          variant="outline"
          size="sm"
          onClick={onCancel}
        >
          <T>Cancel</T>
        </Button>
        <Button
          className="w-full sm:w-auto"
          size="sm"
          disabled={sameAsHead}
          onClick={() => onConfirm(base === "" ? undefined : base)}
        >
          <T>Continue</T>
        </Button>
      </DialogFooter>
    </>
  );
}

/** Asks which branch a pull request opened by a Git action should target. */
export function PullRequestBaseDialog({
  open,
  environmentId,
  cwd,
  headBranch,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  environmentId: EnvironmentId | null;
  cwd: string | null;
  headBranch: string | null;
  onConfirm: (baseBranch: string | undefined) => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      open={open && environmentId !== null && cwd !== null}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogPopup className="max-w-md">
        {environmentId !== null && cwd !== null ? (
          <PullRequestBaseDialogBody
            environmentId={environmentId}
            cwd={cwd}
            headBranch={headBranch}
            onConfirm={onConfirm}
            onCancel={onCancel}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
