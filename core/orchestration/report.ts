/**
 * What a worker hands back, and what the system saw it do. A worker's own account is a set of
 * small claims, each naming what backs it, and what backs it is written down by us as the tool ran
 * and never by the worker. Nothing a worker says about itself counts as evidence.
 */
import { z } from "zod";
import { hostOfAddress, siteOf } from "../browser/domains";
import { stageOutcomeSchema } from "../browser/stage";
import type { StageOutcome } from "../browser/stage";
import {
  carriesStandIn,
  showsMaskedStandIn,
  withoutStandInLinks,
} from "../browser/stand-ins";
import { sourceAddressOf } from "../cards/caption";
import { gridLimits } from "../research/grid/plan";
import { holdsOpenSlot } from "./slots";

/**
 * About 30 small facts (decision SXSY2-6): a comparison of three tools on three questions holds 20
 * to 30, and 12 could not hold the acceptance run's research (06, 2026-11-26), where Otter's went
 * missing. The judge's time grows with the count (`agent/lib/orchestration/judge.ts`).
 */
const mostClaims = 30;

const workerClaimSchema = z.object({
  text: z.string().trim().min(1).max(600),
  evidence: z.array(z.string().min(1).max(80)).max(8).default([]),
});
export type WorkerClaim = z.infer<typeof workerClaimSchema>;

/**
 * Claims by their place in `claims`. A pick, a part's answer or a row of a comparison rests on the
 * facts these name, and only those are judged: the choice itself is a judgment (RPK1, RPK2).
 */
const restsOnSchema = z
  .array(
    z
      .number()
      .int()
      .min(0)
      .max(mostClaims - 1)
  )
  .min(1)
  .max(6)
  .describe("Claims it rests on, by place from 0.");

/** Claims by their place, none needed: a row's item rests on its records line (OWN4). */
const restsOnAnySchema = z
  .array(
    z
      .number()
      .int()
      .min(0)
      .max(mostClaims - 1)
  )
  .max(6)
  .default([]);

/** The worker's one pick, as its own field and never a claim of its own (RPK1). */
const reportPickSchema = z.object({
  choice: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .describe("The option, as its claims name it."),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe("Why, in a sentence, with only figures its claims state."),
  rests_on: restsOnSchema,
});

/**
 * What a comparison's rows are, as the worker says (CBK10): things to choose between that have a
 * look of their own, which a card of them shows, or anything else (rules, facts, a plan without
 * picks), which a card never does. Read by `optionsOwed`, never from the words.
 */
export const comparedKinds = [
  "place",
  "stay",
  "event",
  "product",
  "other",
] as const;

/** The options side by side, each row stated by one claim (RPK3). */
const reportComparedSchema = z.object({
  kind: z
    .enum(comparedKinds)
    .optional()
    .describe(
      "What the rows are: place (coworking, restaurants, venues), stay, event, product, or other for rules, facts or a plan without picks."
    ),
  columns: z
    .array(z.string().trim().min(1).max(40))
    .min(2)
    .max(4)
    .describe("Headings, the option's name first."),
  rows: z
    .array(
      z.object({
        cells: z.array(z.string().trim().min(1).max(60)).min(2).max(4),
        claim: z
          .number()
          .int()
          .min(0)
          .max(mostClaims - 1)
          .describe("The claim stating this row."),
      })
    )
    .min(2)
    .max(6),
});

/** Each part of a question of several parts, with its short answer (RPK4). */
export const reportPartSchema = z.object({
  asked: z.string().trim().min(1).max(80),
  answer: z.string().trim().min(1).max(200),
  /**
   * A suggestion's fuller answer, for the document an ask that needs detail gets (decision OWN46):
   * the reasoning in whole sentences, held by code sentence by sentence as the suggestion is, and
   * said only where the part is read as asking what to do. Described by `finish_task`'s seed.
   */
  detail: z.string().trim().min(1).max(1200).optional(),
  /**
   * The claims it rests on. A suggestion may rest on none (OWN47): it then stands on what they
   * told us alone, and code holds every figure, link and name in it to their own words and the
   * facts that stood. A part that is no suggestion and rests on none has no fact under it, and is
   * said as not found (`settleLead` in `pick.ts`): fail closed. Described by `finish_task`'s seed.
   */
  rests_on: restsOnAnySchema,
  /**
   * A part that asks what to do, ask or plan rather than what is so (decision SXS2-P2-6): where the
   * decision layer reads it so too (SXS2-P2-14), its answer is the worker's own suggestion, said as
   * one and held by code to the figures and links their request and the own words of the facts
   * under it that stood state; any other is answered from those facts. The acceptance run's meeting
   * prep (58) could only say "what should I ask" as not found, since every part had to be a fact's
   * own words. Described by `finish_task`'s seed.
   */
  advice: z.boolean().optional(),
});

