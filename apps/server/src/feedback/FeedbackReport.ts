import { AgentFeedbackKind, AgentFeedbackTrace } from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Code points, as the scrubber caps them, so a valid input stays a valid report after redaction.
const FeedbackText = Schema.String.check(Schema.isMaxCodePoints(300));

/** Turns the outline of a requested report covers at least. */
export const FEEDBACK_TRACE_TURNS = 5;

const reportFields = {
  kind: AgentFeedbackKind,
  subject: Schema.String.annotate({ description: "LDE tool name, `lde` command, or `general`." }),
  expected: FeedbackText,
  actual: FeedbackText,
  workaround: FeedbackText.annotate({ description: "What you did instead, or empty." }),
  // Annotate before the default: an annotation after it never reaches the JSON schema.
  userRequested: Schema.Boolean.annotate({ description: "The user asked for this report." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
};

export const FeedbackInput = Schema.Struct({
  ...reportFields,
  turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How many recent turns, counting this one, the problem spans.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});

export const FeedbackTrace = AgentFeedbackTrace;
export type FeedbackTrace = AgentFeedbackTrace;

const storedFields = {
  id: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  source: Schema.Literals(["mcp", "cli"]),
  sent: Schema.Boolean,
};

export const FeedbackReport = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace),
});

/** What `lde_feedback` answers: the report, with only the size of what its trace attached. */
export const FeedbackSubmitResult = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace.mapFields(Struct.omit(["entries"]))),
});

export const FEEDBACK_AWAITING_APPROVAL_NOTE =
  "The user sees this report in a card and chooses there whether to send it and whether to include the conversation. Nothing is sent until they do, and you will not learn their choice. Do not wait for it or send it another way. Call again only if the user asks to change it; that shows a new card.";

/** What `lde_feedback` answers for a requested report: shown to the user, not yet sent. */
export const FeedbackAwaitingApproval = Schema.Struct({
  status: Schema.Literal("awaiting_approval"),
  note: Schema.String,
});
export type FeedbackAwaitingApproval = typeof FeedbackAwaitingApproval.Type;

export const FEEDBACK_OFF_MESSAGE =
  "Agent feedback is off. Turn it on in LDE under Settings > Labs, then try again.";

export class FeedbackOffError extends Schema.TaggedError<FeedbackOffError>()(
  "FeedbackOffError",
  {},
) {
  override get message() {
    return FEEDBACK_OFF_MESSAGE;
  }
}

export type FeedbackSource = "mcp" | "cli";

// Requested reports count when their card is shown, unprompted ones when stored.
export const MAX_REPORTS_PER_TURN = 3;
// Reports from no turn, such as `lde feedback`, have no turn to count in.
export const MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR = 10;

// One machine sends a problem (a subject and the failed call it follows) once in this long, so a
// day's reports of a problem count machines. Repeats are kept here and not sent.
export const REPEAT_REPORT_WINDOW_HOURS = 24;

export class FeedbackLimitError extends Schema.TaggedError<FeedbackLimitError>()(
  "FeedbackLimitError",
  { scope: Schema.Literals(["turn", "hour", "cards"]) },
) {
  override get message() {
    switch (this.scope) {
      case "turn":
        return `This turn already sent ${MAX_REPORTS_PER_TURN} agent feedback reports; nothing was sent.`;
      case "cards":
        return `This turn already showed the user ${MAX_REPORTS_PER_TURN} agent feedback reports to approve; nothing was shown.`;
      case "hour":
        return `This machine already sent ${MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR} agent feedback reports outside a turn in the last hour; nothing was sent.`;
    }
  }
}

export class FeedbackNotRequestedError extends Schema.TaggedError<FeedbackNotRequestedError>()(
  "FeedbackNotRequestedError",
  { source: Schema.Literals(["mcp", "cli"]) },
) {
  override get message() {
    return this.source === "cli"
      ? "Agent feedback is set to When I ask: ask your agent in a thread to send it, so you can approve what is sent."
      : "Agent feedback is set to When I ask: send a report only when the user asks for one.";
  }
}

export class FeedbackStorageError extends Schema.TaggedError<FeedbackStorageError>()(
  "FeedbackStorageError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not save agent feedback.";
  }
}

