/**
 * A second look at a job already answered (decisions SLK1 to SLK14), pure. A job that ended with
 * open points (a claim we said with its marker, a gap it could not check, the one thing that would
 * change it, nothing confirmed at all) queues one more look, typed: every field is filled by our own
 * code from the judge's result and the evidence our tools wrote, never from page text. What the look
 * finds is said only when it corrects what we said or changes what they should do, which code
 * decides first and one typed question decides only where code cannot; anything unsure parks.
 */
import type { FramedWords } from "../control-plane/registry/framed";
import { seedPiece, storedWordsSchema } from "../control-plane/registry/pieces";
import type { KeptWords } from "../control-plane/registry/pieces";
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import { RegistryFillError } from "../control-plane/registry/fill";
import { z } from "zod";
import { datesIn } from "../actions/values";
import type { DecideAnswer, DecideQuestion } from "../ports/llm";
import { offsetMinutes } from "../turn/timezone/clock";
import { taskKindSchema } from "./kinds";
import type { TaskKind } from "./kinds";
import { gapsToSay } from "./fan-in";
import { personFacingClaims, theirWordsSource } from "./report";
import type { EvidenceItem, EvidenceKind, WorkerClaim } from "./report";
import type { TaskStatus, TaskStopReason } from "./task";

/** A second look's own task origin, and the key its one message goes under (SLK3). */
export const secondLookPrefix = "second-look:";

export function secondLookOrigin(sourceRootId: string) {
  return `${secondLookPrefix}${sourceRootId}`;
}

export function isSecondLookOrigin(origin: string | null | undefined) {
  return origin?.startsWith(secondLookPrefix) === true;
}

/** The source root a second look's origin names, or undefined for any other origin. */
export function sourceOfSecondLook(origin: string | null | undefined) {
  return isSecondLookOrigin(origin)
    ? origin?.slice(secondLookPrefix.length)
    : undefined;
}

/**
 * Kinds of open point, in the order a look takes them. `lead_rests`: the settled pick rests on a
 * fact we said with its marker, the assumption they will act on. `unconfirmed`: any other fact said
 * with its marker. `could_not_check`: a gap we told them of. `depends`: the one thing that would
 * change it. `call`: our order of options or our pick, with our reasons, as told (SLK31): what a
 * look searches for anything that would move or skip one, and never a fact a look may correct.
 * `nothing_stood`: nothing confirmed at all. An answer awaited from a party is not one: that is a
 * loose end with its own chaser, which reads mail and a look cannot (SLK2).
 */
const openPointKinds = [
  "lead_rests",
  "unconfirmed",
  "could_not_check",
  "depends",
  "call",
  "nothing_stood",
] as const;
type OpenPointKind = (typeof openPointKinds)[number];

/**
 * The kinds that carry something we told them as a fact (SLK15): only these are ever judged as a
 * claim, so only these can be corrected. A gap, the one thing that would change it and "nothing
 * stood" told them what we did not know, and a look that settles one answers it, never corrects it.
 */
const claimPointKinds: ReadonlySet<OpenPointKind> = new Set([
  "lead_rests",
  "unconfirmed",
]);

/** Whether a point carries a fact we told them, which a look may find wrong (SLK15). */
export function isClaimPoint(point: { readonly kind: OpenPointKind }) {
  return claimPointKinds.has(point.kind);
}

/**
 * Whether a look's only point is our call (SLK35, SLK38): counted apart, and never given a person's
 * last look of the day, which stays for a look that may correct something we said.
 */
export function isCallOnly(
  points: readonly { readonly kind: OpenPointKind }[]
) {
  return points.length > 0 && points.every((point) => point.kind === "call");
}

const pointIds = ["p1", "p2", "p3"] as const;

const openPointSchema = z.strictObject({
  id: z.enum(pointIds),
  kind: z.enum(openPointKinds),
  /** What we told them about it, as it went (person-facing, at most 600). Never page text. */
  said: z.string().trim().min(1).max(600),
  /** Addresses our own code read or listed for it, exactly. At most 4. */
  sources: z.array(z.url().max(2048)).max(4),
  /** The day they act on it, read by code from their words or ours, on their clock. */
  actsBy: z.iso.date().optional(),
});
type OpenPoint = z.infer<typeof openPointSchema>;

