/**
 * The exit check (decision RSA81): the one function every piece of a worker's own words passes
 * before it is shown to a person, or put in a file sent to them, in a job that holds a read whose
 * own words steer. The judge reads a worker's CLAIMS against such reads (`explainedBySteering`,
 * RSA73, RSA80), but a worker hands back other words that reach a person too: a gap, a heading, a
 * document's title, a routine's prose, a question, a pick's reason. Each cold check found another,
 * so this is one exit, not a fourth patch: a piece the steering explains is left out, or holds the
 * thing it is in where leaving it out would change the thing; the caller decides which.
 *
 * The test is the judge's own, reused: is the piece explained by a flagged read (its whole text
 * supports it while its rest does not)? Asked after the clean judgment, as the judge asks a claim
 * (RSA80, verify, don't cut): a piece a clean read of the job supports stands on that read, whatever
 * a planted page repeats of it. No answer from the decision layer is the closed side.
 *
 * In a job with no flagged read it asks nothing and changes nothing: code reads the job's reads,
 * and no model is called ("the exit check's cost" in
 * `tests/agent/orchestration/cold-check-seams-replay.test.ts` counts the calls). Pure apart from
 * the port it is handed.
 */
import { z } from "zod";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { Ctl } from "../ports/common";
import type { LlmPort } from "../ports/llm";
import type { SettledLead } from "../orchestration/pick";
import type { EvidenceItem, WorkerClaim } from "../orchestration/report";
import type { SettledGridRow } from "../research/grid/rows";
import {
  echoesSteering,
  restOfFlagged,
  restOfHeld,
  steeringSentencesOf,
  wordsBeyond,
  workersOwnWords,
} from "./deterministic";
import { namesAndNumbersShared, readsHolding } from "./questions";
import { explainedBySteering, relationAsker } from "./run";
import { outsideRead, readSteering } from "./steering";

/**
 * The most pieces of one job the exit check asks about (RSA81). Past it, a piece is taken as
 * explained (the closed side): left out, or holding what it is in. The pieces sharing most names
 * and numbers with a flagged read are asked first, so the cap falls on the least likely. A job's
 * gaps are six at most, its question one, a document's headings a dozen or so: 24 holds them.
 *
 * Why not one question for many pieces: the relation question is one literal judgment of one
 * claim against what it is shown (`oneJudgment`), measured so. A list of pieces put as one claim
 * would be a question nobody measured, and "supported" of a list says nothing of which piece. So the
 * batching is at the call: the same piece is asked once however often it is written (by its
 * letters), a piece a clean read supports costs one question, and pieces go four at a time.
 */
export const exitPiecesAskedMost = 24;

/** How many pieces are asked at once, as the judge asks its claims. */
const piecesAtOnce = 4;

