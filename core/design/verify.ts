/**
 * Adapted from Impeccable (Apache-2.0), changed for documents and pages: the finish reviewer's
 * disposition and limits (skill-v4.9.1, pbakaus/impeccable, Copyright 2025 Paul
 * Bakaus), as code. The critique and verify pass for what we make (field round 1, B3; decisions
 * DLT6 to DLT9): one verdict of four, recapture, rebuild, fix or ship; at most 8 fixes named at a
 * time and at most 2 rounds of fixing; then an honest message instead of another loop.
 *
 * Code decides. A look at a picture by the decision layer only ever adds a finding when it answers
 * with positive proof, and it only ever says "looked and fine" the same way: an answer in between,
 * or none, is neither. Pure.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideQuestion } from "../ports/llm";
import { z } from "zod";
import { hardFindings } from "./lint";
import type { DesignFinding } from "./lint";

export const designVerifySettingsSchema = z.strictObject({
  /** Rounds of fixing a hard finding before the honest message. */
  fixRounds: z.number().int().min(0).max(5),
  /** Rounds a made file's unbacked figure is told before the file goes with it, marked (MFF3). */
  figureRounds: z.number().int().min(0).max(3),
  /** Findings named in one round. */
  fixesListed: z.number().int().min(1).max(20),
  look: z.strictObject({
    /** The look over a rendered picture runs at all. */
    enabled: z.boolean(),
    /** A yes this sure is a finding. */
    flagAt: z.number().min(0.5).max(1),
    /** Every yes under this, and the picture has been looked at and is fine. */
    clearBelow: z.number().min(0).max(0.5),
    /** Pictures drawn again when the answer sat in between. */
    recaptures: z.number().int().min(0).max(2),
    timeoutMs: z.number().int().positive(),
  }),
  /** How long a fix round is remembered for the same file in the same chat. */
  roundsMinutes: z.number().int().positive(),
  /** A made deck's look before sending, and its slide count against the ask (SXSY1-1, SXSY1-6). */
  decks: z.strictObject({
    /** Redrafts after the look finds a fault, before it goes with an honest word. */
    lookRounds: z.number().int().min(0).max(3),
    /** The most slides looked at, six to a picture. */
    slidesLooked: z.number().int().min(1).max(60),
    drawMs: z.number().int().positive(),
    /** Refusals of a count that differs from the ask before the honest line. */
    countRounds: z.number().int().min(1).max(5),
  }),
});
export type DesignVerifySettings = z.infer<typeof designVerifySettingsSchema>;

type Verdict = "ship" | "fix" | "rebuild" | "recapture";

export type NextStep =
  | { readonly step: "ship"; readonly advisory: readonly DesignFinding[] }
  | {
      readonly step: "fix";
      readonly round: number;
      readonly fixes: readonly DesignFinding[];
      readonly more: number;
    }
  | { readonly step: "give_up"; readonly fixes: readonly DesignFinding[] };

/**
 * What to do with a file after its lint: ship it, ask for fixes, or, after `fixRounds` rounds
 * that still failed, stop and say so. `roundsSoFar` is how many times this file was already sent
 * back. Copy tells and other advisory findings never block on their own.
 */
export function nextStep(
  findings: readonly DesignFinding[],
  roundsSoFar: number,
  settings: Pick<DesignVerifySettings, "fixRounds" | "fixesListed">
): NextStep {
  const hard = hardFindings(findings);
  if (hard.length === 0) {
    return {
      step: "ship",
      advisory: findings.filter((item) => item.severity === "advisory"),
    };
  }
  const fixes = hard.slice(0, settings.fixesListed);
  if (roundsSoFar >= settings.fixRounds) return { step: "give_up", fixes };
  return {
    step: "fix",
    round: roundsSoFar + 1,
    fixes,
    more: hard.length - fixes.length,
  };
}

/** The typed questions a look asks of a rendered picture, one judgment each. */
export function lookQuestions(
  prompts: RegistryView
): readonly DecideQuestion[] {
  return lookQuestionIds.map((id) =>
    asDecideQuestion(prompts.question(lookArtifacts[id]))
  );
}

/** Each question's id, in the order a look asks them. */
const lookQuestionIds = [
  "cut_off",
  "overlap",
  "hard_to_read",
  "blank",
] as const;

/** Each question's seed (decision PRG70). */
const lookArtifacts = {
  cut_off: "question/design.cut-off",
  overlap: "question/design.overlap",
  hard_to_read: "question/design.hard-to-read",
  blank: "question/design.blank",
} as const satisfies Readonly<Record<(typeof lookQuestionIds)[number], string>>;