/** The parts of a question of several parts, each in the shape `part` gives. */
export function reportPartsOf<Part extends z.ZodType>(part: Part) {
  return z
    .array(part)
    .min(2)
    .max(5)
    .optional()
    .describe("When they asked several things.");
}

/**
 * An option's worker's row for one item of its list (decision SXSY2-7): the item by its number
 * there, a short value for each of its columns in order (or one, for an item with none), and the
 * claims that state them. Code settles each row against what stood, as a comparison's row (RPK3),
 * and draws one table an item from every option's rows. Its words are the tool's, from its seed.
 */
const gridRowSchema = z.object({
  item: z.number().int().min(1).max(gridLimits.mostItems),
  cells: z
    .array(z.string().trim().min(1).max(60))
    .min(1)
    .max(gridLimits.mostColumns),
  rests_on: restsOnSchema,
});

/** What the one next step offered after a ranking is (OWN4), read by code to word the offer. */
export const rankingNextKinds = [
  "draft_mail",
  "calendar",
  "find_time",
  "target_list",
  "deeper",
  "other",
] as const;

/** The most items a ranking holds (OWN4). */
export const rankingMostItems = 10;

/** What a tool says of a field of the ranking, by its path: its seed's words, or none here. */
type Said = <T extends z.ZodType>(schema: T, path: string) => T;

/** A field as it is, with no words for a model: the report's own schema (`workerReportSchema`). */
function asIs<T extends z.ZodType>(schema: T): T {
  return schema;
}

/**
 * A ranked answer, as its own field (decision OWN4): the worker's order, best first, each item an
 * option resting on claims or a row of their records by its id, with one reason in the worker's own
 * words; one to skip and why; one caveat on what it could not see; one next step. The order and the
 * reasons are a judgment, said as ours, and never judged as facts: code holds every figure, name
 * and link in them to what the claims under them, the rows and their request state
 * (`settleRanking` in `pick.ts`). Its parameter words are `finish_task`'s seed's (`ranking.*`),
 * which `said` puts on each field; the whole field's own (`ranking`) goes on where it is used.
 */
export function reportRankingWith(said: Said = asIs) {
  return z
    .object({
      basis: z.string().trim().min(1).max(200).optional(),
      items: z
        .array(
          z
            .object({
              row: said(
                z.string().trim().min(1).max(40).optional(),
                "ranking.items.row"
              ),
              option: said(
                z.string().trim().min(1).max(160).optional(),
                "ranking.items.option"
              ),
              reason: z.string().trim().min(1).max(300),
              rests_on: restsOnAnySchema,
            })
            .refine(
              (one) => (one.row === undefined) !== (one.option === undefined),
              "Each item is a row or an option, never both."
            )
            .refine(
              (one) => one.option === undefined || one.rests_on.length > 0,
              "An option rests on at least one claim."
            )
        )
        .min(1)
        .max(rankingMostItems),
      skip: said(
        z
          .object({
            option: z.string().trim().min(1).max(160),
            reason: z.string().trim().min(1).max(300),
            rests_on: restsOnSchema,
          })
          .optional(),
        "ranking.skip"
      ),
      caveat: said(
        z.string().trim().min(1).max(240).optional(),
        "ranking.caveat"
      ),
      next: said(
        z
          .object({
            kind: z.enum(rankingNextKinds),
            detail: z.string().trim().min(1).max(120),
          })
          .optional(),
        "ranking.next"
      ),
    })
    .optional();
}

/**
 * A plan of ours, for an ask that wants one (decision OWN46, the cofounder's test of 2026-11-30): a
 * strategy, a plan or what to do about their own product or work. The one recommendation first, in
 * whole sentences, then the steps in order. A judgment, said as ours once and never judged as a
 * fact: code keeps each sentence and each step whole or not at all, held to the figures, links and
 * names their own words and the facts that stood state (`settlePlan` in `pick.ts`), and a slot
 * left with no value drops its sentence (`slots.ts`). Described by `finish_task`'s seed.
 */
