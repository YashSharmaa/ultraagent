/**
 * One recipe run, end to end (workspace round, HX-F; decisions HX81 to HX84): checked against their
 * yes, claimed by its key, run in a machine of its own with no model, what it made taken through
 * our checks and kept, finished on its row, and put on the record: a `compute.job` span with codes
 * only, and the machine's own `compute` ledger row from the gated port. Every caller (an
 * automation's read step, a [Run now], a routine's worker, a turn's "run my statement check") comes
 * through here, so a recipe never runs code their yes did not see, and a window's run happens once.
 *
 * Nothing it says comes from the machine but numbers: its line is code's words from the figures
 * that stood, and a money figure our own count did not confirm is held back and said to be (HX20).
 */
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { recipeWords } from "@core/compute/copy";
import type { RecipeCopy } from "@core/compute/copy";
import { figuresLine } from "@core/compute/recipes";
import type { RecipeRunFailure, RecipeSpec } from "@core/compute/recipes";
import { defaultMachineLimits } from "@core/ports/compute";
import type { ComputePort, MachineLimits } from "@core/ports/compute";
import type { Ctl } from "@core/ports/common";
import type { ComputeErrorTag } from "@core/ports/telemetry";
import { db } from "@db";
import {
  claimRecipeRun,
  finishRecipeRun,
  recipeById,
  recipeDigest,
  recipeMadeRows,
  recipeRunForgotten,
  recipeRunsOf,
} from "@db/services/code-recipes";
import type { Recipe, RecipeMade, RecipeRun } from "@db/services/code-recipes";
import {
  currentTrace,
  newTraceId,
  traceSpan,
  withTrace,
} from "@agent/lib/messaging/trace";
import { endMadeFiles } from "./job-files";
import { bringForRecipe } from "./recipe-connector";
import { recipeBringer } from "./recipe-inputs";
import type { ConnectorBring } from "./recipe-inputs";
import { openRecipeMachine } from "./recipe-machine";
import { codeMachineTemplate } from "./template";
import { keepRecipeOutputs } from "./recipe-outputs";
import { runRecipeIn } from "./recipe-run";

export type RecipeRunTrigger = RecipeRun["trigger"];

/** Why a run did not start or finish, from closed lists only. */
export type RecipeRunStop =
  | RecipeRunFailure
  /** The recipe is gone, ended, or not in this conversation. */
  | "gone"
  /** Paused by them: only their own [Run now] runs it. */
  | "paused"
  /** Its code or spec is not what their yes was given to (S-ACT-2). */
  | "not_granted"
  /** Code jobs are off in this market. */
  | "off"
  /** Another replica is running this key now. */
  | "busy"
  /** Every machine is taken: its window tries again. */
  | "queued";

export type RecipeRunOutcome =
  | {
      readonly outcome: "done";
      readonly recipe: Recipe;
      readonly runId: string;
      readonly figures: Readonly<Record<string, number>>;
      readonly held: readonly string[];
      readonly made: readonly RecipeMade[];
      /** Code's words from the figures that stood, or empty when it tells no figure. */
      readonly line: string;
    }
  | {
      readonly outcome: "stopped";
      readonly recipe?: Recipe | undefined;
      readonly runId?: string | undefined;
      readonly stop: RecipeRunStop;
      readonly line: string;
    };

/** What a recipe's machine is: the code agent's template and the caps for this market. */
export interface RecipeMachineSpec {
  readonly compute: ComputePort;
  readonly template: string;
  readonly limits: MachineLimits;
}

/**
 * The machine a recipe runs on, for a market: the gated port the stack holds, and the code
 * agent's own template and caps (one image for both, HX-C). Undefined until the composition
 * names a template, and then a run stops as `runner_unavailable`, said.
 */
export type RecipeMachineOf = (market: string) => RecipeMachineSpec | undefined;

