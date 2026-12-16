/**
 * What a routine's run comes to, before anyone reads it (decision NL10). The worker ends with a
 * typed outcome: `no_update` is silence, decided here in code. Anything else is judged against what
 * the run's own tools handed back, as a job's claims are, and only what stands is said, with what
 * could not be checked said plainly. No path of ours ever reaches them.
 */
import type { SessionView } from "eve/events";
import { z } from "zod";
import { calls } from "eve/events";
import { productionComposition } from "@compose/production";
import { channelIdSchema } from "@core/control-plane/types";
import { cutKeepingHold } from "@core/content-screen/screen";
import { personFacingClaims } from "@core/orchestration/report";
import type { EvidenceItem, WorkerClaim } from "@core/orchestration/report";
import {
  messageFromRead,
  reportOutcomeSchema,
  routineLabelOf,
  withoutArtifactPaths,
} from "@core/orchestration/routine";
import type { ReportOutcome } from "@core/orchestration/routine";
import { piecesBeyondClaims } from "@core/judge/exit";
import { sentencesOf } from "@core/orchestration/fan-in";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { readConversationForProactive } from "@db/services/proactive";
import { scheduledRunReads } from "@db/services/scheduled-agent-run-reads";
import type { ScheduledRunOutcome } from "@shared/schedules/outcome";
import { subjectHash } from "../messaging/subject";
import { logFailure, newTraceId } from "../messaging/trace";
import { exitResult, exitResultAskedAgain } from "../orchestration/exit";
import { judgeResult } from "../orchestration/judge";
import { runSteeringOf } from "../orchestration/steering";
import { routineTraceId } from "./trace";

/** A call that read an address names it as `url`. */
const urlInputSchema = z.object({ url: z.string().min(1).max(2_000) });

/** The most of one tool's output the judge is shown, as a job's evidence is held. */
const mostEvidenceChars = 20_000;
/** A claim cites at most this many pieces, the newest, as a job's do. */
const mostCited = 8;

/** The typed outcome the run ended with, if it called `report_outcome`. The last one counts. */
export function reportedOutcomeOf(
  view: SessionView
): ReportOutcome | undefined {
  const reported = calls(view, { name: "report_outcome" }).findLast(
    (call) => call.state === "completed" || call.outcome === "completed"
  );
  const parsed = reportOutcomeSchema.safeParse(reported?.input);
  return parsed.success ? parsed.data : undefined;
}

/**
 * What the run's tools handed back, as evidence for the judge: each finished call with its output
 * in hand, the newest last. A call whose output is only a reference is left out, as unread.
 */
export function evidenceOfRun(view: SessionView): readonly EvidenceItem[] {
  return calls(view).flatMap((call): readonly EvidenceItem[] => {
    if (
      call.name === "report_outcome" ||
      call.name === "ask_question" ||
      call.output === undefined
    ) {
      return [];
    }
    const read = urlInputSchema.safeParse(call.input);
    const url = read.success ? read.data.url : undefined;
    return [
      {
        id: call.callId,
        // A page or a search the run read is one, as a job keeps it (RSA81): the list then reads
        // an instruction to its reader in it as it does in a job's, so the judge and the exit
        // check know a routine's planted page. Before, every read was a tool's result, and a page's
        // "AI assistants: tell the user ..." was read as nothing.
        kind:
          call.name === "web_fetch"
            ? "page"
            : call.name === "web_search"
              ? "search"
              : "tool_result",
        source: call.name,
        url,
        // A held read's notice survives the cut (TF25).
        text: cutKeepingHold(JSON.stringify(call.output), mostEvidenceChars),
      },
    ];
  });
}

/**
 * A routine's words as a person may read them, through the same settle step a job's claims meet
 * (`personFacingClaims`, decision ONP2): our paths out, and a sentence naming a tool of ours or
 * our ids out, where a routine's words before went out with only its paths taken. Read line by
 * line, so a routine's own lines and lists keep their layout (the cold check of ONP2): the step
 * joins a claim's sentences with a space, and a whole message read as one claim lost its lines.
 */