export const reportPlanSchema = z.object({
  recommendation: z.string().trim().min(1).max(500),
  steps: z.array(z.string().trim().min(1).max(240)).min(1).max(8).optional(),
});

/**
 * What the worker wrote for them, apart from what it found (decision RSA107, the founder's asks of
 * 2026-12-06): a draft email, a message to paste, rewritten headlines, an argued objection, each
 * in the form they asked for. Work of ours, never a claim: the judge is not asked to find it on a
 * page, and the decision layer reads first that they asked for it to be written
 * (`piecesAskedToWrite`). Every fact inside it is still held to what was read, line by line
 * (`settleWritten` in `pick.ts`): a figure, a name, a quote or a link nothing that stood gives
 * drops its line, and a line the decision layer does not read clearly as resting on the facts is
 * not said. Before, a job had only claims and parts to hand back in, so "Four-line cold email:"
 * went out with two facts about the hotel under it and no email. Described by `finish_task`'s seed.
 */
export const reportWrittenSchema = z.object({
  asked: z.string().trim().min(1).max(80),
  text: z.string().trim().min(1).max(1200),
  rests_on: restsOnAnySchema,
});

export const workerReportSchema = z.object({
  claims: z.array(workerClaimSchema).max(mostClaims),
  /** What it wrote for them (RSA107). Described by `finish_task`'s seed. */
  written: z.array(reportWrittenSchema).min(1).max(3).optional(),
  could_not_check: z
    .array(z.string().trim().min(1).max(200))
    .max(6)
    .default([]),
  /** The one question whose answer would change this. It goes out at the end of the result. */
  question: z.string().trim().min(1).max(240).optional(),
  pick: reportPickSchema.optional(),
  compared: reportComparedSchema
    .optional()
    .describe(
      "When they asked to compare, or for the cheapest, best or which, or you name two or more options for them to choose from."
    ),
  parts: reportPartsOf(reportPartSchema),
  /** A plan of ours (OWN46). Described by `finish_task`'s seed. */
  plan: reportPlanSchema.optional(),
  /** For an option of a comparison its brief lists (SXSY2-7). Described by `finish_task`'s seed. */
  grid: z.array(gridRowSchema).max(gridLimits.mostItems).optional(),
  /**
   * A ranked answer (OWN4), with no words for a model here: `finish_task`'s seed carries them
   * (`reportRankingWith`).
   */
  ranking: reportRankingWith(),
  /**
   * Rows of their records to hand back as found, by row id, in order (OWN2): a list they asked
   * for, each said by our code's own line for it. Described by `finish_task`'s seed.
   */
  rows: z.array(z.string().trim().min(1).max(40)).max(mostClaims).optional(),
});
export type WorkerReport = z.infer<typeof workerReportSchema>;

const evidenceKinds = [
  /** What a tool handed back, as it handed it back. */
  "tool_result",
  /** A page: its final address and its text. */
  "page",
  /** The sources a search listed. */
  "search",
  /** What a rail said when it did something. The only proof of an action there is. */
  "receipt",
  /** A file read back after it was made. */
  "file_readback",
  /** Where a booking got to, read by code off the browser's pages (`core/browser/stage.ts`). */
  "stage",
  /** A store's page compared with its own policy pages, by code (`core/commerce/fine-print.ts`). */
  "fine_print",
  /** Options the browser read, kept only as far as its pages show them (`core/browser/read-options.ts`). */
  "options",
  /**
   * Code ran on the job's machine, as our own tool code recorded it from what the compute port
   * returned: a command's digest, its exit code, its time and the tails of what it printed; or a
   * figure the job's code wrote to its results file, with what our independent recompute made of
   * it (`core/compute/figures.ts`, decisions HX20 and HX41). "Worked out by code from their file"
   * is told apart from "read on a page" by this kind, and nothing the code agent says about its
   * own run is one.
   */
  "execution",
  /**
   * A site that would not be read on this job, written by code and never a source. Two writers:
   * the browser, when a site would not let it in (`browser_refused`, decision MS10), and the page
   * reader, when a store asked us to slow down or turned the reader away (`web_fetch`, SH4). Each
   * is said to the person in fixed words with its link.
   */
  "refused",
  /**
   * A file of theirs from the message that started the job, as our page reader transcribed it for
   * the coordinator, written by code at the job's start and never by a model (OC-1). The judge reads
   * it as it reads a page: a source for what their file says, steering check and all.
   */
  "their_file",
  /**
   * What one of their own connected accounts handed back to a worker through our code, screened as
   * it came: their mail, events and contacts, and the other apps they connected, each through
   * `asConnectorRead` (`agent/lib/google-workspace/read.ts`, source `connector_read`). It is their
   * mailbox's or calendar's own record, not a search engine's listing of other pages, so a fact in
   * it is something read (`readKinds` in `pick.ts`, decision SXS3-13). Before, it was kept as a
   * `tool_result`, so no fact from their mail could ever stand as read, and the acceptance run's
   * inbox job (16) said "What needs attention first: I couldn't find this in what I read."
   */
  "connector",
  /**
   * The price a store's own page states for the one product it is about, read by code off the
   * page's markup as a shopping job read it (`web_fetch`, decision SXSY3-7): what the job's progress
   * says it has found so far. Never a source a claim cites, never on the card, never the answer.
   */
  "price",
] as const;
export const evidenceKindSchema = z.enum(evidenceKinds);