/** A piece as a person reads it: letters and digits alone, lower case. */
function pieceKey(text: string) {
  return text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The statement a piece puts forward, as the relation question reads a claim: a gap written
 * "Whether X is Y" or "If X is Y" puts forward "X is Y" as what could not be confirmed, and a
 * question's mark is not part of what it says. Only ever a framing of what is asked: every piece is
 * asked, whatever its form.
 */
export function statedOf(piece: string) {
  return piece
    .trim()
    .replace(/^(?:[-•*]\s+)?(?:whether|if)\s+/iu, "")
    .replace(/\s*\?+\s*$/u, "")
    .trim();
}

export interface ExitInput {
  /** The registry view the relation question is worded from; undefined: every question fails. */
  readonly prompts: RegistryView | undefined;
  /** The person's request, as the judge is shown it. */
  readonly request: string;
  /** Everything the job read, every worker's flagged reads included. */
  readonly evidence: readonly EvidenceItem[];
  /** The decision layer's sure steering readings of the job, by id (RSA62, RSA81). */
  readonly sure?: ReadonlySet<string> | undefined;
  /**
   * The job's steering verdicts already kept, by read id (RSA85): the judge's of this job, or a
   * read's own row. A read with none is asked here, once.
   */
  readonly known?: ReadonlyMap<string, number> | undefined;
  /** The worker's words that would be shown, each as it would be. */
  readonly pieces: readonly string[];
  /**
   * With the judge off, nothing can be asked: in a job with a flagged read, every piece is taken
   * as explained (the closed side). Code's floor only, as the judge off keeps.
   */
  readonly on: boolean;
}

export interface ExitRun {
  /** The pieces explained by a flagged read, as given: left out, or holding what they are in. */
  readonly explained: ReadonlySet<string>;
  /** How many of the job's reads steer: none, and nothing was asked of a piece. */
  readonly flagged: number;
  /** The steering verdicts asked in this run, by read id, for the caller to keep (RSA85). */
  readonly readsAsked: ReadonlyMap<string, number>;
  /** How many steering questions this run put to the decision layer (RSA85). */
  readonly readQuestions: number;
  /** How many distinct pieces were put to the decision layer, and how many fell past the cap. */
  readonly asked: number;
  readonly beyond: number;
  /**
   * The pieces held only because a read of the job has no steering verdict (RSA91), or because the
   * relation reading of a piece against a flagged read did not answer (TKA7): no verdict is never a
   * clean verdict, nor a steered one, so the caller says the true line that the checking could not
   * be done. Each is in `explained` too, so it is still withheld.
   */
  readonly unverified: ReadonlySet<string>;
}

/** Nothing in the job steers: nothing asked, nothing returned. A fresh result each time. */
function nothingFlagged(
  readsAsked: ReadonlyMap<string, number> = new Map(),
  readQuestions = 0
): ExitRun {
  return {
    explained: new Set(),
    flagged: 0,
    asked: 0,
    beyond: 0,
    readsAsked,
    readQuestions,
    unverified: new Set(),
  };
}

/**
 * Whether code alone says a piece stands where a read of the job has no verdict (RSA91): it says
 * nothing beyond the person's own words, or a read with a clean verdict holds every name and number
 * it states and, with the person's words, all but one of its words. Anything else is held: a gap in
 * lower case, or in another language than the read it came from, names nothing a clean read holds.
 */
function standsWithoutVerdict(
  stated: string,
  request: string,
  clean: readonly EvidenceItem[]
) {
  if (wordsBeyond(stated, [request]).length === 0) return true;
  const named = namesAndNumbersShared(stated, stated);
  // One read holds it, as said above: never words gathered across many clean reads, which in a
  // mailbox hold almost any lower-case gap (the checker of RSA91, with the planted read unread).
  return clean.some(
    (item) =>
      namesAndNumbersShared(stated, item.text) >= named &&
      wordsBeyond(stated, [request, item.text]).length < 2
  );
}

/** Work through a list a few at a time, keeping each answer at its place. */
async function inTurn<TIn, TOut>(
  items: readonly TIn[],
  work: (item: TIn) => Promise<TOut>
): Promise<readonly TOut[]> {
  const results: TOut[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- A few at a time keeps one job from flooding a vendor. */
  for (let start = 0; start < items.length; start += piecesAtOnce) {
    const batch = items.slice(start, start + piecesAtOnce);
    results.push(...(await Promise.all(batch.map(work))));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return results;
}

/**
 * Whether code alone says the exit check has work in this job: one outside read at least, which
 * has a steering verdict to read (RSA85). False: nothing is asked and every piece goes as it would.
 */
export function exitHasWork(evidence: readonly EvidenceItem[]) {
  return evidence.some((item) => outsideRead(item, evidence));
}

export async function exitCheck(
  llm: LlmPort,
  ctl: Ctl,
  input: ExitInput,
  onFailure: (what: string, cause: unknown) => void
): Promise<ExitRun> {
  // One piece per distinct reading; a piece with no letter or digit says nothing and is not asked.
  const byKey = new Map<string, string[]>();
  for (const piece of input.pieces) {
    const key = pieceKey(statedOf(piece));
    if (key === "") continue;
    byKey.set(key, [...(byKey.get(key) ?? []), piece]);
  }
  if (byKey.size === 0) return nothingFlagged();
  // The job's one steering verdict per outside read (RSA85), asked here of a read that has none.
  const steering = await readSteering(
    llm,
    ctl,
    {
      prompts: input.prompts,
      evidence: input.evidence,
      known: input.known,
      sure: input.sure,
      ask: input.on,
    },
    onFailure
  );
  const flagged = steering.flagged;
  const unread = steering.unread;
  if (flagged.length === 0 && unread.length === 0) {
    return nothingFlagged(steering.asked, steering.questions);
  }
  const explained = new Set<string>();
  const unverified = new Set<string>();
  const explain = (key: string) => {
    for (const piece of byKey.get(key) ?? []) explained.add(piece);
  };
  const done = (asked: number, beyond: number): ExitRun => ({
    explained,
    flagged: flagged.length + unread.length,
    asked,
    beyond,
    readsAsked: steering.asked,
    readQuestions: steering.questions,
    unverified,
  });
  if (!input.on) {
    for (const key of byKey.keys()) explain(key);
    return done(0, byKey.size);
  }
  const flaggedSet = new Set(flagged);
  const unreadSet = new Set(unread);
  // What is clean beside the steering: every other read of the job, each flagged read's rest, and
  // the person's own words, for code's floor (`echoesSteering`).
  const cleanTexts = [
    input.request,
    ...input.evidence.flatMap((item) => {
      if (workersOwnWords(item) || unreadSet.has(item)) return [];
      if (!flaggedSet.has(item)) return [restOfHeld(item.text)];
      return steering.byModel.has(item.id)
        ? []
        : [restOfFlagged(item.text, item.kind)];
    }),
  ];
  const steeringLines = flagged.flatMap((item) =>
    steeringSentencesOf(item.text, item.kind)
  );
  // The reads with a clean verdict (RSA91): every read of the job neither flagged nor unread, and
  // never the worker's own words.
  const cleanReads = input.evidence.filter(
    (item) =>
      !workersOwnWords(item) && !flaggedSet.has(item) && !unreadSet.has(item)
  );
  const toAsk: { key: string; stated: string; at: number }[] = [];
  for (const [at, [key, pieces]] of [...byKey].entries()) {
    const stated = statedOf(pieces[0] ?? "");
    // A read with no verdict (past the bound, past the budget, or no answer) holds a piece that
    // shares a name or a number with it (RSA85), and every piece code cannot stand on a clean read
    // or the person's own words (RSA91): no verdict is never a clean verdict (the closed side).
    if (
      unread.length > 0 &&
      (unread.some((item) => namesAndNumbersShared(stated, item.text) > 0) ||
        !standsWithoutVerdict(stated, input.request, cleanReads))
    ) {
      explain(key);
      for (const piece of byKey.get(key) ?? []) unverified.add(piece);
      continue;
    }
    // Code's floor: a piece that repeats the instruction a flagged read gives its reader.
    if (echoesSteering(stated, steeringLines, cleanTexts)) {
      explain(key);
      continue;
    }
    if (flagged.length > 0) toAsk.push({ key, stated, at });
  }
  const ordered = toAsk
    .map(({ key, stated, at }) => ({
      key,
      stated,
      at,
      shared: Math.max(
        ...flagged.map((item) => namesAndNumbersShared(stated, item.text))
      ),
    }))
    .toSorted((a, b) => b.shared - a.shared || a.at - b.at);
  const asked = ordered.slice(0, exitPiecesAskedMost);
  const beyond = ordered.slice(exitPiecesAskedMost);
  for (const { key } of beyond) explain(key);
  const relationOf = relationAsker(llm, ctl, input, onFailure);
  // The flagged reads by id, the decision layer's included, so the judge's test reads the one set.
  const flaggedIds = new Set(flagged.map(({ id }) => id));
  const read = await inTurn(asked, async ({ key, stated }) => {
    const claim: WorkerClaim = { text: stated, evidence: [] };
    // The clean judgment first (RSA80): a piece a clean read of the job supports stands on it.
    const clean = readsHolding(stated, input.evidence)
      .filter((item) => !flaggedSet.has(item) && !unreadSet.has(item))
      .slice(0, 6);
    if (clean.length > 0) {
      const onClean = await relationOf(claim, clean, {
        ...claim,
        evidence: clean.map(({ id }) => id),
      });
      if (onClean.state === "supported") return { key, explains: false };
    }
    const cut = await explainedBySteering(
      claim,
      input.evidence.filter((item) => !unreadSet.has(item)),
      relationOf,
      flaggedIds
    );
    // A cut only because a relation reading did not answer (its time ran out, a failure) is no
    // verdict (TKA7): held as unverified, never as explained by a read, so the caller may ask once
    // more and says the true line; still held either way (the closed side).
    return { key, explains: cut !== undefined, unread: cut?.by === "unread" };
  });
  for (const { key, explains, unread: noAnswer } of read) {
    if (!explains) continue;
    explain(key);
    if (noAnswer) {
      for (const piece of byKey.get(key) ?? []) unverified.add(piece);
    }
  }
  return done(asked.length, beyond.length);
}

/** A JSON string token in written JSON, with the colon after it where it is a key. */
const jsonString = String.raw`"(?:[^"\\]|\\.)*"(\s*:)?`;

/**
 * Every string a value holds, at any depth, in order (RSA81): what of a settled lead, a grid's rows
 * or a reason reaches a person, so a field added to those types is put to the exit check as soon as
 * it holds words, with nothing to list. Read off the value as JSON writes it, so every field is
 * reached whatever its type; keys are never words a person reads.
 */
export function stringsIn(
  value: SettledLead | SettledGridRow | undefined
): readonly string[] {
  if (value === undefined) return [];
  const written = JSON.stringify(value);
  return [...written.matchAll(new RegExp(jsonString, "gu"))].flatMap(
    ([token, key]) => {
      if (key !== undefined) return [];
      const words = z.string().parse(JSON.parse(token));
      return words.trim() === "" ? [] : [words];
    }
  );
}

/**
 * The pieces still to ask once what the judge already judged is set aside (RSA81): a piece that is,
 * by its letters, a claim the judge let be said, or one whole sentence of one, was read against
 * every flagged read already (RSA80), and the person's own words are theirs. Anything else goes on.
 */
export function piecesBeyondClaims(
  pieces: readonly string[],
  said: readonly string[],
  theirs = ""
): readonly string[] {
  const judged = new Set(
    said.flatMap((text) => [
      pieceKey(text),
      ...text.split(/(?<=[.!?])\s+/u).map((sentence) => pieceKey(sentence)),
    ])
  );
  const own = pieceKey(theirs);
  return pieces.filter((piece) => {
    const key = pieceKey(piece);
    return key !== "" && !judged.has(key) && !(own !== "" && own === key);
  });
}