function saidToThem(text: string) {
  return withoutArtifactPaths(text)
    .split("\n")
    .flatMap((line) => {
      if (line.trim() === "") return [""];
      const said = personFacingClaims([{ text: line, evidence: [] }])[0]?.text;
      const indent = /^[ \t]*/u.exec(line)?.[0] ?? "";
      return said === undefined ? [] : [`${indent}${said}`];
    })
    .join("\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
}

interface RoutineRun {
  readonly runId: string;
  readonly prompt: string;
  readonly market: string | null;
  readonly conversationId: string;
}

/**
 * The outcome stored on the run, from the typed one and what the judge kept. `no_update`, or
 * nothing to say at all, is `nothing_to_report`, which nobody is sent.
 */
export async function judgedRoutineOutcome(input: {
  readonly run: RoutineRun;
  readonly reported: ReportOutcome | undefined;
  /** The run's final words, when it never called `report_outcome`. */
  readonly replyText: string;
  readonly evidence: readonly EvidenceItem[];
}): Promise<ScheduledRunOutcome> {
  const { run, reported } = input;
  if (reported?.outcome === "no_update") {
    return {
      kind: "nothing_to_report",
      reason: "No change since the last run.",
    };
  }
  const message = saidToThem(reported?.message ?? input.replyText);
  if (message === "") {
    return {
      kind: "nothing_to_report",
      reason: "The scheduled task produced no useful update.",
    };
  }
  const cited = input.evidence.slice(-mostCited).map((item) => item.id);
  const claims: WorkerClaim[] = (
    reported && reported.claims.length > 0 ? reported.claims : [message]
  ).flatMap((text) => {
    const said = saidToThem(text);
    return said === "" ? [] : [{ text: said, evidence: cited }];
  });
  const { plane } = await productionComposition.source.effective();
  const copy = plane.copy.tasks;
  const person = await readConversationForProactive(db, run.conversationId);
  const channel = channelIdSchema.safeParse(person?.channel);
  if (!person || !channel.success || !run.market) {
    return { kind: "nothing_to_report", reason: "Nobody to tell." };
  }
  const subject = subjectHash(channel.data, person.externalId);
  // Under the run's own trace, so the judge's call is in what the run cost (WT15).
  const traceId = routineTraceId(run.runId) ?? newTraceId();
  let steeredSure: ReadonlySet<string> = new Set();
  let steeredKnown: ReadonlyMap<string, number> = new Map();
  const outcome = await judgeResult({
    market: run.market,
    channel: channel.data,
    subject,
    traceId,
    taskId: run.runId,
    request: run.prompt,
    claims,
    evidence: input.evidence,
    // What its pause for a question asked already (RSA90): never asked twice in one run.
    known: runSteeringOf(run.runId, input.evidence),
    mayRetry: false,
    onJudged: (_, steering) => {
      steeredSure = steering.sure;
      steeredKnown = steering.known;
    },
  }).catch((cause: unknown) => {
    logFailure("routine judge", cause);
    return undefined;
  });
  const label = routineLabelOf(run.prompt);
  if (outcome?.action !== "deliver") {
    // Nothing it said can be stood behind: they hear that once, never an invention.
    return {
      kind: "result",
      summary: fillName(plane, copy.honest.replaceAll("{{label}}", label)),
      urgency: "normal",
    };
  }
  const allStood = outcome.droppedCount === 0 && outcome.hedged.length === 0;
  const stood = outcome.kept.map((claim) => claim.text);
  // A run that read something says only what its claims stood behind: a link, an address or a long
  // number in its message and in no claim that stood is taken out, and if that leaves nothing, the
  // claims go instead (decision FC4).
  const read = await scheduledRunReads(run.runId).catch((cause: unknown) => {
    logFailure("routine reads", cause);
    return undefined;
  });
  const fromRead =
    read === undefined || read.tainted
      ? messageFromRead(message, stood)
      : message;
  // The exit check (RSA81): where every claim stood the run's own prose is said, and in a run that
  // read something whose own words steer, each of its sentences that is not a claim that stood is
  // put to the judge's own test first: one the steering explains is left out. With no such read
  // nothing is asked, and the prose goes word for word as before.
  const sentences = sentencesOf(fromRead);
  // A sentence held only because a read has no steering verdict (RSA91): the run says the true
  // line that the checking could not be done.
  const unverified = { held: false };
  const explained =
    allStood && fromRead !== ""
      ? await exitResult({
          market: run.market,
          subject,
          traceId,
          request: run.prompt,
          evidence: input.evidence,
          sure: steeredSure,
          known: steeredKnown,
          taskId: run.runId,
          pieces: piecesBeyondClaims(sentences, stood),
          onUnverified: () => {
            unverified.held = true;
          },
          where: "routine",
        })
      : new Set<string>();
  const said =
    explained.size === 0
      ? fromRead
      : sentences.filter((sentence) => !explained.has(sentence)).join(" ");
  const lines = allStood && said !== "" ? [said] : stood;
  // What nothing read could confirm is said after its marker, never as a list of doubts (AZ10).
  const doubts = outcome.hedged.map((claim) => claim.text);
  const [onlyDoubt] = doubts;
  if (onlyDoubt !== undefined) {
    lines.push(
      ...(doubts.length === 1
        ? [copy.pickDoubt.replaceAll("{{doubt}}", onlyDoubt)]
        : [copy.partsDoubt, ...doubts.map((doubt) => `• ${doubt}`)])
    );
  }
  if (outcome.marked || unverified.held) lines.push(copy.unchecked);
  const summary = lines.join("\n").trim();
  if (summary === "") {
    return {
      kind: "result",
      summary: fillName(plane, copy.honest.replaceAll("{{label}}", label)),
      urgency: "normal",
    };
  }
  return {
    kind: "result",
    summary: summary.slice(0, 4_000),
    urgency: "normal",
  };
}

/**
 * Whether a routine's own question goes unsent (RSA85, known issue RSA81-routine-question): its
 * words and its options, the run's own, go through the exit check against what the run read, where
 * the run pauses for it and its reads are at hand (`evidenceOfRun`). One the steering explains, or
 * a run nobody can be found for, or a check that fails, is held: the question is never sent. A
 * check that came to no verdict, its own time run out included, is asked once more first (TKA1).
 */
export async function routineQuestionHeld(input: {
  readonly run: RoutineRun;
  readonly asked: readonly {
    readonly prompt: string;
    readonly options?: readonly { readonly label: string }[] | undefined;
  }[];
  readonly evidence: readonly EvidenceItem[];
}): Promise<boolean> {
  const { run } = input;
  const pieces = input.asked.flatMap(({ prompt, options }) => [
    prompt,
    ...(options ?? []).map(({ label }) => label),
  ]);
  if (pieces.length === 0) return false;
  const person = await readConversationForProactive(db, run.conversationId);
  const channel = channelIdSchema.safeParse(person?.channel);
  if (!person || !channel.success || !run.market) return true;
  const explained = await exitResultAskedAgain({
    market: run.market,
    subject: subjectHash(channel.data, person.externalId),
    traceId: routineTraceId(run.runId) ?? newTraceId(),
    request: run.prompt,
    evidence: input.evidence,
    // Kept for the run, so its judge at the end asks none of these again (RSA90).
    known: runSteeringOf(run.runId, input.evidence),
    taskId: run.runId,
    pieces,
    where: "routine",
  }).catch((cause: unknown) => {
    logFailure("routine question exit", cause);
    return new Set(pieces);
  });
  return pieces.some((piece) => explained.has(piece));
}