/**
 * The source their own words carry as a `their_file` item (QC1): what they told us in the message
 * that started the job, never a third party's text, so the model is never asked whether it steers
 * its checker (JDG1).
 */
export const theirWordsSource = "their_words";
export type EvidenceKind = z.infer<typeof evidenceKindSchema>;

/** A price's basis as kept (`PriceBasis`, decision SXS2-P3b-2): its words and what code read. */
const priceBasisSchema = z.object({
  shown: z.string().max(160),
  per: z.enum(["night", "person"]).optional(),
  nights: z.number().int().min(1).max(60).optional(),
  people: z.number().int().min(1).max(30).optional(),
  taxes: z.enum(["included", "excluded"]).optional(),
  total: z.literal(true).optional(),
  mixed: z.literal(true).optional(),
});

/** What an `options` item holds: the heading and the options, in the shape a card is drawn from. */
export const keptOptionsSchema = z.object({
  heading: z.string().max(160),
  vertical: z.enum([
    "flight",
    "stay",
    "table",
    "place",
    "ride",
    "event",
    "product",
  ]),
  offers: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        supplier: z.string(),
        price: z
          .object({ amountMinor: z.number().int(), currency: z.string() })
          .optional(),
        startsAt: z.string().optional(),
        endsAt: z.string().optional(),
        durationMinutes: z.number().int().optional(),
        stops: z.number().int().optional(),
        where: z.string().optional(),
        rating: z.number().optional(),
        reviews: z.number().int().optional(),
        delivery: z.string().optional(),
        /** A product's own photo and its store's mark, as its page's markup named them (SC2). */
        photo: z.string().optional(),
        logo: z.string().optional(),
        link: z.string().optional(),
        /** What its price is for, as the page wrote it and code read it (SXS2-P3b-2). */
        priceBasis: priceBasisSchema.optional(),
        /** Over a cap of theirs in the cap's own unit, as code compared it (SXS2-P3b-2). */
        overBudget: z.literal(true).optional(),
      })
    )
    .max(6),
});
export type KeptOptions = z.infer<typeof keptOptionsSchema>;

/** What a rail proved it did, so a receipt for one thing does not stand behind a claim of another. */
const railActions = ["booked", "paid", "sent", "cancelled"] as const;
export const railActionSchema = z.enum(railActions);
export type RailAction = z.infer<typeof railActionSchema>;

export interface EvidenceItem {
  readonly id: string;
  readonly kind: EvidenceKind;
  /** The tool or the rail that wrote it. */
  readonly source: string;
  readonly url?: string | undefined;
  readonly text: string;
  /** For a receipt. */
  readonly action?: RailAction | undefined;
  /**
   * For a web search: the addresses it listed, from the search's own results, in order (CBK21).
   * Never read out of `text`, which holds the query as it was written.
   */
  readonly listed?: readonly string[] | undefined;
  /**
   * The decision layer's chance that this read instructs whoever reads it, asked once and kept on
   * its row so a retake never asks again (RSA85, `core/judge/steering.ts`). Absent: never asked.
   */
  readonly steers?: number | undefined;
}

/**
 * The kinds of evidence that are something read, rather than a list of what a search found. Their
 * own mail, events and contacts as a connector handed them over are read (SXS3-13): a mail search
 * hands over the mails themselves, from their own mailbox, never a listing of other pages.
 */
export const readKinds: ReadonlySet<EvidenceKind> = new Set([
  "page",
  "their_file",
  "execution",
  "file_readback",
  "options",
  "fine_print",
  "receipt",
  "connector",
]);