/** The MCP client label `lde feedback` signs in with, so its reports count as `cli`. */
export const FEEDBACK_CLI_CLIENT_LABEL = "lde feedback cli";

/** Listed `t3` command paths a report may name. */
const T3_CLI_COMMANDS: ReadonlyArray<string> = [
  "lde",
  "lde help",
  "lde serve",
  "lde app",
  "lde pair",
  "lde auth",
  "lde auth connect-device",
  "lde auth connect-device approve",
  "lde auth connect-device list",
  "lde auth connect-device revoke",
  "lde auth pairing",
  "lde auth pairing create",
  "lde auth pairing list",
  "lde auth pairing revoke",
  "lde auth session",
  "lde auth session issue",
  "lde auth session list",
  "lde auth session revoke",
  "lde environment",
  "lde environment name",
  "lde environment link",
  "lde environment list",
  "lde environment unlink",
  "lde browser",
  "lde browser setup",
  "lde project",
  "lde project add",
  "lde project remove",
  "lde project rename",
  "lde thread",
  "lde thread list",
  "lde thread start",
  "lde thread send",
  "lde thread show",
  "lde feedback",
  "lde feedback list",
  "lde workflow",
  "lde workflow start",
  "lde workflow list",
  "lde workflow show",
  "lde workflow resume",
  "lde workflow cancel",
  "lde workflow signal",
  "lde workflow withdraw",
  "lde workflow questions",
  "lde workflow hooks",
  "lde workflow store",
  "lde workflow store list",
  "lde workflow store set",
  "lde workflow store delete",
  "lde up",
  "lde status",
  "lde service",
  "lde service install",
  "lde service restart",
  "lde service uninstall",
  "lde service status",
  "lde service protect",
  "lde update",
  "lde install",
  "lde uninstall",
  "lde theme",
  "lde theme set",
  "lde theme clear",
  "lde theme show",
  "lde trace",
  "lde trace summary",
  "lde doctor",
  "lde policy",
  "lde policy show",
  "lde policy check",
  "lde policy templates",
  "lde policy settings",
  "lde triage",
  "lde connect",
  "lde connect link",
  "lde connect login",
  "lde connect logout",
  "lde connect publish",
  "lde connect request",
  "lde connect request status",
  "lde connect request cancel",
  "lde connect status",
  "lde connect unlink",
];

export type FeedbackInput = typeof FeedbackInput.Type;
export type FeedbackReport = typeof FeedbackReport.Type;

// The shared resolver knows the presented tools; the prefix covers the rest, such as these.
// Codex also registers `lde-direct` for tools it keeps out of Code Mode. Keep legacy `t3-code` aliases.
const T3_PREFIX =
  /^(?:mcp__(?:lde|t3[-_]?code)(?:[-_]direct)?__|(?:lde|t3[-_]?code)(?:[-_]direct)?[.:/])/iu;

/** The bare name of a registered LDE tool however a provider prefixed it, else undefined. */
export const resolveT3ToolName = (name: string, toolNames: ReadonlyArray<string>) => {
  const rawTool = resolveT3McpToolId(name) ?? name.replace(T3_PREFIX, "");
  const tool =
    rawTool.startsWith("t3_") && !toolNames.includes(rawTool) ? `lde_${rawTool.slice(3)}` : rawTool;
  if (toolNames.includes(tool)) return tool;
  // OpenCode 2 prefixes tools with `lde-<thread>_` (or legacy `t3-code-<thread>_`): the longest name wins.
  if (!/^(?:lde|t3-code)-/iu.test(name)) return undefined;
  return toolNames
    .filter((candidate) => {
      const legacy = candidate.startsWith("lde_") ? `t3_${candidate.slice(4)}` : candidate;
      return name.endsWith(`_${candidate}`) || name.endsWith(`_${legacy}`);
    })
    .toSorted((a, b) => b.length - a.length)[0];
};

/**
 * The stored subject: a T3 tool, a `t3` command, or `general` for anything else. An agent names
 * what it had trouble with, such as a bundled CLI; refusing that loses the report, and storing it
 * would send its free text.
 */
export const resolveFeedbackSubject = (value: string, toolNames: ReadonlyArray<string>) => {
  const subject = value.trim();
  if (T3_CLI_COMMANDS.includes(subject)) return subject;
  return resolveT3ToolName(subject, toolNames) ?? "general";
};
