/**
 * What a version may be, who may approve it and when it may serve (design 3.3; the registry
 * design's D2, D3, D9). Pure, and asked twice: by `pnpm ctl prompt` before a row is written, and again by
 * `buildSnapshot` over every row it reads, so a row typed into the database by hand serves nothing
 * these rules would have refused. Deny by default: an id with no seed does not exist.
 */
import { jsonValueSchema } from "../types";
import type { JsonObject } from "../types";
import { digestOf } from "../version";
import { artifactDigest } from "./digest";
import { overlayIssues } from "./overlay";
import { promiseIssues, slotIssues, textsOf } from "./seed";
import { hiddenLockedIssues, lockedSentenceIssues } from "./sentences";
import { classRank, isConsoleActor } from "./types";
import type {
  ApprovalRow,
  ArtifactClass,
  ArtifactWords,
  QuestionTerms,
  Seed,
  Slots,
  VersionRow,
} from "./types";

/** What a turn's room is measured in here: four characters a token, as CX-COUNT counts bytes. */
function tokensOf(words: Pick<ArtifactWords, "body" | "question" | "tool">) {
  const characters = textsOf(words, words.body).reduce(
    (sum, text) => sum + text.length,
    0
  );
  return Math.ceil(characters / 4);
}

/**
 * How many line breaks a text holds, of any kind a reader may split on. Code joins a turn's notes
 * by separators of its own and reads them back line by line (`withoutModeNotes` leaves the EQ
 * round's lines out of a summary by the marker that opens each), so a note's lines are code's: a
 * row keeps the seed's (decision PRG161).
 */
function lineBreaksIn(text: string) {
  return text.match(/\r\n|[\n\r\p{Zl}\p{Zp}]/gu)?.length ?? 0;
}

/**
 * The same value, key order aside: a row read back from the database's JSON comes with its keys in
 * the database's order, not the file's.
 */
function canonicalOf(value: Slots | QuestionTerms["thresholds"]) {
  return digestOf(jsonValueSchema.parse(JSON.parse(JSON.stringify(value))));
}

/** A question keeps its kind, its id, its options and its thresholds; only words change (D9). */
function questionIssues(
  seed: QuestionTerms | undefined,
  candidate: QuestionTerms | undefined
): readonly string[] {
  if (seed === undefined || candidate === undefined) {
    return seed === candidate ? [] : ["A question stays a question."];
  }
  const issues: string[] = [];
  if (
    seed.kind !== candidate.kind ||
    seed.questionId !== candidate.questionId
  ) {
    issues.push("A question keeps its kind and its id.");
  }
  if (canonicalOf(seed.thresholds) !== canonicalOf(candidate.thresholds)) {
    issues.push("Thresholds change by deploy only (the registry design's D9).");
  }
  if (
    seed.kind === "choice" &&
    candidate.kind === "choice" &&
    seed.options.map((option) => option.value).join("\n") !==
      candidate.options.map((option) => option.value).join("\n")
  ) {
    issues.push(
      "A choice keeps its options, in order: only their words change."
    );
  }
  if (
    seed.kind === "choice" &&
    candidate.kind === "choice" &&
    seed.listed?.at !== candidate.listed?.at
  ) {
    // Options code lists stay where code puts them, and stay listed: only their words change.
    issues.push("A choice keeps the options code lists, in the same place.");
  }
  if (
    seed.kind === "score" &&
    candidate.kind === "score" &&
    seed.levels.length !== candidate.levels.length
  ) {
    issues.push("A score keeps its number of levels.");
  }
  return issues;
}

export interface Candidate extends ArtifactWords {
  readonly id: string;
  readonly class: ArtifactClass;
}

/**
 * Why a candidate cannot be a version of its seed. Empty means it can be proposed. A tool's
 * overlay is checked against the schema code gives as its ceiling, and refused without one.
 */