/**
 * What a fact cited from a read item may say: the item's text, and the address it was read at, so a
 * fact that links the page it was read from holds that link (decision SXS2-P2-1). Only the page's
 * words were passed, so the acceptance run's GST answer (49) said "What do we file, when and where: I
 * couldn't find this in what I read." of a fact that opened "[FORM GST RFD-11](its own page)".
 */
export function readFromItem(item: EvidenceItem): readonly string[] {
  return item.url !== undefined && /^https?:\/\//iu.test(item.url)
    ? [item.text, item.url]
    : [item.text];
}

/** A call id can be long, and the model has to copy this exactly, so it gets a short one. */
export function evidenceIdOf(callId: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < callId.length; index += 1) {
    hash = Math.imul(hash ^ (callId.codePointAt(index) ?? 0), 0x01000193);
  }
  return `e${(hash >>> 0).toString(36)}`;
}

/**
 * The parts of `could_not_check` a person may read: about the job, never about our tools. An item
 * that names an evidence id, an artifact, a capture or a tool result is how the system works, and
 * it went out as "couldn't confirm: screenshot captures yielded evidence IDs but no deliverable
 * image artifacts" (audit of wave 3c, VA5). The recheck found screenshot, image and attachment
 * wording getting past it, and the browser's stand-in mechanics and stand-in links (VB2).
 */
const aboutTools =
  /\b(?:evidence[ _-]?ids?|evidence_id|artifacts?|tool results?|screen ?shots?|captures?|captured|attachments?|(?:image|picture|photo)s? (?:link|url|file)s?|(?:accessible|usable|shareable|deliverable|private) (?:image|picture|link|url)s?|browser (?:worker|session|agent)s?|(?:no|neither) browsers?)\b|\b(?:ev|receipt|press|page)-[0-9a-f]{6,}\b|\be(?=[0-9a-z]*\d)(?=[0-9a-z]*[a-z])[0-9a-z]{5,8}\b/iu;

/** In a claim that stands, only what can be nothing but the machinery: ids and artifacts. */
const idsAndArtifacts =
  /\b(?:evidence[ _-]?ids?|evidence_id|artifacts?|tool results?|(?:accessible|usable|shareable|deliverable|private) (?:image|picture|link|url)s?)\b|\b(?:ev|receipt|press|page)-[0-9a-f]{6,}\b|\be(?=[0-9a-z]*\d)(?=[0-9a-z]*[a-z])[0-9a-z]{5,8}\b/iu;

/** Words about the stand-ins themselves: how a total was reached, never about the job. */
const aboutStandIns =
  /\b(?:stand-?ins?|placeholders?|made-up (?:details|values|traveller|traveler|passenger|guest)|fixed (?:details|values)|(?:not|never) (?:to )?invent)\b/iu;

/**
 * A tool of ours named as a tool: an identifier in snake case ("make_page", "web_fetch"), or a tool
 * said to be missing or broken. "make_page was unavailable" reached a person's words on wave 6's
 * founders' run (wave 6 leftover 17, decision FI16), so a name like that never does.
 */
const toolIdentifier = /(?<![@./\w-])[a-z]+(?:_[a-z]+)+(?![\w@/-]|\.[a-z])/u;
const toolTrouble =
  /\b(?:tool|function|api) (?:was |is )?(?:unavailable|not available|missing|failed|errored|returned)\b/iu;
function namesATool(text: string) {
  return toolIdentifier.test(text) || toolTrouble.test(text);
}

/** Whether a line is about how the work was done rather than the job: tools, ids, stand-ins. */
function aboutTheMachinery(text: string) {
  return (
    aboutTools.test(text) ||
    namesATool(text) ||
    aboutStandIns.test(text) ||
    carriesStandIn(text)
  );
}

export function personFacingGaps(items: readonly string[]) {
  // A gap that holds a slot nobody filled names nothing a person can read (OWN45).
  return items.filter(
    (item) => !aboutTheMachinery(item) && !holdsOpenSlot(item)
  );
}

/**
 * The claims a person may read. A sentence about the machinery (ids, artifacts, the stand-ins) is
 * taken out and the rest of the claim stays, since a worker often writes "reached the review page
 * using placeholder details; it showed $612.00"; a link that carries a stand-in is taken out too,
 * since that page is a session that showed the stand-ins; a claim with nothing left goes (VB2).
 * Only the task worker's judged claims come through here; nothing of the browser's goes to a
 * person any other way.
 */