const secondLookStates = [
  "queued",
  "running",
  "decided",
  // Claimed for its one send (SLK26): only the delivery that moved it here sends it.
  "sending",
  "sent",
  "parked",
  "stopped",
] as const;
export type SecondLookStateCode = (typeof secondLookStates)[number];

/** How a look parks, silently (SLK7, SLK11). */
export const secondLookParks = [
  "nothing_stood",
  "confirmed",
  "same",
  "no_change",
  "unsure",
  "too_late",
  "expired",
  "ceiling",
  "held_too_long",
  "superseded",
  "feature_off",
  "failed",
  "no_source",
  "no_claim",
  // Its words read as a fact about their health (SLK21): nothing we send unasked says one, and a
  // look's one message is never swapped for the report's stand-in line, which would be untrue.
  "health_word",
] as const;
export type SecondLookPark = (typeof secondLookParks)[number];

/** What stopped one, by the person or for them (SLK12). */
export const secondLookStops = [
  "forget",
  "disconnect",
  "stop",
  "proactive_off",
  "pause",
  "incognito",
  "errand",
  "minor",
] as const;
export type SecondLookStop = (typeof secondLookStops)[number];

export const secondLookBearings = [
  "corrects",
  "changes_plan",
  "same",
  "nothing_new",
] as const;

/** The message settled at decision time, since the evidence goes an hour after a task ends. */
const secondLookMessageSchema = z.strictObject({
  text: z.string().min(1).max(1500),
  /** The page our code read in this look that its words rest on: no message goes without one (SLK16). */
  preview: z.url().max(2048),
  soon: z.boolean(),
  bearing: z.enum(["corrects", "changes_plan"]),
});

export const secondLookStateSchema = z.strictObject({
  v: z.literal(1),
  state: z.enum(secondLookStates),
  points: z.array(openPointSchema).max(3),
  /** Their ask in their words, for the judge's request. Cleared when the look ends. */
  request: z.string().max(2000),
  /**
   * Their ask by its pieces, as their job's row kept them (registry batch 7b, decision PRG238), which
   * the look's worker is told it as. Cleared when the look ends; a look queued before the cutover
   * has none, and parks when it would start.
   */
  asked: z.optional(storedWordsSchema),
  label: z.string().max(60),
  sourceKind: taskKindSchema,
  queuedAt: z.iso.datetime(),
  notBefore: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  taskId: z.uuid().optional(),
  startedAt: z.iso.datetime().optional(),
  /** One closed code for how it ended. */
  outcome: z.enum([...secondLookParks, ...secondLookStops, "sent"]).optional(),
  message: secondLookMessageSchema.optional(),
  /** A held message's next try, and when it was decided, for `heldMostHours`. */
  deliverAt: z.iso.datetime().optional(),
  decidedAt: z.iso.datetime().optional(),
  /** When its send was claimed, so the sweep can end one a lost process left `sending` (SLK26). */
  sendingAt: z.iso.datetime().optional(),
});
/**
 * A look's state as its row keeps it: the schema's shape, its ask kept words (PRG255), which only
 * its job's own row gives and the column's read gives back. The schema checks a row's state's shape
 * and never makes its words.
 */
export type SecondLookState = Omit<
  z.infer<typeof secondLookStateSchema>,
  "asked"
> & {
  readonly asked?: KeptWords | undefined;
};

/** What a judged worker result holds that a look reads: the db row's `JudgedResult`, in part. */
export interface JudgedView {
  readonly kept: readonly WorkerClaim[];
  readonly hedged: readonly WorkerClaim[];
  readonly couldNotCheck: readonly string[];
  readonly question?: string | undefined;
  readonly honest: boolean;
  readonly lead?:
    | {
        readonly pick?:
          | {
              readonly choice?: string | undefined;
              readonly reason?: string | undefined;
              readonly facts?: readonly string[] | undefined;
              readonly doubts: readonly string[];
            }
          | "unsettled"
          | undefined;
        /** Our order, as code settled it (OWN4): `SettledRanking`, in part. */
        readonly ranking?:
          | {
              readonly items: readonly {
                readonly option?: string | undefined;
                readonly line?: string | undefined;
                readonly row?: string | undefined;
                readonly reason?: string | undefined;
                readonly facts?: readonly string[] | undefined;
              }[];
              readonly skip?:
                | {
                    readonly option: string;
                    readonly reason: string;
                    readonly facts?: readonly string[] | undefined;
                  }
                | undefined;
            }
          | undefined;
      }
    | undefined;
}