const whyOf: Readonly<Record<RecipeRunStop, keyof RecipeCopy>> = {
  runner_unavailable: "whyRunnerUnavailable",
  queued: "whyRunnerUnavailable",
  busy: "whyRunnerUnavailable",
  input_missing: "whyInputMissing",
  input_refused: "whyInputRefused",
  timeout: "whyTimeout",
  exit_nonzero: "whyExitNonzero",
  no_results: "whyNoResults",
  bad_results: "whyBadResults",
  figure_missing: "whyFigureMissing",
  made_missing: "whyMadeMissing",
  made_refused: "whyMadeRefused",
  page_refused: "whyPageRefused",
  unexpected: "whyUnexpected",
  gone: "whyUnexpected",
  paused: "whyUnexpected",
  not_granted: "whyUnexpected",
  off: "whyRunnerUnavailable",
};

/** A stop's tag on the span, from the closed list (6.4): never a name the run's own code made up. */
function errorTagOf(stop: RecipeRunStop): ComputeErrorTag {
  switch (stop) {
    case "timeout":
    case "exit_nonzero":
    case "runner_unavailable":
      return stop;
    case "queued":
    case "busy":
    case "off":
      return "admission_refused";
    default:
      return "unexpected";
  }
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, key: string) => values[key] ?? whole
  );
}

/**
 * A stopped run's line, in their words, never the run's own. A CSV the formula check refused names
 * the file by its title from the recipe their yes saw (B2S1): a recipe kept before the check has
 * no code job to write the file another way, so they are told which one and why.
 */
export function stoppedLine(
  name: string,
  stop: RecipeRunStop,
  copy = recipeWords(),
  refused?: { readonly title: string }
) {
  const why =
    stop === "made_refused" && refused !== undefined
      ? fill(copy.whyMadeCsvRefused, { file: refused.title })
      : copy[whyOf[stop]];
  return fill(copy.failed, { name, why });
}

/** A finished run's line: its figures that stood, and those our count held back. */
export function ranLine(input: {
  readonly spec: RecipeSpec;
  readonly figures: Readonly<Record<string, number>>;
  readonly held: readonly string[];
  readonly made: number;
  readonly copy?: RecipeCopy | undefined;
}) {
  const copy = input.copy ?? recipeWords();
  const said = figuresLine(input.spec, input.figures);
  const heldLabels = input.spec.figures
    .filter((figure) => input.held.includes(figure.name))
    .map((figure) => figure.label);
  const head =
    said !== ""
      ? fill(copy.ran, { name: input.spec.name, figures: said })
      : input.made > 0
        ? fill(copy.ranMade, { name: input.spec.name })
        : fill(copy.ranNoFigures, { name: input.spec.name });
  return heldLabels.length === 0
    ? head
    : `${head}${head.endsWith(".") ? "" : "."} I couldn't confirm ${heldLabels.join(" and ")} with a second count of my own, so I've left ${heldLabels.length === 1 ? "it" : "them"} out.`;
}

/** The page the last finished run kept, to draw again in place. */
async function lastPageOf(recipeId: string) {
  const runs = await recipeRunsOf(db, { recipeId, limit: 5 });
  for (const run of runs) {
    const page = run.made.find((each) => each.kind === "page");
    if (page) return page.id;
  }
  return undefined;
}

/** A run's own lease: its wall time, and two minutes to bring in, keep and finish. */
function leaseOf(spec: RecipeSpec) {
  return (spec.wallSeconds + 120) * 1000;
}

/**
 * Runs a recipe once under `runKey`. A key that already finished hands back what it came to, so a
 * window's run, a retried tap and a replayed step each run it once.
 */