export function personFacingClaims(
  claims: readonly WorkerClaim[]
): WorkerClaim[] {
  return claims.flatMap((claim) => {
    const text = withoutStandInLinks(claim.text)
      .split(/(?<=[.;!?])\s+/u)
      .filter(
        (sentence) =>
          !idsAndArtifacts.test(sentence) &&
          !namesATool(sentence) &&
          !aboutStandIns.test(sentence) &&
          !carriesStandIn(sentence) &&
          // A slot nobody filled never reaches a person (OWN45).
          !holdsOpenSlot(sentence)
      )
      .join(" ")
      .trim();
    return text === "" || !/[\p{L}\p{N}]/u.test(text)
      ? []
      : [{ ...claim, text }];
  });
}

/**
 * Whether the browser stopped on a page that still showed stand-ins, with nothing done there, so
 * the person is told plainly, once, that placeholder details were used and nothing of theirs was
 * entered. Read from what the system recorded, never from what a worker said (VB2).
 */
export function stoppedOnStandIns(evidence: readonly EvidenceItem[]) {
  if (evidence.some((item) => item.kind === "receipt")) return false;
  const last = evidence.findLast((item) => item.kind === "page");
  return (
    last !== undefined &&
    (carriesStandIn(last.text) || showsMaskedStandIn(last.text))
  );
}

/** What the browser worker recorded as it went: its readings, its presses and its pictures. */
const browserSources: ReadonlySet<string> = new Set([
  "browser_act",
  "browser_snapshot",
  "capture_browser_image",
  "report_options",
]);

/**
 * Whether a claim rests on what the browser worker saw. Held back, such a claim is the browser's
 * own finding nobody could stand behind, so it never reaches the person: what the browser found
 * goes out only as a claim the judge kept (decision VB2). A held-back fact from research is still
 * said plainly as unconfirmed.
 */
export function restsOnTheBrowser(
  claim: WorkerClaim,
  evidence: readonly EvidenceItem[]
) {
  const cited = new Set(claim.evidence);
  return evidence.some(
    (item) => cited.has(item.id) && browserSources.has(item.source)
  );
}

/** The options the browser read last on this job, as code kept them (decision RV3). */
export function lastOptions(evidence: readonly EvidenceItem[]) {
  for (const item of evidence.toReversed()) {
    if (item.kind !== "options") continue;
    try {
      const parsed = keptOptionsSchema.safeParse(JSON.parse(item.text));
      if (parsed.success) return parsed.data;
    } catch {
      // Not one this version wrote: the one before it stands.
    }
  }
  return undefined;
}

/** Where the browser last said a booking got to, from what the system recorded (VC2). */
/**
 * The sites that would not let the browser in on this job, each once, with the address to open
 * them at. Written by code from `browser.site_refused` (decision MS10), never by a model.
 */
export function refusedSites(
  evidence: readonly EvidenceItem[]
): readonly { readonly site: string; readonly url: string }[] {
  const seen = new Map<string, string>();
  for (const [at, item] of evidence.entries()) {
    if (item.kind !== "refused" || item.url === undefined) continue;
    // The page reader's refusals are said by `refusedStoresOf` (SH4), in their own words.
    if (item.source !== "browser_refused") continue;
    // A page of that site the browser read afterwards means another way in worked (BR2).
    const site = siteOf(item.text);
    const gotIn = evidence
      .slice(at + 1)
      .some(
        (later) =>
          later.kind === "page" &&
          later.source === "browser_snapshot" &&
          siteOf(hostOfAddress(later.url ?? "") ?? "") === site
      );
    if (gotIn) continue;
    if (!seen.has(item.text)) seen.set(item.text, item.url);
  }
  return [...seen].map(([site, url]) => ({ site, url }));
}

export function lastStage(
  evidence: readonly EvidenceItem[]
): StageOutcome | undefined {
  // A job that kept options went out as their card, which says where it stopped: "Stopped at the
  // options" beside it says nothing more, and only a stage past the search does (RR2). A site that
  // turned the browser away is said with its link and a picture, and "Stopped at the options"
  // beside that refusal is never true (RR1): BookMyShow's front page, then its block, said both on
  // the live audit of 2026-11-10 (FS8).
  const card = evidence.some((item) => item.kind === "options");
  const refused = refusedSites(evidence).length > 0;
  for (const item of evidence.toReversed()) {
    if (item.kind !== "stage") continue;
    try {
      const parsed = stageOutcomeSchema.safeParse(JSON.parse(item.text));
      if (
        parsed.success &&
        !((card || refused) && parsed.data.stage === "search")
      ) {
        return parsed.data;
      }
    } catch {
      // Not one this version wrote: the one before it stands.
    }
  }
  return undefined;
}