/** Evidence that is their own: an account's records, or code run over what they gave (SLK32). */
const theirOwnKinds: ReadonlySet<EvidenceKind> = new Set([
  "connector",
  "execution",
]);

/**
 * Whether a finished job's call may go to the public web as a point (SLK32): a research job whose
 * every part was research, and that read nothing of their own records, their accounts or a file of
 * theirs. Their own words from their message are what the look is asked already, and count for
 * nothing here. A flight, shop or browser job has a watch, and mail, files and code never become a
 * web search (SLK2).
 */
export function callMayGoOut(input: {
  readonly rootKind: string;
  readonly workerKinds: readonly string[];
  readonly evidence: readonly Pick<EvidenceItem, "kind" | "source">[];
}) {
  return (
    input.rootKind === "research" &&
    input.workerKinds.every((kind) => kind === "research") &&
    input.evidence.every(
      (item) =>
        !theirOwnKinds.has(item.kind) &&
        (item.kind !== "their_file" || item.source === theirWordsSource)
    )
  );
}

/** Kinds whose open points may become a web search: never mail, files or code (SLK2). */
const lookableKinds: ReadonlySet<TaskKind> = new Set([
  "research",
  "flight",
  "shopping",
  "browser",
]);

/** Why a finished job queued no look, as a code (SLK13). */
export const secondLookSkips = [
  "kind",
  "origin",
  "status",
  "answered_in_turn",
  "no_points",
  "incognito",
  "feature_off",
  "not_landed",
  // Their job was kept before registry batch 7b, so its words are a legacy row's, which no new
  // job may carry (PRG242).
  "kept_before",
] as const;
export type SecondLookSkip = (typeof secondLookSkips)[number];

/**
 * Whether a finished root may queue a second look at all, by its own row: a root of a kind whose
 * points may be searched, that someone asked for (not a chain's leg, not a second look itself),
 * that ended done and was not answered in the turn.
 */
export function secondLookEligible(root: {
  readonly kind: string;
  readonly originTurnKey: string | null;
  readonly status: TaskStatus;
  readonly stopReason: TaskStopReason | null;
}): SecondLookSkip | undefined {
  const kind = taskKindSchema.safeParse(root.kind);
  if (!kind.success || !lookableKinds.has(kind.data)) return "kind";
  if (
    isSecondLookOrigin(root.originTurnKey) ||
    root.originTurnKey?.startsWith("chain:") === true
  ) {
    return "origin";
  }
  if (root.stopReason === "answered_in_turn") return "answered_in_turn";
  if (root.status !== "done") return "status";
  return undefined;
}

/** Evidence that is a live price or a booking's stage: a watch's business, never a look's. */
const watchKinds: ReadonlySet<EvidenceKind> = new Set(["options", "stage"]);