export async function runRecipeOnce(input: {
  readonly recipeId: string;
  /** The conversation asking: a recipe runs only in its own. */
  readonly conversationId: string;
  readonly runKey: string;
  readonly trigger: RecipeRunTrigger;
  readonly now: number;
  /** Their own [Run now] may run a paused one; nothing else does. */
  readonly evenPaused?: boolean | undefined;
  readonly machineOf: RecipeMachineOf;
  readonly connector?: ConnectorBring | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<RecipeRunOutcome> {
  const recipe = await recipeById(db, {
    id: input.recipeId,
    conversationId: input.conversationId,
  });
  const name = recipe?.name ?? "That recipe";
  const stopped = (stop: RecipeRunStop, runId?: string): RecipeRunOutcome => ({
    outcome: "stopped",
    recipe,
    runId,
    stop,
    line: stoppedLine(name, stop),
  });
  if (!recipe || (recipe.status !== "active" && recipe.status !== "paused")) {
    return stopped("gone");
  }
  if (recipe.status === "paused" && input.evenPaused !== true)
    return stopped("paused");
  // A run needs the code their yes was given to: the hash of what is kept now, and of the spec and
  // files as they read now, both equal to the one they agreed to.
  const digest = recipeDigest(recipe.spec, recipe.files);
  if (recipe.grantedDigest !== digest || recipe.digest !== digest) {
    return stopped("not_granted");
  }
  const { plane } = await productionComposition.source.effective();
  if (ownEntry(plane.markets, recipe.market)?.features.codeExecution !== true) {
    return stopped("off");
  }
  const claim = await claimRecipeRun(db, {
    recipeId: recipe.id,
    conversationId: recipe.conversationId,
    runKey: input.runKey,
    trigger: input.trigger,
    digest,
    now: input.now,
    leaseMs: leaseOf(recipe.spec),
  });
  if (claim.outcome === "busy") return stopped("busy");
  if (claim.outcome === "finished") return outcomeOfFinished(recipe, claim.run);
  const started = Date.now();
  const trace = currentTrace() ?? { traceId: newTraceId() };
  return withTrace(trace, async () => {
    const result = await runClaimed({
      recipe,
      runId: claim.run.id,
      token: claim.token,
      runKey: input.runKey,
      machineOf: input.machineOf,
      // Stripe's payouts, as a code job brings them, where no caller named another (9B, MO13).
      connector: input.connector ?? bringForRecipe,
      plane,
      signal: input.signal,
      trigger: input.trigger,
    });
    traceSpan("compute.job", {
      startedAt: started,
      outcome: result.outcome === "done" ? "ok" : "failed",
      errorTag: result.outcome === "done" ? undefined : errorTagOf(result.stop),
      attributes: {
        market: recipe.market,
        trigger: input.trigger,
        step_kind: "recipe",
        outcome: result.outcome === "done" ? "ok" : result.stop,
      },
    });
    return result;
  });
}

/** What a run that already finished came to, from its row, in the same shape as a fresh one. */
function outcomeOfFinished(recipe: Recipe, run: RecipeRun): RecipeRunOutcome {
  if (run.status === "done") {
    const held = recipe.spec.figures
      .map((figure) => figure.name)
      .filter((each) => run.figures[each] === undefined);
    return {
      outcome: "done",
      recipe,
      runId: run.id,
      figures: run.figures,
      held,
      made: run.made,
      line: ranLine({
        spec: recipe.spec,
        figures: run.figures,
        held,
        made: run.made.length,
      }),
    };
  }
  const stop = run.failure ?? "unexpected";
  return {
    outcome: "stopped",
    recipe,
    runId: run.id,
    stop,
    line: stoppedLine(recipe.name, stop),
  };
}

async function runClaimed(input: {
  readonly recipe: Recipe;
  readonly runId: string;
  readonly token: string;
  readonly runKey: string;
  readonly machineOf: RecipeMachineOf;
  readonly connector?: ConnectorBring | undefined;
  readonly plane: Awaited<
    ReturnType<typeof productionComposition.source.effective>
  >["plane"];
  readonly signal?: AbortSignal | undefined;
  readonly trigger: RecipeRunTrigger;
}): Promise<RecipeRunOutcome> {
  const { recipe } = input;
  const now = Date.now();
  const finish = async (
    outcome: Parameters<typeof finishRecipeRun>[1]["outcome"]
  ) => {
    await finishRecipeRun(db, {
      runId: input.runId,
      token: input.token,
      outcome,
      now: Date.now(),
    }).catch(() => undefined);
  };
  const stop = async (
    failure: RecipeRunFailure,
    refused?: { readonly title: string }
  ): Promise<RecipeRunOutcome> => {
    await finish({ status: "failed", failure });
    return {
      outcome: "stopped",
      recipe,
      runId: input.runId,
      stop: failure,
      line: stoppedLine(recipe.name, failure, undefined, refused),
    };
  };
  const spec = input.machineOf(recipe.market);
  if (spec === undefined) return stop("runner_unavailable");
  const ctl: Ctl = {
    market: recipe.market,
    signal: AbortSignal.any([
      AbortSignal.timeout(leaseOf(recipe.spec)),
      ...(input.signal ? [input.signal] : []),
    ]),
    correlationHash: recipe.subjectHash,
    trace: currentTrace(),
  };
  const opened = await openRecipeMachine({
    compute: spec.compute,
    template: spec.template,
    // A recipe's machine lives as long as its run, and a little over: never the code agent's hours.
    limits: {
      ...spec.limits,
      wallMs: Math.min(spec.limits.wallMs, leaseOf(recipe.spec)),
      idleMs: Math.min(spec.limits.idleMs, 120_000),
    },
    runKey: input.runKey,
    ctl,
    // Only a run someone asked for now is interactive; an automation's, a chain's or a routine's
    // waits behind theirs on a full runner (F75, SR17).
    rank: input.trigger === "manual" ? "interactive" : "scheduled",
  });
  if (opened.outcome !== "open") return stop("runner_unavailable");
  const stack = productionComposition.stackFor(recipe.market);
  try {
    const ran = await runRecipeIn({
      machine: opened.machine,
      spec: recipe.spec,
      files: recipe.files,
      bring: recipeBringer({
        runId: input.runId,
        conversationId: recipe.conversationId,
        store: stack.blob,
        ctl,
        now,
        connector: input.connector,
      }),
      signal: ctl.signal,
    });
    if (ran.outcome === "failed") return await stop(ran.failure);
    const kept = await keepRecipeOutputs({
      stack,
      ctl,
      plane: input.plane,
      conversationId: recipe.conversationId,
      userId: recipe.userId,
      market: recipe.market,
      made: ran.made,
      page: ran.page,
      lastPageId: recipe.spec.page ? await lastPageOf(recipe.id) : undefined,
      now,
    });
    if (!kept.ok) return await stop(kept.failure, kept.refused);
    await finish({ status: "done", figures: ran.figures, made: kept.made });
    // A forget of a file this run read ended it while it ran (SF24): what it made goes, unsent.
    if (await recipeRunForgotten(db, input.runId).catch(() => false)) {
      await endMadeFiles({
        rows: await recipeMadeRows(db, {
          conversationId: recipe.conversationId,
          ids: kept.made.map(({ id }) => id),
          now: Date.now(),
        }),
        stack,
        ctl,
        held: false,
      });
      return {
        outcome: "stopped",
        recipe,
        runId: input.runId,
        stop: "input_missing",
        line: stoppedLine(recipe.name, "input_missing"),
      };
    }
    return {
      outcome: "done",
      recipe,
      runId: input.runId,
      figures: ran.figures,
      held: ran.held,
      made: kept.made,
      line: ranLine({
        spec: recipe.spec,
        figures: ran.figures,
        held: ran.held,
        made: kept.made.length,
      }),
    };
  } finally {
    // Single claim: the machine goes with the run, whatever it came to (HX22).
    await opened.close();
  }
}

/**
 * The compute port the stack holds, with the code agent's template and caps, once the composition
 * names them. `template` comes from where the code agent's own machine reads it (HX-A, HX-C).
 */
export function recipeMachineFrom(input: {
  readonly template: (market: string) => string | undefined;
  readonly limits?: ((market: string) => MachineLimits | undefined) | undefined;
}): RecipeMachineOf {
  return (market) => {
    const template = input.template(market);
    if (template === undefined) return undefined;
    return {
      compute: productionComposition.stackFor(market).compute,
      template,
      limits: input.limits?.(market) ?? defaultMachineLimits,
    };
  };
}

/**
 * The machine every recipe runs on: the stack's gated compute port, with the code agent's own
 * image (`agent/lib/compute/template.ts`). A runner that does not hold it refuses the machine, and
 * a run stops as `runner_unavailable` and says so: no recipe ever runs anywhere but a machine of
 * the compute port.
 */
export const recipeMachine: RecipeMachineOf = recipeMachineFrom({
  template: () => {
    try {
      return codeMachineTemplate();
    } catch {
      // A COMPUTE_TEMPLATE that names no pinned image is no machine at all.
      return undefined;
    }
  },
});
