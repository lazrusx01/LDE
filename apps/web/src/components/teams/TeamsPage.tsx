import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  TeamId,
  TeamTaskId,
  type TeamAcceptanceDecision,
  type TeamDetail,
  type TeamMember,
  type TeamMemberIsolation,
  type TeamMemberRole,
  type TeamMergePreview,
  type TeamStatus,
  type TeamSummary,
  type TeamTargetSelection,
  type TeamTask,
  type TeamTaskStatus,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  EyeIcon,
  GitBranchIcon,
  GitBranchPlusIcon,
  MessageSquareIcon,
  PlusIcon,
  SendIcon,
  SquareIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
import { requestConfirmDialog } from "../../confirmDialog";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { openTeamSetupModal } from "../../teamSetupBus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { ProviderModelSelector } from "./ProviderModelSelector";
import { MergeTeamBranchesModal } from "./MergeTeamBranchesModal";
import { TeamThreadPane } from "./TeamThreadPane";
import {
  extractCommandError,
  ROLE_OPTIONS,
  useTeamProviderGroups,
  type TeamProviderGroup,
} from "./teamModelOptions";

export interface TeamsSearch {
  readonly env?: string | undefined;
  readonly team?: string | undefined;
}

type StatusFilter = "all" | "active" | "completed" | "cancelled";

type PromptTarget =
  | { readonly kind: "orchestrator" }
  | { readonly kind: "member"; readonly member: string }
  | { readonly kind: "board" };

function teamStatusBadgeVariant(status: TeamStatus): "info" | "success" | "secondary" {
  switch (status) {
    case "active":
      return "info";
    case "completed":
      return "success";
    case "cancelled":
      return "secondary";
  }
}

function taskStatusBadgeVariant(
  status: TeamTaskStatus,
): "secondary" | "info" | "warning" | "success" | "error" {
  switch (status) {
    case "pending":
      return "secondary";
    case "in_progress":
      return "info";
    case "handoff":
      return "warning";
    case "accepted":
      return "success";
    case "rejected":
      return "error";
    case "cancelled":
      return "secondary";
  }
}

function formatTeamStatus(gt: ReturnType<typeof useGT>, status: TeamStatus): string {
  switch (status) {
    case "active":
      return gt`Active`;
    case "completed":
      return gt`Completed`;
    case "cancelled":
      return gt`Cancelled`;
  }
}

function formatTaskStatus(gt: ReturnType<typeof useGT>, task: TeamTask): string {
  if (task.status === "pending" && task.ready) return gt`Ready`;
  if (task.status === "pending" && task.blockedBy.length > 0) return gt`Blocked`;
  switch (task.status) {
    case "pending":
      return gt`Pending`;
    case "in_progress":
      return gt`In progress`;
    case "handoff":
      return gt`Handoff`;
    case "accepted":
      return gt`Accepted`;
    case "rejected":
      return gt`Rejected`;
    case "cancelled":
      return gt`Cancelled`;
  }
}