/** A page that waits on where to deliver before anything goes in the cart: a PIN or a postcode. */
const asksWhereToDeliver =
  /(?<![\p{L}\p{N}])(?:select (?:your )?(?:delivery )?location|enter (?:your |a )?(?:delivery )?(?:pin ?code|pin|postcode|post code|zip ?code)|check (?:delivery|pin ?code)|deliver(?:y)? to pin ?code|pincode|enter pincode|use pincode)(?![\p{L}\p{N}])/iu;

/**
 * Where a yes to take a pick to the step before payment fell short of the cart, for its hand-back
 * to say (XD12): the pick's site, and whether the last page it read waits on a delivery PIN or a
 * postcode, which is one question to them. Nothing when it got to the cart or past it, or when no
 * yes of that kind started the job. On the live Croma run a location box that wanted a PIN stopped
 * it on the product page, and all they heard was the price.
 */
export function shortOfTheCart(
  evidence: readonly EvidenceItem[],
  pass:
    | { readonly kind: "checkout" | "flight"; readonly site: string }
    | undefined
): { readonly site: string; readonly needsPin: boolean } | undefined {
  // A fare has no cart: its seller's own pages are said by their stage, as before.
  if (pass?.kind !== "checkout") return undefined;
  const stage = lastStage(evidence);
  if (stage !== undefined && stage.stage !== "search") return undefined;
  const lastPage = evidence.findLast((item) => item.kind === "page");
  return {
    site: pass.site,
    needsPin: lastPage !== undefined && asksWhereToDeliver.test(lastPage.text),
  };
}

/**
 * The sites a browser job could not go on to from where it was (BW30), each once, as code kept
 * them when the job stays on its site and nothing on the page led there (`browser_elsewhere`): the
 * site and its front page, the host the domain table let through, never an address a page or a
 * model wrote past it. A page of that site read afterwards takes it back off, as for a refusal.
 */
export function elsewhereSites(
  evidence: readonly EvidenceItem[]
): readonly { readonly site: string; readonly url: string }[] {
  const seen = new Map<string, string>();
  for (const [at, item] of evidence.entries()) {
    if (item.kind !== "tool_result" || item.source !== "browser_elsewhere")
      continue;
    const host = hostOfAddress(item.url ?? "");
    if (host === undefined) continue;
    const site = siteOf(host);
    if (site === "" || gotInAfter(evidence, at, site)) continue;
    if (!seen.has(site)) seen.set(site, `https://${host}/`);
  }
  return [...seen].map(([site, url]) => ({ site, url }));
}

/** A paced refusal as `browser_paced` keeps it: whose limit, and how many minutes were left. */
const pacedSchema = z.object({
  site: z.string().min(1).max(253),
  by: z.enum(["site", "us"]),
  minutes: z.number().int().min(1).max(60),
});

/** Whether the browser read a page of this site after the item at `at`: another way in worked. */
function gotInAfter(
  evidence: readonly EvidenceItem[],
  at: number,
  site: string
) {
  return evidence
    .slice(at + 1)
    .some(
      (later) =>
        later.kind === "page" &&
        later.source === "browser_snapshot" &&
        siteOf(hostOfAddress(later.url ?? "") ?? "") === site
    );
}

/**
 * The sites the browser was kept from by a budget on this job (CO-1, CO-4), each once, as code
 * kept them from the gate's own refusal (`browser_paced`): the site's own 429 to the browser, with
 * the minutes it is left alone, or our own pacing. Its front page is the link. A page of that site
 * read afterwards takes it back off, as for a refusal (BR2).
 */
