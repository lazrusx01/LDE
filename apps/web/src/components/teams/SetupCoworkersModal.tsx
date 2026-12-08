import {
  type EnvironmentId,
  ProjectId,
  type RuntimeMode,
  type TeamDetail,
  type TeamMemberIsolation,
  type TeamMemberRole,
  type TeamSetupMemberDecision,
  type TeamSetupRequest,
  type TeamTargetSelection,
  TeamTaskId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg, type Msg, T, useGT, useMessages } from "gt-react";
import { BotIcon, PlusIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { ProviderModelSelector } from "./ProviderModelSelector";
import {
  extractCommandError,
  parseModelSelectionKey,
  ROLE_OPTIONS,
  RUNTIME_MODE_OPTIONS,
  targetSelectionToKey,
} from "./teamModelOptions";

interface CoworkerDraftRow {
  readonly key: string;
  readonly name: string;
  readonly role: TeamMemberRole;
  readonly taskId?: TeamTaskId | undefined;
  readonly taskTitle?: string | undefined;
  readonly isolation: TeamMemberIsolation;
  readonly runtimeMode: RuntimeMode | "inherit";
  readonly modelValue: string;
  readonly target?: TeamTargetSelection | undefined;
  readonly prompt: string;
}

export type SetupCoworkersModalProps =
  | {
      readonly mode: "approve";
      readonly environmentId: EnvironmentId;
      readonly request: TeamSetupRequest;
    }
  | {
      readonly mode: "create";
      readonly open: boolean;
      readonly onOpenChange: (open: boolean) => void;
      readonly environmentId: EnvironmentId;
      readonly initialProjectId?: ProjectId | null | undefined;
      readonly initialGoal?: string | undefined;
      readonly onCreated?: ((detail: TeamDetail) => void) | undefined;
    };

function deriveTeamTitleFromGoal(goal: string, fallback: string): string {
  const firstLine = goal.split(/\r?\n/)[0]?.trim().replace(/\s+/g, " ");
  if (!firstLine) return fallback;
  return firstLine.length > 72 ? `${firstLine.slice(0, 69)}...` : firstLine;
}

function initialApproveRows(request: TeamSetupRequest): ReadonlyArray<CoworkerDraftRow> {
  return request.members.map((member, index) => ({
    key: `proposed-${index}-${member.name}`,
    name: member.name,
    role: member.role,
    ...(member.taskId === undefined ? {} : { taskId: member.taskId }),
    ...(member.taskTitle === undefined ? {} : { taskTitle: member.taskTitle }),
    isolation: member.isolation,
    runtimeMode: "inherit",
    modelValue: targetSelectionToKey(member.target),
    target: member.target,
    prompt: member.prompt ?? "",
  }));
}

function initialCreateRows(): ReadonlyArray<CoworkerDraftRow> {
  return [
    {
      key: "coworker-1",
      name: "worker-1",
      role: "implementation",
      isolation: "worktree",
      runtimeMode: "inherit",
      modelValue: "inherit",
      target: undefined,
      prompt: "",
    },
  ];
}

interface TeamPresetDefinition {
  readonly id: string;
  readonly label: string | Msg;
  readonly members: ReadonlyArray<{
    readonly name: string;
    readonly role: TeamMemberRole;
    readonly isolation: TeamMemberIsolation;
  }>;
}

const TEAM_PRESETS: ReadonlyArray<TeamPresetDefinition> = [
  {
    id: "feature-squad",
    label: msg("Feature squad"),
    members: [
      { name: "builder", role: "implementation", isolation: "worktree" },
      { name: "reviewer", role: "review", isolation: "worktree" },
    ],
  },
  {
    id: "full-stack",
    label: msg("Full stack"),
    members: [
      { name: "backend", role: "implementation", isolation: "worktree" },
      { name: "frontend", role: "implementation", isolation: "worktree" },
      { name: "tester", role: "test", isolation: "worktree" },
    ],
  },
  {
    id: "debug-fix",
    label: msg("Debug & fix"),
    members: [
      { name: "investigator", role: "research", isolation: "shared" },
      { name: "fixer", role: "implementation", isolation: "worktree" },
    ],
  },
];

export function SetupCoworkersModal(props: SetupCoworkersModalProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const projects = useProjects()
    .filter(
      (project) => project.environmentId === props.environmentId && project.archivedAt == null,
    )
    .toSorted((left, right) => Number(right.pinnedAt != null) - Number(left.pinnedAt != null));

  const createTeam = useAtomCommand(serverEnvironment.createTeam, {
    label: "team setup create",
    reportFailure: false,
  });
  const spawnMember = useAtomCommand(serverEnvironment.spawnTeamMember, {
    label: "team setup spawn coworker",
    reportFailure: false,
  });
  const answerSetup = useAtomCommand(serverEnvironment.answerTeamSetupRequest, {
    label: "team setup answer",
    reportFailure: false,
  });

  const initialGoalText = props.mode === "create" ? (props.initialGoal ?? "") : "";
  const [projectId, setProjectId] = useState<string>(() => {
    if (props.mode === "create" && props.initialProjectId) {
      return props.initialProjectId;
    }
    return projects[0]?.id ?? "";
  });
  const [title, setTitle] = useState(() =>
    props.mode === "create" && initialGoalText.trim().length > 0
      ? deriveTeamTitleFromGoal(initialGoalText, "")
      : "",
  );
  const [goal, setGoal] = useState(initialGoalText);
  const [startOrchestrator, setStartOrchestrator] = useState(true);
  const [orchestratorModelValue, setOrchestratorModelValue] = useState("inherit");
  const [orchestratorTarget, setOrchestratorTarget] = useState<TeamTargetSelection | undefined>(
    undefined,
  );
  const [coworkers, setCoworkers] = useState<ReadonlyArray<CoworkerDraftRow>>(() =>
    props.mode === "approve" ? initialApproveRows(props.request) : initialCreateRows(),
  );
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const effectiveProjectId =
    projects.some((project) => project.id === projectId) && projectId.length > 0
      ? projectId
      : (projects[0]?.id ?? "");

  const projectItems = projects.map((project) => ({
    value: project.id,
    label: project.title,
  }));
  const roleItems = ROLE_OPTIONS.map((role) => ({
    value: role,
    label: role.charAt(0).toUpperCase() + role.slice(1),
  }));
  const isolationItems = [
    { value: "worktree", label: gt`Isolated worktree` },
    { value: "shared", label: gt`Shared checkout` },
  ];
  const permissionItems = [
    { value: "inherit", label: gt`Inherit from parent` },
    ...RUNTIME_MODE_OPTIONS.map((mode) => ({
      value: mode,
      label: mode,
    })),
  ];

  const applyPreset = (preset: TeamPresetDefinition) => {
    const stamp = Date.now();
    setCoworkers(
      preset.members.map((member, index) => ({
        key: `${preset.id}-${stamp}-${index}`,
        name: member.name,
        role: member.role,
        isolation: member.isolation,
        runtimeMode: "inherit",
        modelValue: "inherit",
        target: undefined,
        prompt: "",
      })),
    );
  };

  const addCoworkerRow = () => {
    setCoworkers((current) => [
      ...current,
      {
        key: `coworker-${Date.now()}-${current.length + 1}`,
        name: `worker-${current.length + 1}`,
        role: "implementation",
        isolation: "worktree",
        runtimeMode: "inherit",
        modelValue: "inherit",
        target: undefined,
        prompt: "",
      },
    ]);
  };

  const updateCoworkerRow = (index: number, patch: Partial<CoworkerDraftRow>) => {
    setCoworkers((current) =>
      current.map((row, idx) => (idx === index ? { ...row, ...patch } : row)),
    );
  };

  const removeCoworkerRow = (index: number) => {
    setCoworkers((current) => current.filter((_, idx) => idx !== index));
  };

  const toDecisionMembers = (): ReadonlyArray<TeamSetupMemberDecision> | null => {
    const cleaned: Array<TeamSetupMemberDecision> = [];
    const seenNames = new Set<string>();
    for (const row of coworkers) {
      const name = row.name.trim();
      if (name.length === 0) {
        setErrorMessage(gt`Every coworker needs a name.`);
        return null;
      }
      if (seenNames.has(name)) {
        setErrorMessage(gt`Duplicate coworker name: ${{ name }}`);
        return null;
      }
      seenNames.add(name);
      const target =
        row.target ??
        (() => {
          const parsed = parseModelSelectionKey(row.modelValue);
          return parsed === null
            ? undefined
            : { providerInstanceId: parsed.instanceId as never, model: parsed.model };
        })();
      cleaned.push({
        name,
        role: row.role,
        ...(row.taskId === undefined ? {} : { taskId: row.taskId }),
        ...(row.prompt.trim().length === 0 ? {} : { prompt: row.prompt.trim() }),
        isolation: row.isolation,
        ...(row.runtimeMode === "inherit" ? {} : { runtimeMode: row.runtimeMode }),
        ...(target === undefined ? {} : { target }),
      });
    }
    return cleaned;
  };

  const handleReject = async () => {
    if (busy || props.mode !== "approve") return;
    setBusy(true);
    setErrorMessage(null);
    const result = await answerSetup({
      environmentId: props.environmentId,
      input: {
        requestId: props.request.requestId,
        decision: "reject",
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorMessage(extractCommandError(result.cause));
    }
  };

  const handleApprove = async () => {
    if (busy || props.mode !== "approve") return;
    const members = toDecisionMembers();
    if (members === null || members.length === 0) {
      if (members !== null && members.length === 0) {
        setErrorMessage(gt`Keep at least one coworker or cancel this setup.`);
      }
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    const result = await answerSetup({
      environmentId: props.environmentId,
      input: {
        requestId: props.request.requestId,
        decision: "approve",
        members,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorMessage(extractCommandError(result.cause));
    }
  };

  const handleCreateSubmit = async () => {
    if (busy || props.mode !== "create") return;
    const trimmedGoal = goal.trim();
    const trimmedTitle = title.trim() || deriveTeamTitleFromGoal(trimmedGoal, gt`Agent team`);
    if (!effectiveProjectId || trimmedGoal.length === 0) {
      setErrorMessage(gt`Select a project and describe the team goal.`);
      return;
    }
    const members = toDecisionMembers();
    if (members === null) return;

    setBusy(true);
    setErrorMessage(null);
    const createResult = await createTeam({
      environmentId: props.environmentId,
      input: {
        projectId: ProjectId.make(effectiveProjectId),
        title: trimmedTitle,
        goal: trimmedGoal,
        startOrchestrator,
        ...(orchestratorTarget === undefined ? {} : { target: orchestratorTarget }),
      },
    });
    if (createResult._tag === "Failure") {
      setBusy(false);
      setErrorMessage(extractCommandError(createResult.cause));
      return;
    }

    let latestDetail = createResult.value;
    for (const member of members) {
      const spawnResult = await spawnMember({
        environmentId: props.environmentId,
        input: {
          teamId: createResult.value.team.id,
          name: member.name,
          role: member.role,
          isolation: member.isolation,
          ...(member.runtimeMode === undefined ? {} : { runtimeMode: member.runtimeMode }),
          ...(member.prompt === undefined ? {} : { prompt: member.prompt }),
          ...(member.target === undefined ? {} : { target: member.target }),
        },
      });
      if (spawnResult._tag === "Failure") {
        setBusy(false);
        setErrorMessage(extractCommandError(spawnResult.cause));
        return;
      }
      latestDetail = spawnResult.value;
    }

    setBusy(false);
    props.onOpenChange(false);
    props.onCreated?.(latestDetail);
    void navigate({
      to: "/teams",
      search: {
        env: props.environmentId,
        team: latestDetail.team.id,
      },
    });
  };

  const isApprove = props.mode === "approve";
  const dialogOpen = isApprove ? true : props.open;

  return (
    <Dialog
      open={dialogOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          if (isApprove) {
            void handleReject();
          } else {
            props.onOpenChange(false);
          }
        } else if (!isApprove) {
          props.onOpenChange(true);
        }
      }}
    >
      <DialogPopup size="wide">
        <DialogHeader>
          <DialogTitle>
            {isApprove ? <T>Setup coworkers</T> : <T>Setup team & coworkers</T>}
          </DialogTitle>
          <DialogDescription>
            {isApprove
              ? gt`Choose the provider, model, workspace isolation, and prompt for each coworker before starting work on ${{ team: props.request.teamTitle }}.`
              : gt`Configure your parent orchestrator and pick each coworker's provider/account, model, worktree isolation, and focus.`}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-4">
            {!isApprove ? (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {projects.length === 0 ? (
                    <p className="text-xs text-destructive">
                      <T>Add a project first before creating a team.</T>
                    </p>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-medium text-foreground">
                        <T>Project</T>
                      </label>
                      <Select
                        items={projectItems}
                        value={effectiveProjectId}
                        onValueChange={(next) => {
                          if (typeof next === "string") setProjectId(next);
                        }}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue placeholder={gt`Select project`} />
                        </SelectTrigger>
                        <SelectPopup>
                          {projects.map((project) => (
                            <SelectItem key={project.id} value={project.id}>
                              {project.title}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  )}

                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground">
                      <T>Team title (optional)</T>
                    </label>
                    <Input
                      size="sm"
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                      placeholder={gt`Defaults from your goal`}
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-foreground">
                    <T>Goal / prompt</T>
                  </label>
                  <Textarea
                    size="sm"
                    rows={3}
                    value={goal}
                    onChange={(event) => setGoal(event.target.value)}
                    placeholder={gt`Describe what the team should build, split, and verify...`}
                  />
                </div>

                <div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-card p-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <BotIcon className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground">
                          <T>Run parent orchestrator</T>
                        </div>
                        <div className="text-2xs text-muted-foreground">
                          <T>
                            Coordinates coworkers, reviews handoffs, and keeps worker threads
                            hidden.
                          </T>
                        </div>
                      </div>
                    </div>
                    <Switch
                      checked={startOrchestrator}
                      onCheckedChange={setStartOrchestrator}
                      size="sm"
                    />
                  </div>
                  {startOrchestrator ? (
                    <ProviderModelSelector
                      environmentId={props.environmentId}
                      value={orchestratorModelValue}
                      inheritLabel={gt`Project default`}
                      size="sm"
                      layout="row"
                      onChange={(nextValue, target) => {
                        setOrchestratorModelValue(nextValue);
                        setOrchestratorTarget(target);
                      }}
                    />
                  ) : null}
                </div>
              </>
            ) : null}

            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <UsersIcon className="size-3.5 text-muted-foreground" />
                  <T>Coworkers</T>
                  <Badge variant="secondary" size="sm">
                    {coworkers.length}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {!isApprove
                    ? TEAM_PRESETS.map((preset) => (
                        <Button
                          key={preset.id}
                          size="xs"
                          variant="ghost"
                          onClick={() => applyPreset(preset)}
                          disabled={busy}
                        >
                          {m(preset.label)}
                        </Button>
                      ))
                    : null}
                  <Button size="xs" variant="outline" onClick={addCoworkerRow} disabled={busy}>
                    <PlusIcon />
                    <T>Add coworker</T>
                  </Button>
                </div>
              </div>

              {coworkers.length === 0 ? (
                <p className="rounded-md border border-dashed border-border/70 px-3 py-2 text-xs text-muted-foreground">
                  <T>No upfront coworkers. The orchestrator will propose coworkers when needed.</T>
                </p>
              ) : (
                coworkers.map((row, index) => (
                  <div
                    key={row.key}
                    className="flex flex-col gap-3 rounded-lg border border-border/70 bg-card/70 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="min-w-44 flex-1">
                        <Input
                          size="sm"
                          value={row.name}
                          onChange={(event) =>
                            updateCoworkerRow(index, { name: event.target.value })
                          }
                          placeholder={gt`Coworker name`}
                        />
                      </div>
                      <div className="w-40">
                        <Select
                          items={roleItems}
                          value={row.role}
                          onValueChange={(next) => {
                            if (
                              next === "implementation" ||
                              next === "research" ||
                              next === "review" ||
                              next === "design" ||
                              next === "test" ||
                              next === "general"
                            ) {
                              updateCoworkerRow(index, { role: next });
                            }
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
                      </div>
                      {row.taskId ? (
                        <Badge variant="secondary" size="sm">
                          {row.taskTitle ?? row.taskId}
                        </Badge>
                      ) : null}
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => removeCoworkerRow(index)}
                        aria-label={gt`Remove coworker`}
                      >
                        <Trash2Icon />
                      </Button>
                    </div>

                    <ProviderModelSelector
                      environmentId={props.environmentId}
                      value={row.modelValue}
                      inheritLabel={gt`Project / team default`}
                      size="sm"
                      layout="row"
                      disabled={busy}
                      onChange={(nextValue, target) =>
                        updateCoworkerRow(index, { modelValue: nextValue, target })
                      }
                    />

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="flex flex-col gap-1">
                        <span className="text-2xs text-muted-foreground">
                          <T>Workspace</T>
                        </span>
                        <Select
                          items={isolationItems}
                          value={row.isolation}
                          onValueChange={(next) => {
                            if (next === "worktree" || next === "shared") {
                              updateCoworkerRow(index, { isolation: next });
                            }
                          }}
                        >
                          <SelectTrigger size="sm">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectPopup>
                            {isolationItems.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>

                      <div className="flex flex-col gap-1">
                        <span className="text-2xs text-muted-foreground">
                          <T>Permissions</T>
                        </span>
                        <Select
                          items={permissionItems}
                          value={row.runtimeMode}
                          onValueChange={(next) => {
                            if (
                              next === "inherit" ||
                              next === "full-access" ||
                              next === "auto" ||
                              next === "auto-accept-edits" ||
                              next === "approval-required"
                            ) {
                              updateCoworkerRow(index, { runtimeMode: next });
                            }
                          }}
                        >
                          <SelectTrigger size="sm">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectPopup>
                            {permissionItems.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                    </div>

                    <div className="flex flex-col gap-1">
                      <span className="text-2xs text-muted-foreground">
                        <T>Instructions / focus (optional)</T>
                      </span>
                      <Textarea
                        size="sm"
                        rows={2}
                        value={row.prompt}
                        onChange={(event) =>
                          updateCoworkerRow(index, { prompt: event.target.value })
                        }
                        placeholder={gt`Specific scope, files, or goals for this coworker...`}
                      />
                    </div>
                  </div>
                ))
              )}
            </div>

            {errorMessage !== null ? (
              <p className="text-xs text-destructive" role="alert">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              if (isApprove) {
                void handleReject();
              } else {
                props.onOpenChange(false);
              }
            }}
          >
            <T>Cancel</T>
          </Button>
          {isApprove ? (
            <Button
              size="sm"
              variant="default"
              disabled={busy}
              onClick={() => void handleApprove()}
            >
              <UsersIcon />
              <T>Launch coworkers</T>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="default"
              disabled={busy || projects.length === 0}
              onClick={() => void handleCreateSubmit()}
            >
              <PlusIcon />
              <T>Create team & launch</T>
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