function TeamPromptBar({
  environmentId,
  detail,
  target,
  onTargetChange,
  onThreadUpdated,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: TeamDetail;
  readonly target: PromptTarget;
  readonly onTargetChange: (target: PromptTarget) => void;
  readonly onThreadUpdated?: (threadId: ThreadId, label: string) => void;
}) {
  const gt = useGT();
  const promptOrchestrator = useAtomCommand(serverEnvironment.promptTeamOrchestrator, {
    label: "team prompt orchestrator",
    reportFailure: false,
  });
  const dispatchMember = useAtomCommand(serverEnvironment.dispatchTeamMember, {
    label: "team dispatch member",
    reportFailure: false,
  });
  const postNote = useAtomCommand(serverEnvironment.postTeamNote, {
    label: "team post note",
    reportFailure: false,
  });
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activeMembers = detail.members.filter(
    (member) => member.status !== "removed" && member.threadId !== null,
  );
  const resolvedTarget: PromptTarget =
    target.kind === "member" && !activeMembers.some((member) => member.name === target.member)
      ? { kind: "orchestrator" }
      : target;

  const placeholder =
    resolvedTarget.kind === "orchestrator"
      ? detail.team.orchestratorThreadId === null
        ? gt`Prompt the orchestrator (launches a parent thread automatically)...`
        : gt`Instruct the orchestrator (e.g. spawn workers, split tasks, review handoffs)...`
      : resolvedTarget.kind === "member"
        ? gt`Send a direct prompt to @${{ member: resolvedTarget.member }}...`
        : gt`Post a note to the shared team board...`;

  const handleSend = async () => {
    const trimmed = prompt.trim();
    if (busy || trimmed.length === 0) return;
    setBusy(true);
    setErrorMessage(null);

    if (resolvedTarget.kind === "orchestrator") {
      const result = await promptOrchestrator({
        environmentId,
        input: { teamId: detail.team.id, prompt: trimmed },
      });
      setBusy(false);
      if (result._tag === "Failure") {
        setErrorMessage(extractCommandError(result.cause));
        return;
      }
      setPrompt("");
      if (result.value.team.orchestratorThreadId !== null) {
        onThreadUpdated?.(result.value.team.orchestratorThreadId, gt`Orchestrator`);
      }
      return;
    }

    if (resolvedTarget.kind === "member") {
      const result = await dispatchMember({
        environmentId,
        input: { teamId: detail.team.id, member: resolvedTarget.member, prompt: trimmed },
      });
      setBusy(false);
      if (result._tag === "Failure") {
        setErrorMessage(extractCommandError(result.cause));
        return;
      }
      setPrompt("");
      return;
    }

    const result = await postNote({
      environmentId,
      input: { teamId: detail.team.id, body: trimmed },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorMessage(extractCommandError(result.cause));
      return;
    }
    setPrompt("");
  };

  return (
    <div className="rounded-lg border border-border/80 bg-card p-3">
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-medium text-muted-foreground">
          <T>Send to:</T>
        </span>
        <Button
          size="xs"
          variant={resolvedTarget.kind === "orchestrator" ? "default" : "outline"}
          onClick={() => onTargetChange({ kind: "orchestrator" })}
        >
          <BotIcon />
          <T>Orchestrator</T>
        </Button>
        {activeMembers.map((member) => (
          <Button
            key={member.name}
            size="xs"
            variant={
              resolvedTarget.kind === "member" && resolvedTarget.member === member.name
                ? "default"
                : "outline"
            }
            onClick={() => onTargetChange({ kind: "member", member: member.name })}
          >
            @{member.name}
          </Button>
        ))}
        <Button
          size="xs"
          variant={resolvedTarget.kind === "board" ? "default" : "outline"}
          onClick={() => onTargetChange({ kind: "board" })}
        >
          <MessageSquareIcon />
          <T>Board note</T>
        </Button>
      </div>

      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Textarea
            size="sm"
            rows={2}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void handleSend();
              }
            }}
            placeholder={placeholder}
            aria-label={gt`Team prompt input`}
          />
        </div>
        <Button
          size="sm"
          variant="default"
          disabled={busy || prompt.trim().length === 0}
          onClick={() => void handleSend()}
        >
          <SendIcon />
          <T>Send</T>
        </Button>
      </div>

      {errorMessage !== null ? (
        <p className="mt-1.5 text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}

function AddTaskPanel({
  environmentId,
  detail,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: TeamDetail;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const addTask = useAtomCommand(serverEnvironment.addTeamTask, {
    label: "team add task",
    reportFailure: false,
  });
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [acceptanceCriteria, setAcceptanceCriteria] = useState("");
  const [assignee, setAssignee] = useState<string>("unassigned");
  const [dependsOn, setDependsOn] = useState<ReadonlyArray<TeamTaskId>>([]);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const toggleDependency = (taskId: TeamTaskId) => {
    setDependsOn((current) =>
      current.includes(taskId)
        ? current.filter((candidate) => candidate !== taskId)
        : [...current, taskId],
    );
  };

  const handleSubmit = async () => {
    const trimmedTitle = title.trim();
    if (busy || trimmedTitle.length === 0) return;
    setBusy(true);
    setErrorMessage(null);
    const result = await addTask({
      environmentId,
      input: {
        teamId: detail.team.id,
        title: trimmedTitle,
        ...(description.trim().length > 0 ? { description: description.trim() } : {}),
        ...(acceptanceCriteria.trim().length > 0
          ? { acceptanceCriteria: acceptanceCriteria.trim() }
          : {}),
        ...(dependsOn.length > 0 ? { dependsOn: [...dependsOn] } : {}),
        ...(assignee !== "unassigned" ? { assignee } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorMessage(extractCommandError(result.cause));
      return;
    }
    setTitle("");
    setDescription("");
    setAcceptanceCriteria("");
    setDependsOn([]);
    onClose();
  };

  const activeMembers = detail.members.filter((member) => member.status !== "removed");

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border/80 bg-card p-3.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-foreground">
          <T>Add task</T>
        </span>
        <Button size="xs" variant="ghost" onClick={onClose} aria-label={gt`Close add task`}>
          <XIcon />
        </Button>
      </div>
      <Input
        size="sm"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder={gt`Task title`}
      />
      <Textarea
        size="sm"
        rows={2}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        placeholder={gt`Description (optional)`}
      />
      <Input
        size="sm"
        value={acceptanceCriteria}
        onChange={(event) => setAcceptanceCriteria(event.target.value)}
        placeholder={gt`Acceptance criteria (optional)`}
      />

      {activeMembers.length > 0 ? (
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">
            <T>Assignee:</T>
          </span>
          <Select
            items={[
              { value: "unassigned", label: gt`Unassigned` },
              ...activeMembers.map((member) => ({
                value: member.name,
                label: `@${member.name}`,
              })),
            ]}
            value={assignee}
            onValueChange={(next) => {
              if (typeof next === "string") setAssignee(next);
            }}
          >
            <SelectTrigger size="xs">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="unassigned">{gt`Unassigned`}</SelectItem>
              {activeMembers.map((member) => (
                <SelectItem key={member.name} value={member.name}>
                  @{member.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}

      {detail.tasks.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">
            <T>Depends on:</T>
          </span>
          {detail.tasks.map((task) => (
            <Button
              key={task.id}
              size="xs"
              variant={dependsOn.includes(task.id) ? "default" : "outline"}
              onClick={() => toggleDependency(task.id)}
            >
              {task.id}
            </Button>
          ))}
        </div>
      ) : null}

      {errorMessage !== null ? (
        <p className="text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button size="xs" variant="ghost" onClick={onClose} disabled={busy}>
          <T>Cancel</T>
        </Button>
        <Button
          size="xs"
          variant="default"
          disabled={busy || title.trim().length === 0}
          onClick={() => void handleSubmit()}
        >
          <PlusIcon />
          <T>Add task</T>
        </Button>
      </div>
    </div>
  );
}

function SpawnMemberPanel({
  environmentId,
  detail,
  onClose,
  onSpawned,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: TeamDetail;
  readonly onClose: () => void;
  readonly onSpawned: (memberName: string, detail: TeamDetail) => void;
}) {
  const gt = useGT();
  const spawnMember = useAtomCommand(serverEnvironment.spawnTeamMember, {
    label: "team spawn worker",
    reportFailure: false,
  });
  const [name, setName] = useState("");
  const [role, setRole] = useState<TeamMemberRole>("implementation");
  const [isolation, setIsolation] = useState<TeamMemberIsolation>("worktree");
  const [modelValue, setModelValue] = useState<string>("inherit");
  const [target, setTarget] = useState<TeamTargetSelection | undefined>(undefined);
  const [taskId, setTaskId] = useState<string>("none");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const assignableTasks = detail.tasks.filter(
    (task) => task.ready && (task.status === "pending" || task.status === "rejected"),
  );
  const roleItems = ROLE_OPTIONS.map((option) => ({ value: option, label: option }));
  const isolationItems = [
    { value: "worktree", label: gt`Worktree (isolated branch)` },
    { value: "shared", label: gt`Shared workspace` },
  ];
  const taskItems = [
    { value: "none", label: gt`Let worker claim a ready task` },
    ...assignableTasks.map((task) => ({
      value: task.id,
      label: `${task.id}: ${task.title}`,
    })),
  ];

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    if (busy || trimmedName.length === 0) return;
    setBusy(true);
    setErrorMessage(null);
    const result = await spawnMember({
      environmentId,
      input: {
        teamId: detail.team.id,
        name: trimmedName,
        role,
        isolation,
        ...(taskId !== "none" ? { taskId: TeamTaskId.make(taskId) } : {}),
        ...(prompt.trim().length > 0 ? { prompt: prompt.trim() } : {}),
        ...(target === undefined ? {} : { target }),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorMessage(extractCommandError(result.cause));
      return;
    }
    setName("");
    setPrompt("");
    onClose();
    onSpawned(trimmedName, result.value);
  };

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border/80 bg-card p-3.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-foreground">
          <T>Spawn worker</T>
        </span>
        <Button size="xs" variant="ghost" onClick={onClose} aria-label={gt`Close spawn worker`}>
          <XIcon />
        </Button>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <Input
          size="sm"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={gt`Worker name (e.g. backend)`}
        />
        <Select
          items={roleItems}
          value={role}
          onValueChange={(next) => {
            if (typeof next === "string") setRole(next as TeamMemberRole);
          }}
        >
          <SelectTrigger size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {roleItems.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Select
          items={isolationItems}
          value={isolation}
          onValueChange={(next) => {
            if (next === "worktree" || next === "shared") setIsolation(next);
          }}
        >
          <SelectTrigger size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {isolationItems.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>

      <ProviderModelSelector
        environmentId={environmentId}
        value={modelValue}
        onChange={(nextValue, nextTarget) => {
          setModelValue(nextValue);
          setTarget(nextTarget);
        }}
        inheritLabel={gt`Inherit orchestrator / project model`}
        size="sm"
        disabled={busy}
      />

      {assignableTasks.length > 0 ? (
        <Select
          items={taskItems}
          value={taskId}
          onValueChange={(next) => {
            if (typeof next === "string") setTaskId(next);
          }}
        >
          <SelectTrigger size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {taskItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      <Textarea
        size="sm"
        rows={2}
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        placeholder={gt`Optional instructions for this worker...`}
      />

      {errorMessage !== null ? (
        <p className="text-xs text-destructive" role="alert">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button size="xs" variant="ghost" onClick={onClose} disabled={busy}>
          <T>Cancel</T>
        </Button>
        <Button
          size="xs"
          variant="default"
          disabled={busy || name.trim().length === 0}
          onClick={() => void handleSubmit()}
        >
          <PlusIcon />
          <T>Spawn worker</T>
        </Button>
      </div>
    </div>
  );
}

function MemberRow({
  environmentId,
  member,
  providerGroups,
  inspected,
  canOperate,
  busy,
  onInspect,
  onPrompt,
  onStop,
  onUpdateMember,
}: {
  readonly environmentId: EnvironmentId;
  readonly member: TeamMember;
  readonly providerGroups: ReadonlyArray<TeamProviderGroup>;
  readonly inspected: boolean;
  readonly canOperate: boolean;
  readonly busy: boolean;
  readonly onInspect: () => void;
  readonly onPrompt: () => void;
  readonly onStop: () => void;
  readonly onUpdateMember: (patch: {
    readonly role?: TeamMemberRole;
    readonly isolation?: TeamMemberIsolation;
    readonly target?: TeamTargetSelection;
  }) => void;
}) {
  const gt = useGT();
  const statusLabel =
    member.status === "working"
      ? gt`Working`
      : member.status === "idle"
        ? gt`Idle`
        : member.status === "stopped"
          ? gt`Stopped`
          : gt`Removed`;
  const currentModelValue =
    member.modelSelection === null
      ? "inherit"
      : `${member.modelSelection.instanceId}\0${member.modelSelection.model}`;
  const currentGroup =
    member.modelSelection === null
      ? undefined
      : providerGroups.find((group) => group.instanceId === member.modelSelection?.instanceId);
  const currentModelDisplay =
    member.modelSelection === null
      ? null
      : `${currentGroup?.displayName ?? member.modelSelection.instanceId} · ${
          currentGroup?.models.find((m) => m.slug === member.modelSelection?.model)?.name ??
          member.modelSelection.model
        }`;
  const roleItems = ROLE_OPTIONS.map((option) => ({ value: option, label: option }));
  const isolationItems = [
    { value: "worktree", label: gt`worktree` },
    { value: "shared", label: gt`shared` },
  ];

  return (
    <div
      className={`flex flex-col gap-2.5 rounded-lg border px-3 py-2.5 ${
        inspected ? "border-primary/60 bg-accent/40" : "border-border/70 bg-card"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-medium text-foreground">@{member.name}</span>
            <Badge size="sm" variant="secondary">
              {member.role}
            </Badge>
            {member.isolation === "worktree" ? (
              <Badge size="sm" variant="outline">
                <GitBranchIcon />
                <T>worktree</T>
              </Badge>
            ) : null}
          </div>
          {currentModelDisplay === null ? null : (
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{currentModelDisplay}</p>
          )}
        </div>
        <Badge size="sm" variant={member.status === "working" ? "info" : "secondary"}>
          {statusLabel}
        </Badge>
      </div>

      {canOperate ? (
        <div className="flex flex-col gap-2 rounded-md border border-border/50 bg-background/50 p-2">
          <ProviderModelSelector
            environmentId={environmentId}
            value={currentModelValue}
            onChange={(_nextValue, nextTarget) => {
              if (nextTarget !== undefined) {
                onUpdateMember({ target: nextTarget });
              }
            }}
            size="xs"
            disabled={busy}
          />
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Select
                items={roleItems}
                value={member.role}
                disabled={busy}
                onValueChange={(next) => {
                  if (typeof next === "string") {
                    onUpdateMember({ role: next as TeamMemberRole });
                  }
                }}
              >
                <SelectTrigger size="xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {roleItems.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {member.threadId === null ? (
                <Select
                  items={isolationItems}
                  value={member.isolation}
                  disabled={busy}
                  onValueChange={(next) => {
                    if (next === "worktree" || next === "shared") {
                      onUpdateMember({ isolation: next });
                    }
                  }}
                >
                  <SelectTrigger size="xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {isolationItems.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null}
            </div>
            {member.threadId !== null ? (
              <span className="text-2xs text-muted-foreground">
                <T>Switching provider hands over context</T>
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {member.threadId !== null ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="xs" variant={inspected ? "default" : "outline"} onClick={onInspect}>
            <EyeIcon />
            <T>Inspect</T>
          </Button>
          <Button size="xs" variant="ghost" onClick={onPrompt}>
            <MessageSquareIcon />
            <T>Prompt</T>
          </Button>
          {canOperate && member.status === "working" ? (
            <Button size="xs" variant="ghost" disabled={busy} onClick={onStop}>
              <SquareIcon />
              <T>Stop</T>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function TaskCard({
  task,
  canOperate,
  busy,
  reasonDraft,
  onReasonChange,
  onReview,
  onCancelTask,
}: {
  readonly task: TeamTask;
  readonly canOperate: boolean;
  readonly busy: boolean;
  readonly reasonDraft: string;
  readonly onReasonChange: (value: string) => void;
  readonly onReview: (taskId: TeamTaskId, decision: TeamAcceptanceDecision) => void;
  readonly onCancelTask: (taskId: TeamTaskId) => void;
}) {
  const gt = useGT();
  const canReview = canOperate && (task.status === "handoff" || task.status === "in_progress");
  const canCancel =
    canOperate &&
    (task.status === "pending" || task.status === "in_progress" || task.status === "rejected");

  return (
    <div className="rounded-lg border border-border/70 bg-card p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-semibold text-muted-foreground">{task.id}</span>
            <h3 className="text-sm font-medium text-foreground">{task.title}</h3>
          </div>
          {task.description ? (
            <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">
              {task.description}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          {task.assignee === null ? null : (
            <Badge size="sm" variant="outline">
              @{task.assignee}
            </Badge>
          )}
          <Badge size="sm" variant={taskStatusBadgeVariant(task.status)}>
            {formatTaskStatus(gt, task)}
          </Badge>
          {canCancel ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => onCancelTask(task.id)}
              aria-label={gt`Cancel task`}
            >
              <XIcon />
            </Button>
          ) : null}
        </div>
      </div>

      {task.dependsOn.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span>
            <T>Depends on:</T>
          </span>
          {task.dependsOn.map((depId) => (
            <Badge
              key={depId}
              size="sm"
              variant={task.blockedBy.includes(depId) ? "warning" : "success"}
            >
              {depId}
            </Badge>
          ))}
        </div>
      ) : null}

      {task.acceptanceCriteria ? (
        <div className="mt-2 rounded-md bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            <T>Acceptance criteria:</T>{" "}
          </span>
          {task.acceptanceCriteria}
        </div>
      ) : null}

      {task.handoffSummary ? (
        <div className="mt-2 rounded-md border border-border/60 bg-background/60 px-2.5 py-2 text-xs">
          <div className="font-medium text-foreground">
            <T>Handoff summary</T>
          </div>
          <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{task.handoffSummary}</p>
          {task.handoffArtifacts.length > 0 ? (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {task.handoffArtifacts.map((artifact) => (
                <Badge key={artifact} size="sm" variant="secondary">
                  {artifact}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {task.acceptanceVerdict ? (
        <div className="mt-2 rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            <T>
              Decision (<Var>{task.acceptanceVerdict.judge}</Var>):
            </T>{" "}
          </span>
          {task.acceptanceVerdict.reason}
        </div>
      ) : null}

      {canReview ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5">
          <div className="min-w-48 flex-1">
            <Input
              size="sm"
              value={reasonDraft}
              onChange={(event) => onReasonChange(event.target.value)}
              placeholder={gt`Review note (optional for accept, explain for reject)`}
              aria-label={gt`Review reason`}
            />
          </div>
          <Button
            size="xs"
            variant="default"
            disabled={busy}
            onClick={() => onReview(task.id, "accepted")}
          >
            <CheckIcon />
            <T>Accept</T>
          </Button>
          <Button
            size="xs"
            variant="destructive-outline"
            disabled={busy}
            onClick={() => onReview(task.id, "rejected")}
          >
            <XIcon />
            <T>Reject</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function TeamDetailView({
  environmentId,
  detail,
  inspectedSelection,
  onInspectThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: TeamDetail;
  readonly inspectedSelection: {
    readonly teamId: TeamId;
    readonly threadId: ThreadId;
    readonly label: string;
  } | null;
  readonly onInspectThread: (
    selection: {
      readonly teamId: TeamId;
      readonly threadId: ThreadId;
      readonly label: string;
    } | null,
  ) => void;
}) {
  const gt = useGT();
  const providerGroups = useTeamProviderGroups(environmentId);
  const canOperate = useAtomValue(serverEnvironment.reviewTeamTask.permissionAtom(environmentId));
  const reviewTask = useAtomCommand(serverEnvironment.reviewTeamTask, {
    label: "team task review",
  });
  const cancelTask = useAtomCommand(serverEnvironment.cancelTeamTask, {
    label: "team cancel task",
  });
  const stopMember = useAtomCommand(serverEnvironment.stopTeamMember, {
    label: "team stop worker",
  });
  const updateMember = useAtomCommand(serverEnvironment.updateTeamMember, {
    label: "team update worker",
  });
  const completeTeam = useAtomCommand(serverEnvironment.completeTeam, {
    label: "team complete",
  });
  const cancelTeam = useAtomCommand(serverEnvironment.cancelTeam, {
    label: "team cancel",
  });
  const getMergePreview = useAtomCommand(serverEnvironment.getTeamMergePreview, {
    label: "team merge preview",
  });

  const [busy, setBusy] = useState(false);
  const [showAddTask, setShowAddTask] = useState(false);
  const [showSpawnWorker, setShowSpawnWorker] = useState(false);
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [loadingMergePreview, setLoadingMergePreview] = useState(false);
  const [mergePreview, setMergePreview] = useState<TeamMergePreview | null>(null);
  const [promptTarget, setPromptTarget] = useState<PromptTarget>({ kind: "orchestrator" });
  const [reasonDrafts, setReasonDrafts] = useState<ReadonlyMap<string, string>>(() => new Map());

  const unresolvedCount = detail.tasks.filter(
    (task) => task.status !== "accepted" && task.status !== "cancelled",
  ).length;
  const active = detail.team.status === "active";
  const activeMembers = detail.members.filter((member) => member.status !== "removed");
  const hasWorktreeMembers = detail.members.some(
    (member) => member.isolation === "worktree" && member.threadId !== null,
  );
  const activeInspected =
    inspectedSelection !== null && inspectedSelection.teamId === detail.team.id
      ? inspectedSelection
      : null;

  const handleReview = async (taskId: TeamTaskId, decision: TeamAcceptanceDecision) => {
    if (busy) return;
    const draft = reasonDrafts.get(taskId)?.trim() ?? "";
    const reason =
      draft.length > 0
        ? draft
        : decision === "accepted"
          ? gt`Accepted by user`
          : gt`Changes requested by user`;
    setBusy(true);
    await reviewTask({
      environmentId,
      input: { teamId: detail.team.id, taskId, decision, reason },
    });
    setBusy(false);
  };

  const handleCancelTask = async (taskId: TeamTaskId) => {
    if (busy) return;
    setBusy(true);
    await cancelTask({
      environmentId,
      input: { teamId: detail.team.id, taskId, reason: gt`Cancelled by user` },
    });
    setBusy(false);
  };

  const handleStopMember = async (memberName: string) => {
    if (busy) return;
    setBusy(true);
    await stopMember({
      environmentId,
      input: { teamId: detail.team.id, member: memberName },
    });
    setBusy(false);
  };

  const handleUpdateMember = async (
    memberName: string,
    patch: {
      readonly role?: TeamMemberRole;
      readonly isolation?: TeamMemberIsolation;
      readonly target?: TeamTargetSelection;
    },
  ) => {
    if (busy) return;
    setBusy(true);
    await updateMember({
      environmentId,
      input: {
        teamId: detail.team.id,
        member: memberName,
        ...patch,
      },
    });
    setBusy(false);
  };

  const refreshMergePreview = async (): Promise<TeamMergePreview | null> => {
    setLoadingMergePreview(true);
    const previewResult = await getMergePreview({
      environmentId,
      input: { teamId: detail.team.id },
    });
    setLoadingMergePreview(false);
    if (previewResult._tag === "Success") {
      setMergePreview(previewResult.value);
      return previewResult.value;
    }
    return null;
  };

  const handleOpenMergeModal = async () => {
    setShowMergeModal(true);
    await refreshMergePreview();
  };

  const handleComplete = async () => {
    if (busy) return;
    setBusy(true);
    const result = await completeTeam({ environmentId, input: { teamId: detail.team.id } });
    if (result._tag === "Success" && hasWorktreeMembers) {
      const preview = await refreshMergePreview();
      if (preview !== null && preview.workers.some((worker) => worker.status !== "cleaned")) {
        setShowMergeModal(true);
      }
    }
    setBusy(false);
  };

  const handleCancel = async () => {
    if (busy) return;
    setBusy(true);
    const confirmed = await (requestConfirmDialog(
      gt`Cancel team ${{ title: detail.team.title }}? Active worker threads will be stopped.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) {
      setBusy(false);
      return;
    }
    await cancelTeam({ environmentId, input: { teamId: detail.team.id } });
    setBusy(false);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-6">
          <section className="flex flex-wrap items-start justify-between gap-4 border-b border-border/70 pb-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-foreground">{detail.team.title}</h2>
                <Badge variant={teamStatusBadgeVariant(detail.team.status)}>
                  {formatTeamStatus(gt, detail.team.status)}
                </Badge>
              </div>
              <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                {detail.team.goal}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {detail.team.orchestratorThreadId !== null ? (
                <Button
                  size="xs"
                  variant={
                    activeInspected?.threadId === detail.team.orchestratorThreadId
                      ? "default"
                      : "outline"
                  }
                  onClick={() => {
                    const orchId = detail.team.orchestratorThreadId;
                    if (orchId === null) return;
                    onInspectThread(
                      activeInspected?.threadId === orchId
                        ? null
                        : { teamId: detail.team.id, threadId: orchId, label: gt`Orchestrator` },
                    );
                  }}
                >
                  <BotIcon />
                  <T>Orchestrator</T>
                </Button>
              ) : null}
              {!active && canOperate && hasWorktreeMembers ? (
                <Button
                  size="xs"
                  variant="default"
                  disabled={busy}
                  onClick={() => void handleOpenMergeModal()}
                >
                  <GitBranchPlusIcon />
                  <T>Merge branches</T>
                </Button>
              ) : null}

              {active && canOperate ? (
                <>
                  <Button
                    size="xs"
                    variant={showAddTask ? "secondary" : "outline"}
                    onClick={() => setShowAddTask((open) => !open)}
                  >
                    <PlusIcon />
                    <T>Add task</T>
                  </Button>
                  <Button
                    size="xs"
                    variant={showSpawnWorker ? "secondary" : "outline"}
                    onClick={() => setShowSpawnWorker((open) => !open)}
                  >
                    <PlusIcon />
                    <T>Spawn worker</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="default"
                    disabled={busy || unresolvedCount > 0}
                    onClick={() => void handleComplete()}
                  >
                    <CheckIcon />
                    <T>Complete</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={busy}
                    onClick={() => void handleCancel()}
                  >
                    <XIcon />
                    <T>Cancel team</T>
                  </Button>
                </>
              ) : null}
            </div>
          </section>

          {!active && canOperate && hasWorktreeMembers && detail.team.status === "completed" ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/80 bg-card px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <GitBranchPlusIcon className="size-3.5 text-primary" />
                  <T>Merge worker branches &amp; clean up</T>
                </div>
                <p className="mt-0.5 text-2xs text-muted-foreground">
                  <T>
                    Safely merge finished coworker branches into your parent branch, resolve any
                    conflicts, and delete old worker branches once verified.
                  </T>
                </p>
              </div>
              <Button size="xs" disabled={busy} onClick={() => void handleOpenMergeModal()}>
                <GitBranchPlusIcon />
                <T>Review &amp; merge</T>
              </Button>
            </div>
          ) : null}

          {!active && canOperate && hasWorktreeMembers && detail.team.status === "completed" ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/80 bg-card px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <GitBranchPlusIcon className="size-3.5 text-primary" />
                  <T>Merge worker branches &amp; clean up</T>
                </div>
                <p className="mt-0.5 text-2xs text-muted-foreground">
                  <T>
                    Safely merge finished coworker branches into your parent branch, resolve any
                    conflicts, and delete old worker branches once verified.
                  </T>
                </p>
              </div>
              <Button size="xs" disabled={busy} onClick={() => void handleOpenMergeModal()}>
                <GitBranchPlusIcon />
                <T>Review &amp; merge</T>
              </Button>
            </div>
          ) : null}

          {active && canOperate ? (
            <TeamPromptBar
              environmentId={environmentId}
              detail={detail}
              target={promptTarget}
              onTargetChange={setPromptTarget}
              onThreadUpdated={(threadId, label) =>
                onInspectThread({ teamId: detail.team.id, threadId, label })
              }
            />
          ) : null}

          {active && canOperate && showAddTask ? (
            <AddTaskPanel
              environmentId={environmentId}
              detail={detail}
              onClose={() => setShowAddTask(false)}
            />
          ) : null}

          {active && canOperate && showSpawnWorker ? (
            <SpawnMemberPanel
              environmentId={environmentId}
              detail={detail}
              onClose={() => setShowSpawnWorker(false)}
              onSpawned={(memberName, nextDetail) => {
                const spawned = nextDetail.members.find((m) => m.name === memberName);
                if (spawned?.threadId != null) {
                  onInspectThread({
                    teamId: nextDetail.team.id,
                    threadId: spawned.threadId,
                    label: `@${spawned.name}`,
                  });
                }
              }}
            />
          ) : null}

          <section>
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                <T>
                  Workers (<Var>{activeMembers.length}</Var>)
                </T>
              </h3>
            </div>
            {activeMembers.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  No workers spawned yet. Prompt the orchestrator or click Spawn worker to start
                  one.
                </T>
              </p>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {activeMembers.map((member) => (
                  <MemberRow
                    key={member.name}
                    environmentId={environmentId}
                    member={member}
                    providerGroups={providerGroups}
                    inspected={activeInspected?.threadId === member.threadId}
                    canOperate={active && canOperate}
                    busy={busy}
                    onInspect={() => {
                      if (member.threadId === null) return;
                      onInspectThread(
                        activeInspected?.threadId === member.threadId
                          ? null
                          : {
                              teamId: detail.team.id,
                              threadId: member.threadId,
                              label: `@${member.name}`,
                            },
                      );
                    }}
                    onPrompt={() => setPromptTarget({ kind: "member", member: member.name })}
                    onStop={() => void handleStopMember(member.name)}
                    onUpdateMember={(patch) => void handleUpdateMember(member.name, patch)}
                  />
                ))}
              </div>
            )}
          </section>

          <section>
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                <T>
                  Tasks (<Var>{detail.tasks.length}</Var>)
                </T>
              </h3>
            </div>
            {detail.tasks.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No tasks added yet.</T>
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {detail.tasks.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    canOperate={active && canOperate}
                    busy={busy}
                    reasonDraft={reasonDrafts.get(task.id) ?? ""}
                    onReasonChange={(value) => {
                      setReasonDrafts((current) => {
                        const next = new Map(current);
                        next.set(task.id, value);
                        return next;
                      });
                    }}
                    onReview={handleReview}
                    onCancelTask={(taskId) => void handleCancelTask(taskId)}
                  />
                ))}
              </div>
            )}
          </section>

          {detail.messages.length > 0 ? (
            <section>
              <h3 className="mb-2.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                <T>Board activity</T>
              </h3>
              <div className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card p-3">
                {detail.messages.map((message) => (
                  <div
                    key={message.id}
                    className="flex items-baseline justify-between gap-3 border-b border-border/40 pb-1.5 text-xs last:border-b-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="font-medium text-foreground">{message.from}</span>
                      {message.to ? (
                        <span className="text-muted-foreground"> → {message.to}</span>
                      ) : null}
                      {message.taskId ? (
                        <span className="ml-1.5 font-mono text-muted-foreground">
                          [{message.taskId}]
                        </span>
                      ) : null}
                      <span className="ml-2 text-muted-foreground">{message.body}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </ScrollArea>

      {activeInspected !== null ? (
        <aside className="flex min-h-0 w-[440px] shrink-0 flex-col border-l border-border/70 xl:w-[520px]">
          <TeamThreadPane
            threadRef={scopeThreadRef(environmentId, activeInspected.threadId)}
            label={activeInspected.label}
            onClose={() => onInspectThread(null)}
          />
        </aside>
      ) : null}

      {showMergeModal ? (
        <MergeTeamBranchesModal
          environmentId={environmentId}
          detail={detail}
          open={showMergeModal}
          onOpenChange={setShowMergeModal}
          preview={mergePreview}
          loadingPreview={loadingMergePreview}
          onRefreshPreview={async () => {
            await refreshMergePreview();
          }}
          onOpenOrchestrator={(threadId, label) =>
            onInspectThread({ teamId: detail.team.id, threadId, label })
          }
        />
      ) : null}
    </div>
  );
}

function TeamListItem({
  summary,
  selected,
  onSelect,
}: {
  readonly summary: TeamSummary;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`flex w-full cursor-pointer flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors ${
        selected ? "border-primary/50 bg-accent/60" : "border-border/60 bg-card hover:bg-accent/30"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium text-foreground">{summary.team.title}</span>
        <Badge size="sm" variant={teamStatusBadgeVariant(summary.team.status)}>
          {formatTeamStatus(gt, summary.team.status)}
        </Badge>
      </div>
      <p className="line-clamp-2 text-xs text-muted-foreground">{summary.team.goal}</p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          <T>
            <Var>{summary.counts.accepted}</Var>/<Var>{summary.counts.total}</Var> accepted
          </T>
        </span>
        {summary.counts.handoff > 0 ? (
          <Badge size="sm" variant="warning">
            <T>
              <Var>{summary.counts.handoff}</Var> handoff
            </T>
          </Badge>
        ) : null}
        {summary.activeMemberCount > 0 ? (
          <Badge size="sm" variant="info">
            <T>
              <Var>{summary.activeMemberCount}</Var> working
            </T>
          </Badge>
        ) : null}
      </div>
    </button>
  );
}

export function TeamsPage() {
  const search = useSearch({ from: "/_chat/teams" });
  const navigate = useNavigate();
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();
  const connected = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  const asked = search.env === undefined ? null : EnvironmentId.make(search.env);
  const environmentId =
    asked !== null
      ? (connected.find((environment) => environment.environmentId === asked)?.environmentId ??
        null)
      : (connected.find((environment) => environment.environmentId === primaryEnvironmentId)
          ?.environmentId ??
        connected[0]?.environmentId ??
        null);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [inspectedSelection, setInspectedSelection] = useState<{
    readonly teamId: TeamId;
    readonly threadId: ThreadId;
    readonly label: string;
  } | null>(null);

  const liveTeams = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.teamsLive({ environmentId, input: {} }),
  );
  const allTeams = liveTeams.data?.teams ?? [];
  const visibleTeams =
    statusFilter === "all"
      ? allTeams
      : allTeams.filter((entry) => entry.team.status === statusFilter);
  const selectedTeamId =
    search.team !== undefined && visibleTeams.some((entry) => entry.team.id === search.team)
      ? TeamId.make(search.team)
      : (visibleTeams[0]?.team.id ?? null);

  const selectedDetail = useEnvironmentQuery(
    environmentId === null || selectedTeamId === null
      ? null
      : serverEnvironment.teamDetail({ environmentId, input: { teamId: selectedTeamId } }),
  );

  const selectTeam = (teamId: TeamId) =>
    void navigate({
      to: "/teams",
      search: {
        ...(environmentId === null ? {} : { env: environmentId }),
        team: teamId,
      },
      replace: true,
    });

  return (
    <SidebarInset
      {...workspaceAreaProps("teams", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Teams breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <WorkspaceBreadcrumbText>
                  <T>Teams</T>
                </WorkspaceBreadcrumbText>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="flex items-center gap-2">
            {connected.length > 1 && environmentId !== null ? (
              <Select
                items={connected.map((env) => ({ value: env.environmentId, label: env.label }))}
                value={environmentId}
                onValueChange={(nextEnv) => {
                  if (typeof nextEnv === "string") {
                    void navigate({ to: "/teams", search: { env: nextEnv }, replace: true });
                  }
                }}
              >
                <SelectTrigger size="xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {connected.map((env) => (
                    <SelectItem key={env.environmentId} value={env.environmentId}>
                      {env.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
            <ToggleGroup
              value={[statusFilter]}
              onValueChange={(values) => {
                const next = values[0];
                if (
                  next === "all" ||
                  next === "active" ||
                  next === "completed" ||
                  next === "cancelled"
                ) {
                  setStatusFilter(next);
                }
              }}
            >
              <Toggle value="all" size="xs">
                <T>All</T>
              </Toggle>
              <Toggle value="active" size="xs">
                <T>Active</T>
              </Toggle>
              <Toggle value="completed" size="xs">
                <T>Completed</T>
              </Toggle>
            </ToggleGroup>
            {environmentId !== null ? (
              <Button
                size="xs"
                variant="default"
                onClick={() => openTeamSetupModal({ environmentId })}
              >
                <PlusIcon />
                <T>New team</T>
              </Button>
            ) : null}
          </div>
        </WorkspacePageHeader>

        {visibleTeams.length === 0 ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <UsersIcon />
                </EmptyMedia>
                <EmptyTitle>
                  <T>No agent teams yet</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>
                    Create a team here to launch an orchestrator and coordinate hidden worktree
                    workers across a shared task graph.
                  </T>
                </EmptyDescription>
              </EmptyHeader>
              {environmentId !== null ? (
                <div className="mt-4">
                  <Button
                    size="sm"
                    variant="default"
                    onClick={() => openTeamSetupModal({ environmentId })}
                  >
                    <PlusIcon />
                    <T>New team</T>
                  </Button>
                </div>
              ) : null}
            </Empty>
          </div>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1">
            <aside className="flex w-72 shrink-0 flex-col border-r border-border/70">
              <ScrollArea className="min-h-0 flex-1">
                <div className="flex flex-col gap-2 p-3">
                  {visibleTeams.map((summary) => (
                    <TeamListItem
                      key={summary.team.id}
                      summary={summary}
                      selected={summary.team.id === selectedTeamId}
                      onSelect={() => selectTeam(summary.team.id)}
                    />
                  ))}
                </div>
              </ScrollArea>
            </aside>
            <main className="flex min-h-0 min-w-0 flex-1 flex-col">
              {environmentId !== null && selectedDetail.data !== null ? (
                <TeamDetailView
                  environmentId={environmentId}
                  detail={selectedDetail.data}
                  inspectedSelection={inspectedSelection}
                  onInspectThread={setInspectedSelection}
                />
              ) : (
                <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                  <T>Loading team...</T>
                </div>
              )}
            </main>
          </div>
        )}
      </div>
    </SidebarInset>
  );
}