/** One stable key for the question set, never per person: the code's own while the seeds serve. */
export function lookCacheKey(prompts: RegistryView) {
  return prompts.cacheKeyOf("design-look-v2", Object.values(lookArtifacts));
}

type LookQuestionId = (typeof lookQuestionIds)[number];

export interface LookAnswer {
  readonly id: string;
  readonly yes: boolean;
  /**
   * The chance of yes the vendor stated, as every site reads it (QQ1): Jev's 0.05 is a sure no.
   * It used to be read as the chance of the answer given, so a sure no counted as a sure yes and
   * every clean picture would have been rebuilt (FDY7).
   */
  readonly probability?: number | undefined;
  readonly refused?: boolean | undefined;
}

export interface LookVerdict {
  readonly verdict: Verdict;
  /** It was looked at and is fine, with positive proof on every question. */
  readonly looked: boolean;
  readonly findings: readonly DesignFinding[];
}

const lookFindingText = [
  {
    id: "cut_off",
    code: "overflow",
    detail:
      "On the drawn picture some words are cut off; shorten them or split the block.",
  },
  {
    id: "overlap",
    code: "overlap",
    detail:
      "On the drawn picture text overlaps something; give each piece its own space.",
  },
  {
    id: "hard_to_read",
    code: "contrast",
    detail:
      "On the drawn picture some text is hard to read against its ground.",
  },
] as const satisfies readonly {
  id: LookQuestionId;
  code: DesignFinding["code"];
  detail: string;
}[];

/**
 * The chance that a question's yes holds, or undefined where it cannot be read: a refusal, or a
 * value with no chance, which is unsettled and never taken as certain (QQ1, FDY7).
 */
function chanceOfYes(answer: LookAnswer | undefined) {
  if (!answer || answer.refused === true) return undefined;
  const chance = answer.probability;
  return chance !== undefined && Number.isFinite(chance) ? chance : undefined;
}

/**
 * The verdict from a look's answers. A finding needs a yes at least `flagAt` sure; "looked and
 * fine" needs every yes under `clearBelow`. In between, or with an answer missing, it is drawn
 * again (`recapture`) while recaptures are left, and otherwise ships without a claim of having
 * been looked at: the hard lint has already passed it.
 */
export function lookVerdict(
  answers: readonly LookAnswer[] | undefined,
  recapturesLeft: number,
  settings: Pick<DesignVerifySettings["look"], "flagAt" | "clearBelow">
): LookVerdict {
  if (answers === undefined || answers.length === 0) {
    return { verdict: "ship", looked: false, findings: [] };
  }
  const chances = new Map(
    lookQuestionIds.map((id) => [
      id,
      chanceOfYes(answers.find((answer) => answer.id === id)),
    ])
  );
  const blank = chances.get("blank");
  if (blank !== undefined && blank >= settings.flagAt) {
    return { verdict: "rebuild", looked: true, findings: [] };
  }
  const findings: DesignFinding[] = [];
  for (const text of lookFindingText) {
    const chance = chances.get(text.id);
    if (chance !== undefined && chance >= settings.flagAt) {
      findings.push({
        code: text.code,
        severity: "hard",
        where: "the drawn picture",
        detail: text.detail,
      });
    }
  }
  if (findings.length > 0) return { verdict: "fix", looked: true, findings };
  const allClear = [...chances.values()].every(
    (chance) => chance !== undefined && chance < settings.clearBelow
  );
  if (allClear) return { verdict: "ship", looked: true, findings: [] };
  return recapturesLeft > 0
    ? { verdict: "recapture", looked: false, findings: [] }
    : { verdict: "ship", looked: false, findings: [] };
}

/** A fix round's note to the model: what to change, at most `fixesListed`, in order. */
export function fixNote(
  step: Extract<NextStep, { step: "fix" }>,
  rounds: number
) {
  const lines = step.fixes.map(
    (item, at) => `${String(at + 1)}. ${item.where}: ${item.detail}`
  );
  const more =
    step.more > 0 ? ` (and ${String(step.more)} more of the same kind)` : "";
  return `Nothing was sent: the file did not pass its design check${more}. Fix these and make it again (round ${String(step.round)} of ${String(rounds)}):\n${lines.join("\n")}`;
}

/** After the last round: an honest line for the person, never another loop. */
export function honestNote(step: Extract<NextStep, { step: "give_up" }>) {
  const first = step.fixes[0];
  const what = first
    ? `${first.where}: ${first.detail}`
    : "it still did not pass its check";
  return `Nothing was sent, and do not try again now. Tell them plainly, in a line, that the file kept failing its design check (${what}), and offer another way: fewer words, a different format, or the points in chat.`;
}