export function proposalIssues(input: {
  readonly seed: Seed | undefined;
  readonly candidate: Candidate;
  readonly toolCeiling?: JsonObject | undefined;
}): readonly string[] {
  const { seed, candidate } = input;
  if (!seed) {
    return [
      `${candidate.id} has no seed, so it does not exist (deny by default).`,
    ];
  }
  if (seed.class === "safety") {
    return [
      `${seed.id} is in the safety class: it only rolls back to its seed or is killed. New words need a reviewed deploy.`,
    ];
  }
  if (seed.kind === "framework" || seed.kind === "frozen") {
    return [
      `${seed.id} is ${seed.kind}: it is pinned and never edited from a row.`,
    ];
  }
  const issues: string[] = [];
  if (classRank(candidate.class) < classRank(seed.class)) {
    issues.push(
      `Its class can only go up from ${seed.class} by a row; lowering it needs a deploy.`
    );
  }
  if (canonicalOf(candidate.slots) !== canonicalOf(seed.slots)) {
    issues.push(
      "Its slots stay as the seed declares them: only code adds a slot."
    );
  }
  const texts = textsOf(candidate, candidate.body);
  issues.push(...slotIssues(candidate.slots, texts));
  // Every promise of the deployed seed, byte for byte (G1 to G4); a new one tightens, so it may come.
  issues.push(...promiseIssues(seed.promise, texts));
  const dropped = seed.promise.filter(
    (line) => !candidate.promise.includes(line)
  );
  if (dropped.length > 0) {
    issues.push("It keeps every promise line of the seed on its list.");
  }
  issues.push(...promiseIssues(candidate.promise, texts));
  if (
    seed.kind === "note" &&
    lineBreaksIn(candidate.body) !== lineBreaksIn(seed.body)
  ) {
    issues.push(
      "A note keeps its seed's line breaks: code joins a turn's notes and reads them back line by line."
    );
  }
  // In a behaviour-class tool every sentence is a promise line unless its seed marks it tunable
  // (decision PRG53): no word decides it, so a sentence with none of the usual words holds too.
  issues.push(...lockedSentenceIssues(seed, candidate));
  issues.push(...questionIssues(seed.question, candidate.question));
  if ((seed.tool === undefined) !== (candidate.tool === undefined)) {
    issues.push("A tool stays a tool.");
  }
  if (candidate.tool && Object.keys(candidate.tool.overlay).length > 0) {
    if (input.toolCeiling === undefined) {
      issues.push(
        "An overlay is checked against the tool's own schema, and none was given."
      );
    } else {
      issues.push(...overlayIssues(input.toolCeiling, candidate.tool.overlay));
    }
    issues.push(...hiddenLockedIssues(seed, candidate.tool.overlay));
  }
  if (candidate.tool && seed.tool) {
    const known = new Set(Object.keys(seed.tool.parameters));
    for (const path of Object.keys(candidate.tool.parameters)) {
      if (!known.has(path))
        issues.push(
          `${path}: a parameter text only replaces one the seed has.`
        );
    }
  }
  // The room (design 3.3, point 2): what the seed may cost the turn, or, where it says nothing, its
  // own size and a quarter more.
  const budget = seed.budgetTokens ?? Math.ceil(tokensOf(seed) * 1.25);
  const cost = tokensOf(candidate);
  if (cost > budget) {
    issues.push(
      `It is about ${String(cost)} tokens, over the ${String(budget)} the seed may take from a turn's room.`
    );
  }
  return issues;
}

/**
 * Whether two names on the registry's rows are of the same kind, both a founder's console name or
 * both a command's (decision PRG119): only then does a difference between them say two people.
 */
function sameKindOfName(left: string, right: string) {
  return isConsoleActor(left) === isConsoleActor(right);
}

/**
 * Whether the approvals on record let a version serve (the registry design's D3). Tunable: any founder, once
 * the eval gate passed. Behaviour: a founder other than the one who proposed it, or the proposer
 * alone with `--solo` and a reason on the ledger. Safety: never. A founder's console name and a
 * command's name cannot be told apart as one person or two, so an approval under one kind does not
 * count as the other founder's for a version proposed under the other (decision PRG119).
 */