function http(url: string | undefined) {
  if (url === undefined) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A claim's sources, or undefined where it is left out by structure (SLK2): every item it cites a
 * price or a stage, a refusal, or their own file alone. A claim that cites nothing has no sources.
 */
function sourcesOfClaim(
  claim: WorkerClaim,
  byId: ReadonlyMap<string, EvidenceItem>
): readonly string[] | undefined {
  const cited = claim.evidence.flatMap((id) => byId.get(id) ?? []);
  if (
    cited.length > 0 &&
    cited.every(
      (item) =>
        watchKinds.has(item.kind) ||
        item.kind === "refused" ||
        item.kind === "their_file"
    )
  ) {
    return undefined;
  }
  const found = cited.flatMap((item) =>
    item.kind === "page"
      ? [http(item.url)]
      : item.kind === "search"
        ? (item.listed ?? []).slice(0, 2).map(http)
        : []
  );
  return [
    ...new Set(found.filter((url): url is string => url !== undefined)),
  ].slice(0, 4);
}

const pad = (value: number) => String(value).padStart(2, "0");

/** Midnight of a calendar day on a zone's clock, as epoch ms. */
function dayStartIn(date: string, zone: string) {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  const asUtc = Date.UTC(year, month - 1, day);
  return asUtc - offsetMinutes(asUtc, zone) * 60_000;
}

/** The earliest day on or after today the words name, on their clock, read by code (SLK5). */
export function actsByOf(words: string, now: number, zone: string) {
  const today = dayStartIn(isoDayIn(now, zone), zone);
  const days = datesIn(words, now, zone)
    .map((read) => `${String(read.year)}-${pad(read.month)}-${pad(read.day)}`)
    .filter((date) => dayStartIn(date, zone) >= today)
    .toSorted();
  return days[0];
}

function isoDayIn(at: number, zone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
  return parts;
}

/**
 * What of a job's hand-back reached them, as the send that landed read it (decision SXR3I-95), so
 * a point's `said` is only ever something they were told.
 */
export interface HeardOfHandBack {
  /** Whether the words that landed hold these, letter for letter. */
  readonly told: (text: string) => boolean;
  /**
   * Whether the words that landed name this option, as a run of whole words (`nameHeldBy`, SLK37):
   * what a call's options are held to, since "Ola" is letter for letter inside "solar".
   */
  readonly names: (name: string) => boolean;
  /**
   * Nothing of the hand-back was cut: the shape left nothing out and the words that landed hold all
   * of it. Only then is a fact the composer may have put in its own words counted as told.
   */
  readonly uncut: boolean;
}

/** The most of a ranking's options a call carries, in their order (SLK31). */
const mostCallOptions = 3;

/**
 * Our call in one answer, as a point (SLK31): its ranked options in order, at most three, then its
 * skip, or else its settled pick, each with our reason. Our code's own join of typed fields, never
 * page text. An item of their records (a `line` or a `row`) is never in it; an option the words
 * that landed do not name as whole words is left out (SLK37), and a reason goes only where they hold
 * it or nothing was cut.
 * A pick resting on a fact said with its marker is the `lead_rests` point's already, so it is not a
 * call. Its sources are those of the facts its options rest on, where they are claims of the answer.
 */
function callOf(
  judged: JudgedView,
  heard: HeardOfHandBack,
  byId: ReadonlyMap<string, EvidenceItem>
): { readonly said: string; readonly sources: readonly string[] } | undefined {
  const lead = judged.lead;
  if (lead === undefined) return undefined;
  const claims = [...judged.kept, ...judged.hedged];
  const reasonOf = (reason: string | undefined) => {
    const text = reason?.trim() ?? "";
    return text !== "" && (heard.uncut || heard.told(text)) ? text : undefined;
  };
  const lineOf = (head: string, reason: string | undefined) => {
    const why = reasonOf(reason);
    return why === undefined ? head : `${head}: ${why}`;
  };
  const picked: { line: string; facts: readonly string[] }[] = [];
  const ranking = lead.ranking;
  if (ranking !== undefined) {
    const options = ranking.items.flatMap((item, at) => {
      const option = item.option?.trim() ?? "";
      // A records row is theirs, never the web's (SLK2): it carries a `line` or a `row`.
      if (
        option === "" ||
        item.line !== undefined ||
        item.row !== undefined ||
        !heard.names(option)
      ) {
        return [];
      }
      return [
        {
          line: lineOf(`${String(at + 1)}. ${option}`, item.reason),
          facts: item.facts ?? [],
        },
      ];
    });
    picked.push(...options.slice(0, mostCallOptions));
    const skip = ranking.skip;
    if (
      picked.length > 0 &&
      skip !== undefined &&
      skip.option.trim() !== "" &&
      heard.names(skip.option.trim())
    ) {
      picked.push({
        line: lineOf(`Skip: ${skip.option.trim()}`, skip.reason),
        facts: skip.facts ?? [],
      });
    }
  }
  const pick = lead.pick;
  const choice =
    pick === undefined || pick === "unsettled"
      ? ""
      : (pick.choice?.trim() ?? "");
  if (
    picked.length === 0 &&
    pick !== undefined &&
    pick !== "unsettled" &&
    pick.doubts.length === 0 &&
    choice !== "" &&
    heard.names(choice)
  ) {
    picked.push({
      line: lineOf(`Pick: ${choice}`, pick.reason),
      facts: pick.facts ?? [],
    });
  }
  if (picked.length === 0) return undefined;
  // Whole lines only, as many as fit the point's 600.
  const lines: string[] = [];
  for (const { line } of picked) {
    const next = [...lines, line].join("\n");
    if (next.length > 600) break;
    lines.push(line);
  }
  if (lines.length === 0) return undefined;
  const sources = picked
    .slice(0, lines.length)
    .flatMap(({ facts }) => facts)
    // A fact as the lead keeps it, in the words a person reads (OWN74), or as the claim was written.
    .flatMap((fact) =>
      claims.filter(
        (claim) =>
          claim.text === fact || personFacingClaims([claim])[0]?.text === fact
      )
    )
    .flatMap((claim) => sourcesOfClaim(claim, byId) ?? []);
  return {
    said: lines.join("\n"),
    sources: [...new Set(sources)].slice(0, 4),
  };
}

/**
 * The open points of a finished job, ordered and capped (SLK5 to SLK7): from the judge's result and
 * the evidence our tools wrote, never page text. `said` is only what already went to the person: a
 * gap and a question, which code says in its own words, only where the words that landed hold them,
 * and a fact we said with its marker where they hold it or nothing was cut (decision SXR3I-95). The
 * allergy scenario's record listed "Peanut cross-contact cannot be ruled out." and the call-ahead
 * claim as told, while both went only into the page sent as a file.
 */
export function openPointsOf(input: {
  readonly judged: readonly (JudgedView | null | undefined)[];
  readonly evidence: readonly EvidenceItem[];
  readonly request: string;
  readonly now: number;
  readonly zone: string;
  readonly mostPoints: number;
  readonly heard: HeardOfHandBack;
  /**
   * The caller has shown the job is public-web research alone (`callMayGoOut`, SLK32): only then may
   * our order or pick become a point.
   */
  readonly call: boolean;
}): readonly OpenPoint[] {
  const byId = new Map(input.evidence.map((item) => [item.id, item]));
  const results = input.judged.filter(
    (judged): judged is JudgedView => judged !== null && judged !== undefined
  );
  const drafts: Omit<OpenPoint, "id">[] = [];
  const used = new Set<string>();
  const dated = (said: string) =>
    actsByOf(`${input.request}\n${said}`, input.now, input.zone);
  // Told, or for a fact the composer may have worded its own way, said in a hand-back nothing cut.
  // "Nothing stood" carries their own request, which no point says we told them. A call is our own
  // code's join, each option in it already found in the words that landed (`callOf`, SLK31).
  const heard = (kind: OpenPointKind, text: string) =>
    kind === "nothing_stood" ||
    kind === "call" ||
    input.heard.told(text) ||
    (input.heard.uncut && isClaimPoint({ kind }));
  const add = (
    kind: OpenPointKind,
    said: string,
    sources: readonly string[]
  ) => {
    const text = said.trim().slice(0, 600);
    if (text === "" || used.has(text) || !heard(kind, text)) return;
    used.add(text);
    const draft: Omit<OpenPoint, "id"> = {
      kind,
      said: text,
      sources: [...sources],
    };
    const actsBy = dated(text);
    if (actsBy !== undefined) draft.actsBy = actsBy;
    drafts.push(draft);
  };
  for (const judged of results) {
    const hedged = personFacingClaims(judged.hedged);
    const pick = judged.lead?.pick;
    const doubts =
      pick === undefined || pick === "unsettled" ? [] : pick.doubts;
    for (const claim of hedged) {
      const sources = sourcesOfClaim(claim, byId);
      if (sources === undefined) continue;
      const restsOn = doubts.some(
        (doubt) =>
          doubt !== "" &&
          (claim.text.startsWith(doubt) || doubt.startsWith(claim.text))
      );
      add(restsOn ? "lead_rests" : "unconfirmed", claim.text, sources);
    }
  }
  // Only the gap and the question the answer said (SLK24): its first gap of their ask and its first
  // question, the same slice `resultWords` takes, and each only where the words that landed hold it
  // (SXR3I-95): a shape or a caption that cut it said nothing of it.
  const [gap] = gapsToSay(results.flatMap((judged) => judged.couldNotCheck));
  if (gap !== undefined) add("could_not_check", gap, []);
  const [question] = results.flatMap((judged) => judged.question ?? []);
  if (question !== undefined) add("depends", question, []);
  const nothingStood =
    results.length > 0 &&
    results.every(
      (judged) =>
        judged.honest && judged.kept.length === 0 && judged.hedged.length === 0
    );
  if (nothingStood) add("nothing_stood", input.request, []);
  // Our order or our pick, once, from the first answer that gave one (SLK31): only for research
  // that read the public web alone, and ranked after every other kind, so it is cut first.
  if (input.call) {
    for (const judged of results) {
      const call = callOf(judged, input.heard, byId);
      if (call === undefined) continue;
      add("call", call.said, call.sources);
      break;
    }
  }
  const rank = (point: Omit<OpenPoint, "id">) =>
    openPointKinds.indexOf(point.kind) * 2 +
    (point.actsBy === undefined ? 1 : 0);
  return drafts
    .toSorted((a, b) => rank(a) - rank(b))
    .slice(0, Math.min(input.mostPoints, pointIds.length))
    .map((draft, at) => Object.assign({ id: pointIds[at] ?? "p3" }, draft));
}

/**
 * The look's assignment: fixed words, a seed's (registry batch 7b, decision PRG239), and the points
 * only as data, the look's own record of them framed as the record's words (SLK5).
 */
export function secondLookTold(points: FramedWords<"record">) {
  return [{ seed: seedPiece("message/second-look.told", { points }) }] as const;
}

// Deciding -------------------------------------------------------------------------------------

/** Whether every day they act on is behind them, so nothing found now can help (SLK7). */
export function everyDayPast(
  points: readonly Pick<OpenPoint, "actsBy">[],
  now: number,
  zone: string
) {
  const days = points.flatMap((point) => point.actsBy ?? []);
  return (
    days.length > 0 &&
    days.every((day) => dayStartIn(day, zone) + 24 * 3_600_000 <= now)
  );
}

type CodeFirst =
  | { readonly verdict: "park"; readonly why: SecondLookPark }
  | { readonly verdict: "send"; readonly bearing: "corrects" }
  /** The one question; `mayCorrect` only while a fact we told them is still unsettled (SLK15). */
  | { readonly verdict: "ask"; readonly mayCorrect: boolean };

/**
 * Code first (SLK7, SLK15): a look that did not end done, or kept nothing, parks; every day past
 * parks. Only the points that carry a fact we told them were judged, and `saidStates` is the judge's
 * state for each of those: one contradicted by the new pages is a correction; all of them supported,
 * with no gap or question left, means the look only agrees with us, and parks. A look with no such
 * point (a gap, the one thing that would change it, nothing stood) can never be a correction: what
 * it settles goes to the one question, which may only find it changes what they should do.
 */
export function decideByCode(input: {
  readonly done: boolean;
  readonly kept: number;
  readonly points: readonly Pick<OpenPoint, "actsBy" | "kind">[];
  readonly now: number;
  readonly zone: string;
  /** The judge's states for the claim points' `said` alone, against the look's pages. */
  readonly saidStates: readonly string[];
}): CodeFirst {
  if (!input.done || input.kept === 0) {
    return { verdict: "park", why: "nothing_stood" };
  }
  if (everyDayPast(input.points, input.now, input.zone)) {
    return { verdict: "park", why: "too_late" };
  }
  const claims = input.points.filter(isClaimPoint);
  // States with no claim behind them were never about something we said, and count for nothing.
  if (claims.length === 0) return { verdict: "ask", mayCorrect: false };
  if (input.saidStates.includes("contradicted")) {
    return { verdict: "send", bearing: "corrects" };
  }
  const allSupported =
    input.saidStates.length >= claims.length &&
    input.saidStates.every((state) => state === "supported");
  if (allSupported) {
    return claims.length === input.points.length
      ? { verdict: "park", why: "confirmed" }
      : { verdict: "ask", mayCorrect: false };
  }
  return { verdict: "ask", mayCorrect: true };
}

const bearingQuestionId = "second_look_bearing";

/** The bearing question's two seeds, by whether a fact we told them may still be corrected (PRG70). */
const bearingArtifacts = {
  mayCorrect: "question/second-look.bearing",
  open: "question/second-look.open-bearing",
} as const;

/** A choice, as the seeds of this file are: anything else is a seed that changed kind, refused. */
function asChoice(question: DecideQuestion) {
  if (question.kind !== "choice") {
    throw new RegistryFillError(`${question.id} is not a choice.`);
  }
  return question;
}

/**
 * The one typed question (SLK8), asked on the judge's route over data only. Where nothing we told
 * them as a fact is left to correct (SLK15): a gap, the one thing that would change it, nothing
 * stood, or facts the judge found all supported, it cannot answer "corrects", so what such a look
 * settles is only ever more for them to know.
 */
export function bearingQuestionFor(prompts: RegistryView, mayCorrect: boolean) {
  return asChoice(
    asDecideQuestion(
      prompts.question(
        mayCorrect ? bearingArtifacts.mayCorrect : bearingArtifacts.open
      )
    )
  );
}

/** Its cache key, each wording its own: the code's own while the seed serves. */
export function bearingCacheKey(prompts: RegistryView, mayCorrect: boolean) {
  return mayCorrect
    ? prompts.cacheKeyOf("second-look-bearing-v4", [
        bearingArtifacts.mayCorrect,
      ])
    : prompts.cacheKeyOf("second-look-open-bearing-v3", [
        bearingArtifacts.open,
      ]);
}

/**
 * The most of a look's claims that stood that its questions are shown, each by its id, in order
 * (SLK19). The look's claims past these are never said, since nothing picked them.
 */
export const mostFound = 6;

function foundId(at: number) {
  return `f${String(at + 1)}`;
}

/**
 * What the question is shown (SLK15): the facts we told them as `said`, every other point (a gap,
 * the one thing that would change it) as `open`, and our order or pick as `call` (SLK33), never as
 * something we said. Their ask where nothing stood is `asked` already.
 */
export function bearingDataOf(input: {
  readonly asked: string;
  readonly points: readonly Pick<OpenPoint, "kind" | "said">[];
  readonly found: readonly string[];
  /**
   * The question asked may answer `corrects` (the bearing question with that option, or the
   * which-question for a correction): then our call is not shown at all (SLK39), so nothing that
   * only bears on our order or pick can be read as a fact of ours that was wrong.
   */
  readonly mayCorrect: boolean;
}) {
  return {
    asked: input.asked,
    said: input.points.filter(isClaimPoint).map((point) => point.said),
    open: input.points
      .filter(
        (point) =>
          !isClaimPoint(point) &&
          point.kind !== "nothing_stood" &&
          point.kind !== "call"
      )
      .map((point) => point.said),
    // Our order or pick with our reasons (SLK33): never a fact we said, so never in `said`.
    call: input.mayCorrect
      ? []
      : input.points
          .filter((point) => point.kind === "call")
          .map((point) => point.said),
    found: input.found
      .slice(0, mostFound)
      .map((text, at) => ({ id: foundId(at), text })),
  };
}

const whichQuestionId = "second_look_which";

/** What the item asked for does, by the bearing already settled (SLK19): a seed each (PRG70). */
const whichArtifacts = {
  corrects: "question/second-look.which-corrects",
  changes_plan: "question/second-look.which-changes-plan",
} as const;

/** Its cache key, by the bearing: the code's own while the seed serves. */
export function whichCacheKey(
  prompts: RegistryView,
  bearing: "corrects" | "changes_plan"
) {
  // The changes_plan wording reads `call` since SLK34, and has a key of its own.
  const version = bearing === "changes_plan" ? "v2" : "v1";
  return prompts.cacheKeyOf(`second-look-which-${bearing}-${version}`, [
    whichArtifacts[bearing],
  ]);
}

/**
 * The question that picks the one claim the message is built from (SLK19): which item of `found`
 * does what the bearing says, by its id, or none. Asked once the look has settled that it speaks,
 * over the same data, so its words and its source are that claim's and its own page's, never the
 * first that stood.
 */
export function whichQuestionFor(
  prompts: RegistryView,
  bearing: "corrects" | "changes_plan",
  count: number
) {
  const ids = Array.from(
    { length: Math.max(0, Math.min(count, mostFound)) },
    (_, at) => foundId(at)
  );
  return asChoice(
    asDecideQuestion(
      prompts.question(
        whichArtifacts[bearing],
        undefined,
        ids.map((id) => ({ value: id, values: { id } }))
      )
    )
  );
}

/**
 * The picked claim's place in `found`, read by code (SLK19): an id it was offered at `from` or
 * above. `none`, an id it was not offered, unsure, late or refused is no pick, and the look parks.
 */
export function readWhich(
  answers: readonly DecideAnswer[] | undefined,
  count: number,
  from: number
) {
  const answer = answers?.find(({ id }) => id === whichQuestionId);
  if (
    answer === undefined ||
    answer.refused === true ||
    answer.probability === undefined ||
    answer.probability < from
  ) {
    return undefined;
  }
  const index = Array.from(
    { length: Math.max(0, Math.min(count, mostFound)) },
    (_, one) => foundId(one)
  ).findIndex((id) => id === answer.value);
  return index === -1 ? undefined : index;
}

/**
 * The question's answer, read by code (SLK8): only `corrects` or `changes_plan` at `from` or above
 * sends. Anything else, unsure, late or refused, parks: it fails closed. Where nothing we told them
 * may be corrected (SLK15), a `corrects` is not an answer to the question it was asked, and parks.
 */
export function readBearing(
  answers: readonly DecideAnswer[] | undefined,
  from: number,
  mayCorrect: boolean
):
  | { readonly verdict: "send"; readonly bearing: "corrects" | "changes_plan" }
  | { readonly verdict: "park"; readonly why: SecondLookPark } {
  const answer = answers?.find(({ id }) => id === bearingQuestionId);
  const bearing = secondLookBearings.find((one) => one === answer?.value);
  if (
    answer === undefined ||
    bearing === undefined ||
    (bearing === "corrects" && !mayCorrect)
  ) {
    return { verdict: "park", why: "unsure" };
  }
  if (bearing === "same") return { verdict: "park", why: "same" };
  if (bearing === "nothing_new") return { verdict: "park", why: "no_change" };
  if (answer.probability === undefined || answer.probability < from) {
    return { verdict: "park", why: "unsure" };
  }
  return { verdict: "send", bearing };
}

/**
 * "Soon", by code and never a model (SLK9): a correction, with a day they act on that has not ended
 * and starts within `soonHours`. No day code can read is not soon.
 */
export function isSoon(input: {
  readonly bearing: "corrects" | "changes_plan";
  readonly points: readonly Pick<OpenPoint, "actsBy">[];
  readonly now: number;
  readonly zone: string;
  readonly soonHours: number;
}) {
  if (input.bearing !== "corrects") return false;
  return input.points.some((point) => {
    if (point.actsBy === undefined) return false;
    const start = dayStartIn(point.actsBy, input.zone);
    return (
      start + 24 * 3_600_000 > input.now &&
      start <= input.now + input.soonHours * 3_600_000
    );
  });
}

/**
 * The one message (SLK10, SLK16, SLK19): the lead first ("One correction on {label}."), then the one
 * claim of the look that corrects or settles it, then that claim's own page, which our code read in
 * this look, on its own last line, so its preview is the one card. Nothing else is said. With no
 * source, or no claim, there is no message: undefined, and the look parks.
 */
export function secondLookText(input: {
  readonly lead: string;
  readonly label: string;
  /** The claim that corrects or settles it (`whichQuestionFor`), and no other. */
  readonly claim: string;
  /** That claim's own page (SLK16). */
  readonly source: string | undefined;
  readonly most: number;
}) {
  const source = input.source?.trim();
  if (source === undefined || http(source) === undefined) return undefined;
  const label = input.label.trim() === "" ? "that" : input.label.trim();
  const lead = input.lead.replaceAll("{{label}}", label);
  const body = input.claim.trim();
  if (body === "") return undefined;
  // The source line is never cut: the words before it give way.
  const room = input.most - source.length - 1;
  if (room <= lead.length) return undefined;
  return `${`${lead} ${body}`.slice(0, room).trim()}\n${source}`;
}