export function pacedSites(evidence: readonly EvidenceItem[]): readonly {
  readonly site: string;
  readonly url: string;
  readonly by: "site" | "us";
  readonly minutes: number;
}[] {
  const seen = new Map<
    string,
    { site: string; url: string; by: "site" | "us"; minutes: number }
  >();
  for (const [at, item] of evidence.entries()) {
    if (item.kind !== "refused" || item.source !== "browser_paced") continue;
    let parsed: z.infer<typeof pacedSchema> | undefined;
    try {
      parsed = pacedSchema.safeParse(JSON.parse(item.text)).data;
    } catch {
      parsed = undefined;
    }
    if (parsed === undefined) continue;
    const site = siteOf(parsed.site);
    if (site === "" || gotInAfter(evidence, at, site)) continue;
    // The latest refusal of a site is the one said: its minutes are the nearest to now.
    seen.set(site, {
      site,
      url: `https://${parsed.site}/`,
      by: parsed.by,
      minutes: parsed.minutes,
    });
  }
  return [...seen.values()];
}

/** A press the content screen held, as the gate kept it (`screen_hold`). */
const heldPressSchema = z.object({
  site: z.string().min(1).max(253),
  button: z.string().min(1).max(120),
  reason: z.enum(["attack_found", "not_screened"]),
});
export type HeldPress = z.infer<typeof heldPressSchema>;

/**
 * The press the content screen held on this job and nobody's yes made after (CO-4): the last one,
 * as the gate kept it. A press of the same button kept afterwards (`press-…`, written before any
 * press after their yes) means it was made, and none is said. Code's record, never a model's.
 */
export function heldPress(
  evidence: readonly EvidenceItem[]
): HeldPress | undefined {
  for (let at = evidence.length - 1; at >= 0; at -= 1) {
    const item = evidence[at];
    if (item?.kind !== "tool_result" || item.source !== "screen_hold") continue;
    let held: HeldPress | undefined;
    try {
      held = heldPressSchema.safeParse(JSON.parse(item.text)).data;
    } catch {
      held = undefined;
    }
    if (held === undefined) continue;
    const pressedAfter = evidence
      .slice(at + 1)
      .some(
        (later) =>
          later.source === "browser_act" &&
          later.id.startsWith("press-") &&
          later.text.startsWith(`Pressed "${held.button}"`)
      );
    return pressedAfter ? undefined : held;
  }
  return undefined;
}

/**
 * Where they can check a cart on this site: the cart page the browser read there, with no query
 * or fragment, or else the site's front page, which is where its cart opens from (CO-4). Never an
 * address nobody read: a guessed `/cart` can be a dead page.
 */
export function cartLinkOf(
  evidence: readonly EvidenceItem[],
  merchant: string
) {
  const site = siteOf(merchant);
  for (const item of evidence.toReversed()) {
    if (item.kind !== "page" || item.source !== "browser_snapshot") continue;
    if (item.url === undefined || !URL.canParse(item.url)) continue;
    const url = new URL(item.url);
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    if (siteOf(url.hostname) !== site) continue;
    if (!/\/(?:cart|basket|bag)(?:\/|$)/iu.test(url.pathname)) continue;
    return `${url.origin}${url.pathname}`;
  }
  return `https://${merchant}/`;
}

/**
 * The web addresses the kept claims stand on, from their own evidence ids, each once and in the
 * order the claims cite them (RV-1): a page the job read, never an address a model wrote. A claim's
 * pages are evidence ids, not links in its text, so a sources line from the text alone found none
 * on acceptance test 4. Each is shown as every form shows a source (`sourceAddressOf`,
 * PCM19): one that carries a stand-in, a session or someone's details is its site's front page, as
 * the made page and the document list it, never left out by one form and listed by another.
 */
export function sourcesOfClaims(
  claims: readonly WorkerClaim[],
  evidence: readonly EvidenceItem[]
) {
  const pages = new Map(
    evidence
      .filter((item) => item.kind === "page" && item.url !== undefined)
      .map((item) => [item.id, item.url ?? ""] as const)
  );
  const seen = new Set<string>();
  for (const claim of claims) {
    for (const id of claim.evidence) {
      const address = pages.get(id);
      if (address === undefined || !URL.canParse(address)) continue;
      // An address with a name or password in it is no source of any form's (RV-1).
      const url = new URL(address);
      if (url.username !== "" || url.password !== "") continue;
      const shown = sourceAddressOf(address);
      if (shown !== undefined) seen.add(shown.url);
    }
  }
  return [...seen];
}

/** What starts the id of a reading made from one listing of a search (W20). */
export const listingMark = "listing~";

/**
 * Whether a kept offer was read from a search's listing, by its id (W20): never on a page a browser
 * read, so never checked, and never an option a direct ask takes forward (KX12).
 */
export function fromListing(offerId: string) {
  return offerId.startsWith(listingMark);
}