export function approvalIssues(input: {
  readonly artifactClass: ArtifactClass;
  readonly proposedBy: string;
  readonly approvals: readonly ApprovalRow[];
}): readonly string[] {
  const { artifactClass, proposedBy, approvals } = input;
  if (artifactClass === "safety") {
    return ["The safety class takes no new words from a row."];
  }
  if (approvals.length === 0) return ["Nobody has approved it."];
  if (artifactClass === "tunable") return [];
  const allowed = approvals.some((approval) =>
    approval.approvedBy === proposedBy
      ? approval.solo && approval.reason.trim() !== ""
      : sameKindOfName(approval.approvedBy, proposedBy)
  );
  if (allowed) return [];
  return approvals.some(
    (approval) =>
      approval.approvedBy !== proposedBy &&
      !sameKindOfName(approval.approvedBy, proposedBy)
  )
    ? [
        "It was proposed on the operator console and approved with pnpm ctl prompt, or the other way round, and the two name a founder differently, so nobody can tell whether that is the other founder: approve it where it was proposed.",
      ]
    : [
        "The behaviour class needs the other founder's approval, or --solo with a reason while they are away.",
      ];
}

/** An eval pass recorded for exactly these words: a measured artifact serves on no other. */
export interface EvalPass {
  readonly eval: string;
  readonly digest: string;
}

/** Why a proposed version may not serve. Empty means it may. */
export function servingIssues(input: {
  readonly seed: Seed | undefined;
  readonly version: Candidate &
    Pick<
      VersionRow,
      "version" | "digest" | "proposedBy" | "seedVersion" | "seedDigest"
    >;
  readonly approvals: readonly ApprovalRow[];
  readonly evalPasses: readonly EvalPass[];
  readonly toolCeiling?: JsonObject | undefined;
}): readonly string[] {
  const { seed, version } = input;
  if (!seed) return [`${version.id} has no seed.`];
  // A tool's words are read once from its deployed seed as its module loads (decision PRG52), so a
  // version of one would show as serving and never reach the wire: refused, the seed serving, until
  // tools are worked out per turn (batch 4b).
  if (seed.kind === "tool") {
    return [
      `${seed.id} is a tool, whose words are its deployed seed's until tools are worked out per turn (batch 4b): a version of it cannot serve yet.`,
    ];
  }
  if (version.version <= seed.version) {
    return [
      `Version ${String(version.version)} is not after the deployed seed's ${String(seed.version)}: a deploy has superseded it.`,
    ];
  }
  // The seed it was written against, number and words, must be the one deployed: a deploy that
  // changes either retires it, though rows are numbered after the database's newest (the registry
  // design's D8), so its number alone may stand above the new seed's.
  if (
    version.seedVersion !== seed.version ||
    version.seedDigest !== seed.digest
  ) {
    return [
      `It was proposed against seed v${String(version.seedVersion)} ${version.seedDigest}, and the deployed seed is v${String(seed.version)} ${seed.digest}: a deploy has superseded it.`,
    ];
  }
  if (artifactDigest(version) !== version.digest) {
    return ["Its digest does not match its words."];
  }
  const issues = [
    ...proposalIssues({
      seed,
      candidate: version,
      toolCeiling: input.toolCeiling,
    }),
    ...approvalIssues({
      artifactClass: version.class,
      proposedBy: version.proposedBy,
      approvals: input.approvals.filter(
        (approval) =>
          approval.artifactId === version.id &&
          approval.version === version.version
      ),
    }),
  ];
  const measured = seed.measured;
  if (
    measured &&
    !input.evalPasses.some(
      (pass) => pass.eval === measured.eval && pass.digest === version.digest
    )
  ) {
    issues.push(
      `It is measured by the ${measured.eval} eval, and no pass is recorded for ${version.digest}.`
    );
  }
  return issues;
}
