import type { TeamAcceptanceDecision, TeamRun, TeamTask } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class AcceptanceJudgeError extends Schema.TaggedError<AcceptanceJudgeError>()(
  "AcceptanceJudgeError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface AcceptanceJudgeInput {
  readonly team: TeamRun;
  readonly task: TeamTask;
  readonly requestedDecision: TeamAcceptanceDecision;
  readonly reason: string;
  readonly decidedBy: string;
}

export interface AcceptanceJudgeVerdict {
  readonly decision: TeamAcceptanceDecision;
  readonly reason: string;
  readonly judge: string;
}

export class AcceptanceJudge extends Context.Service<
  AcceptanceJudge,
  {
    readonly evaluate: (
      input: AcceptanceJudgeInput,
    ) => Effect.Effect<AcceptanceJudgeVerdict, AcceptanceJudgeError>;
  }
>()("lde/teams/AcceptanceJudge") {}

/** Default acceptance gate: honors the orchestrator or user verdict without external calls. */
export const layer = Layer.succeed(
  AcceptanceJudge,
  AcceptanceJudge.of({
    evaluate: Effect.fn("AcceptanceJudge.evaluate")((input) =>
      Effect.succeed({
        decision: input.requestedDecision,
        reason: input.reason,
        judge: input.decidedBy === "user" ? "user" : "orchestrator",
      }),
    ),
  }),
);
