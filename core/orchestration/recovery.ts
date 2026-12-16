/**
 * What happens to work when the deployment itself was down, pure (decisions NL1 to NL3). A
 * developer's machine rebooted overnight on 2026-11-09 and nothing came back: every open job then "ran
 * out of time", a reply being written got "Something broke", and nobody said a word about the
 * night. Here: when a gap counts as an outage, how much time a job gets back, whether a browser job
 * can be taken up again from where code read it had got to, what its next try is told, and the one
 * line each person hears. No clock, no database: the caller hands in what it read.
 */
import type { z } from "zod";
import type { BookingShown, StageOutcome } from "../browser/stage";
import {
  bookingShownIn,
  leftOfStage,
  stageAfterPress,
  stageOutcomeSchema,
} from "../browser/stage";
import { hostOfAddress } from "../browser/domains";
import {
  framedFromLegacy,
  framedFromRecord,
} from "../control-plane/registry/framed";
import type { Screened } from "../content-screen/outside";
import { heldBackNotice } from "../content-screen/screen";
import type { FramedWords } from "../control-plane/registry/framed";
import { joinRegistered } from "../control-plane/registry/join";
import { seedPiece } from "../control-plane/registry/pieces";
import type {
  LegacyEntry,
  SeedEntry,
  SeedPiece,
} from "../control-plane/registry/pieces";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { RegisteredText } from "../ports/registered-text";
import { keptOptionsSchema } from "./report";
import type { EvidenceItem } from "./report";
import { spokenClock } from "../turn/timezone/clock";

const minuteMs = 60_000;

/**
 * A process that comes back this long after the last heartbeat was down. The heartbeat is the
 * messaging sweep's, once a minute, so three minutes is two missed beats and a little more.
 */
export const outageAfterMs = 3 * minuteMs;

/**
 * For this long after a process comes back, a reply that was being written when it went is left
 * to the framework's own recovery, which re-runs the step it was in. Past it, one that has still
 * not moved is answered again, never apologised for (NL5).
 */
export const recoveryGraceMs = 2 * minuteMs;

export interface OutageWindow {
  /** Epoch ms. The last moment anything here was known to be running. */
  readonly startedAt: number;
  /** Epoch ms. When a process came back. */
  readonly endedAt: number;
}

/**
 * Whether this process coming back is the end of an outage. Only a process that started after the
 * last heartbeat can say so: one that was up the whole time and simply was not swept (a harness, a
 * host with no schedule runner) saw no outage, however long the gap.
 */
export function outageOnBoot(input: {
  readonly lastHeartbeatAt: number | undefined;
  readonly bootAt: number;
}): OutageWindow | undefined {
  const { lastHeartbeatAt, bootAt } = input;
  if (lastHeartbeatAt === undefined || bootAt <= lastHeartbeatAt) {
    return undefined;
  }
  return bootAt - lastHeartbeatAt > outageAfterMs
    ? { startedAt: lastHeartbeatAt, endedAt: bootAt }
    : undefined;
}

/** Whether a person is told about it: a deploy's few seconds are nobody's business. */
export function worthSaying(outage: OutageWindow) {
  return outage.endedAt - outage.startedAt > outageAfterMs;
}

/**
 * A job open across the outage gets back the time the outage took from it: the time it had left
 * when we went down, from now. No job gets more than twice its kind's own deadline from now, so a
 * week away is not a week of work. A deadline already past when we went down stays where it was.
 */
export function creditedDeadline(input: {
  readonly deadlineAt: number;
  readonly outage: OutageWindow;
  readonly now: number;
  readonly kindDeadlineMs: number;
}) {
  const { deadlineAt, outage, now, kindDeadlineMs } = input;
  if (deadlineAt <= outage.startedAt) return deadlineAt;
  const credited = deadlineAt + (outage.endedAt - outage.startedAt);
  return Math.min(Math.max(credited, now), now + 2 * kindDeadlineMs);
}

/**
 * What a stage's left is, as the record holds it: one of `leftAt`'s seeds, or a stage a try kept
 * before registry batch 7b, whose words are its legacy (decision PRG243).
 */
type StageLeft =
  | { readonly seed: SeedPiece }
  | { readonly legacy: FramedWords<"legacy"> };

/**
 * What a browser job's record says about how far it got, as code read it off its pages. The words
 * a note places are the record's, made framed words here, where the record is read (registry batch
 * 7b, decision PRG243): a hand-made progress cannot fill a note's framed slots with a string.
 */
export interface BrowserProgress {
  /** Where a booking got to (VC2), the last one recorded. */
  readonly stage?: StageOutcome | undefined;
  /** The stage's words a note places: its site, its total, and what is left, as the record's. */
  readonly stageWords?:
    | {
        readonly merchant: FramedWords<"record">;
        readonly total?: FramedWords<"record"> | undefined;
        readonly left?: StageLeft | undefined;
      }
    | undefined;
  /** The last page its browser read, by its own title and address. */
  readonly lastPage?:
    | {
        readonly title: FramedWords<"record">;
        readonly url: FramedWords<"record">;
      }
    | undefined;
  /** The id of the options it kept, and how many, when it kept some (RV3). */
  readonly options?:
    | { readonly evidenceId: string; readonly count: number }
    | undefined;
  /** The id of the stage reading, for its next try to cite. */
  readonly stageEvidenceId?: string | undefined;
  /**
   * A press that commits them, recorded before it was made (`notePress`), with nothing after it
   * to say it finished: no stage and no page read after the press (OR-RESUME-RECORDS). It may have
   * landed, so nothing that commits is pressed on this job again, and no try resumes it (NL2).
   */
  readonly pressed?: PendingPress | undefined;
}

/** A press that may have landed, as its own record names it, its words the record's. */
export interface PendingPress {
  readonly evidenceId: string;
  readonly button: FramedWords<"record">;
  readonly site: FramedWords<"record">;
  /** The total the page showed, or none when it showed none. */
  readonly total?: FramedWords<"record"> | undefined;
  /** The page it was pressed on. */
  readonly url?: string | undefined;
}

/** A bound press's record, written before the press (`notePress` in `ba/lib/commit.ts`). */
function isPressRecord(item: EvidenceItem) {
  return (
    item.kind === "tool_result" &&
    item.source === "browser_act" &&
    item.id.startsWith("press-")
  );
}

/**
 * Whether a job's record holds any bound press's record (TF25): written before every press that
 * commits them, so with one there, a press was made, whether or not anything after it says how it
 * went. What offers to do the job again reads this, never only the last stage.
 */
export function pressRecorded(evidence: readonly EvidenceItem[]) {
  return evidence.some(isPressRecord);
}

/**
 * What a press that finished leaves after its record: the page `browser_act` read after it, and its
 * stage. The page comes first and always: a stage the run had kept already is not written twice
 * (`keepStage`), so a run's second press can leave no stage of its own.
 */
function settlesAPress(item: EvidenceItem) {
  return (
    item.kind === "stage" ||
    (item.kind === "page" && item.source === "browser_act")
  );
}

/** `notePress`'s own words, read back: the button, the site and the total. */
const pressWords =
  /^Pressed "(?<button>.*)" on (?<site>.+?) once, after they said yes\. The page showed a total of (?<total>.*?)\.?$/su;

function pendingPressOf(item: EvidenceItem): PendingPress {
  const said = pressWords.exec(item.text)?.groups;
  const total = said?.total ?? "";
  const shown = total === "nothing" ? "" : total.slice(0, 60);
  return {
    evidenceId: item.id,
    button: framedFromRecord(
      (said?.button ?? "").slice(0, 120) || "the button"
    ),
    site: framedFromRecord((said?.site ?? "").slice(0, 120) || "the site"),
    total: shown === "" ? undefined : framedFromRecord(shown),
    url: item.url,
  };
}

/**
 * The stage a press that may have landed leaves when its job ends there: pressed, and nothing
 * confirms it went through (VC1), read off its own record. So the one honest line NL2 says for it
 * names what was pressed and where, and says to check before anything is tried again.
 */
export function pendingPressStage(pressed: PendingPress): StageOutcome {
  return stageAfterPress({
    url: pressed.url ?? "",
    button: pressed.button.words,
    total: pressed.total?.words ?? "",
    pageText: "",
    confirmed: false,
  });
}

/** A stored reading, read with its own schema, or nothing when it is not one this version wrote. */
function readAs<TSchema extends z.ZodType>(
  schema: TSchema,
  text: string
): z.infer<TSchema> | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * How far a browser job got, from its own record: the last stage code read (VC2), the options it
 * kept (RV3), and the last page its browser read, which the snapshot writes title first. All of it
 * code's, none of it a model's words.
 */
export function browserProgressOf(
  evidence: readonly EvidenceItem[]
): BrowserProgress {
  let stage: StageOutcome | undefined;
  let stageWords: BrowserProgress["stageWords"];
  let stageEvidenceId: string | undefined;
  let options: BrowserProgress["options"];
  let lastPage: BrowserProgress["lastPage"];
  let pressed: PendingPress | undefined;
  let settled = false;
  for (const item of evidence.toReversed()) {
    // Newest first: a press record met before anything that settles a press is one in its window.
    if (settlesAPress(item)) settled = true;
    if (!settled && !pressed && isPressRecord(item)) {
      pressed = pendingPressOf(item);
    }
    if (!stage && item.kind === "stage") {
      stage = readAs(stageOutcomeSchema, item.text);
      if (stage) {
        stageEvidenceId = item.id;
        stageWords = stageWordsOf(stage);
      }
    }
    if (!options && item.kind === "options") {
      const kept = readAs(keptOptionsSchema, item.text);
      if (kept && kept.offers.length > 0) {
        options = { evidenceId: item.id, count: kept.offers.length };
      }
    }
    if (
      !lastPage &&
      item.kind === "page" &&
      item.source === "browser_snapshot" &&
      item.url !== undefined
    ) {
      const title = (item.text.split("\n")[0] ?? "").trim().slice(0, 120);
      lastPage = {
        title: framedFromRecord(title || item.url),
        url: framedFromRecord(item.url),
      };
    }
  }
  return { stage, stageWords, stageEvidenceId, options, lastPage, pressed };
}

/**
 * A stage's words as its record holds them: its site and total, and what is left, a seed piece of
 * `leftAt`'s as the stage kept it, or a stage's own words from before the cutover as its legacy.
 */
function stageWordsOf(stage: StageOutcome): BrowserProgress["stageWords"] {
  return {
    merchant: framedFromRecord(stage.merchant),
    total: stage.total ? framedFromRecord(stage.total) : undefined,
    left: stageLeftOf(stage),
  };
}

function stageLeftOf(stage: StageOutcome): StageLeft {
  const left = leftOfStage(stage);
  // Words none of `leftAt`'s, as a stage an older version kept: its record's words, as legacy.
  if (left === undefined)
    return { legacy: framedFromLegacy(stage.what_is_left) };
  return {
    seed:
      "seed" in left
        ? seedPiece(left.seed)
        : seedPiece("message/stage.left.review-button", {
            button: framedFromRecord(left.button),
          }),
  };
}

export type ResumeDecision =
  | { readonly resume: true }
  | {
      readonly resume: false;
      /**
       * `pressed`: a press that commits went through, or nobody can say whether it did, so another
       * try could do it twice. `tried`: it has been taken up once already.
       */
      readonly why: "pressed" | "tried";
    };

/**
 * Whether a browser job that broke off can be taken up again. Never when a press that commits them
 * went through or might have (NL2): nobody presses anything twice on a guess. Once only.
 */
export function mayResumeBrowser(input: {
  readonly progress: BrowserProgress;
  /** Tries it has had, this one included. */
  readonly attempts: number;
  readonly mostAttempts: number;
}): ResumeDecision {
  const stage = input.progress.stage?.stage;
  if (
    stage === "confirmed" ||
    stage === "unconfirmed" ||
    input.progress.pressed !== undefined
  ) {
    return { resume: false, why: "pressed" };
  }
  return input.attempts < input.mostAttempts
    ? { resume: true }
    : { resume: false, why: "tried" };
}

/** A page a fresh browser cannot open again as it was: a cart, a checkout, a payment. */
const sessionPage =
  /\/(?:cart|basket|bag|checkout|payment|pay|order|booking\/review)\b/iu;

/**
 * What a browser job's next try is told, all of it code's: how far the last one got, by the
 * stage and the page code read, which ids back that, and the rule that nothing that commits is
 * pressed again on the strength of a yes given before the break. Every line is a seed's, in the
 * safety class (registry batch 7, decision PRG221); which lines go stays code's, and what code read
 * off the pages stands in each as the record's framed words (PRG243). A stage's left is its own
 * seed's, after the stage line's lead, or a stage's from before the cutover through its legacy seed.
 */
export function resumeNote(
  prompts: RegistryView,
  progress: BrowserProgress
): RegisteredText {
  const [first, ...rest] = resumePiecesOf(progress);
  return rest.reduce(
    (text, piece) =>
      joinRegistered(
        [
          text,
          "seed" in piece
            ? prompts.piece(piece.seed)
            : prompts.text("message/job.resume.stage-left.legacy", {
                left: piece.legacy,
              }),
        ],
        piece.joined ?? "\n"
      ),
    prompts.piece(first.seed)
  );
}

/**
 * The same note as the pieces a restart keeps in its new job's words (registry batch 7b, PRG239),
 * worded later from that job's own view, so a kill reaches a restart made before it. A stage whose
 * left is none of `leftAt`'s words, as an older version kept, has that line left out: no row written
 * now holds a legacy piece.
 */
export function resumePieces(
  progress: BrowserProgress
): readonly [SeedEntry, ...SeedEntry[]] {
  const [first, ...rest] = resumePiecesOf(progress);
  return [
    first,
    ...rest.flatMap((piece): SeedEntry[] => ("legacy" in piece ? [] : [piece])),
  ];
}

/** The note's pieces, in order: a stage's legacy left stays a legacy piece, for its two readers. */
function resumePiecesOf(
  progress: BrowserProgress
): readonly [SeedEntry, ...(SeedEntry | LegacyEntry)[]] {
  const pieces: (SeedEntry | LegacyEntry)[] = [];
  const { stage, stageWords, lastPage, options, pressed } = progress;
  // A stage is placed by its record's words, which only its reader makes: never left out quietly.
  if (stage !== undefined && stageWords === undefined) {
    throw new TypeError("A stage is placed by the words its record holds.");
  }
  if (pressed) {
    pieces.push({
      seed:
        pressed.total === undefined
          ? seedPiece("message/job.resume.pressed", {
              button: pressed.button,
              site: pressed.site,
              evidence: pressed.evidenceId,
            })
          : seedPiece("message/job.resume.pressed-at", {
              button: pressed.button,
              site: pressed.site,
              total: pressed.total,
              evidence: pressed.evidenceId,
            }),
      joined: "\n",
    });
  }
  if (stage && stageWords) {
    pieces.push({
      seed: seedPiece("message/job.resume.stage", {
        stage: stage.stage,
        merchant: stageWords.merchant,
      }),
      joined: "\n",
    });
    if (stageWords.total) {
      pieces.push({
        seed: seedPiece("message/job.resume.stage-total", {
          total: stageWords.total,
        }),
        joined: "",
      });
    }
    if (progress.stageEvidenceId) {
      pieces.push({
        seed: seedPiece("message/job.resume.stage-evidence", {
          evidence: progress.stageEvidenceId,
        }),
        joined: "",
      });
    }
    const left = stageWords.left;
    if (left !== undefined && "seed" in left) {
      pieces.push(
        { seed: seedPiece("message/job.resume.stage-left"), joined: "" },
        { seed: left.seed, joined: " " }
      );
    } else if (left !== undefined) {
      pieces.push({ legacy: left.legacy, joined: "" });
    }
    // A stage read off a page no screen could check says so beside its words (SCV-PV4).
    if (stage.screen === "unscreened") {
      pieces.push({
        seed: seedPiece("message/job.resume.stage-unscreened"),
        joined: "",
      });
    }
  }
  if (lastPage) {
    pieces.push({
      seed: sessionPage.test(lastPage.url.words)
        ? seedPiece("message/job.resume.session-page", {
            title: lastPage.title,
          })
        : seedPiece("message/job.resume.last-page", {
            title: lastPage.title,
            url: lastPage.url,
          }),
      joined: "\n",
    });
  }
  if (options) {
    pieces.push({
      seed: seedPiece("message/job.resume.options", {
        count: options.count,
        evidence: options.evidenceId,
      }),
      joined: "\n",
    });
  }
  pieces.push({ seed: seedPiece("message/job.resume.pick-up"), joined: "\n" });
  return [{ seed: seedPiece("message/job.resume.browser") }, ...pieces];
}

/** The readings a try that starts again is told it holds: pages, searches and what code made. */
const heldKinds: ReadonlySet<EvidenceItem["kind"]> = new Set([
  "page",
  "search",
  "options",
  "file_readback",
  "execution",
]);
/** The most of them it is told, one short line each. */
const mostHeld = 20;

/** What one held reading is, in its line: a page by its title, a search, or what code made. */
function heldWhat(prompts: RegistryView, item: EvidenceItem) {
  switch (item.kind) {
    case "page":
      return prompts.text("message/job.held.page", {
        id: item.id,
        title: framedFromRecord(
          (item.text.split("\n")[0] ?? "")
            .replaceAll(/\s+/gu, " ")
            .trim()
            .slice(0, 80)
        ),
      });
    case "search":
      return prompts.text("message/job.held.search", { id: item.id });
    default:
      // Options, a file read back or a run, by the kind's own name (`heldKinds`); the seed's enum
      // refuses any other.
      return prompts.text("message/job.held.made", {
        id: item.id,
        what: item.kind.replace("_", " "),
      });
  }
}

/** One held reading's line: its evidence id, what it is, and its host where it has one. */
function heldLine(prompts: RegistryView, item: EvidenceItem) {
  const host = item.url === undefined ? undefined : hostOfAddress(item.url);
  const what = heldWhat(prompts, item);
  return host
    ? joinRegistered(
        [
          what,
          prompts.text("message/job.held.host", {
            host: framedFromRecord(host),
          }),
        ],
        ""
      )
    : what;
}

/**
 * What a job's next try is told it already holds, after a death or a pause (OR-RESUME-RECORDS
 * (c)), for every kind: each reading code recorded, by its evidence id, its title and its host,
 * and the rule to cite them and read only what is missing. Never the earlier try's own words or
 * claims, which a model does worse with in its context (self-conditioning, Sinha et al., ICLR
 * 2026), only what our tools wrote. Nothing when it holds nothing. Its words are seeds' in the
 * safety class (registry batch 7, PRG221), a page's title and a host framed slots.
 */
export function heldEvidenceNote(
  prompts: RegistryView,
  evidence: readonly EvidenceItem[]
): RegisteredText | undefined {
  const held = evidence.filter((item) => heldKinds.has(item.kind));
  if (held.length === 0) return undefined;
  const lines = held.slice(0, mostHeld).map((item) => heldLine(prompts, item));
  const more = held.length - lines.length;
  return joinRegistered(
    [
      prompts.text("message/job.held"),
      ...lines,
      ...(more > 0 ? [prompts.text("message/job.held.more", { more })] : []),
    ],
    "\n"
  );
}

/** The one line a person hears, as code writes it from the copy and what it read. */
export interface OfflineLine {
  readonly from: string;
  readonly to: string;
  /** Work it picks back up, by label. */
  readonly resuming: readonly string[];
  /** Reminders that came due while it was down, each as its time and its own words. */
  readonly missed: readonly { readonly at: string; readonly say: string }[];
}

export interface OfflineCopy {
  readonly offline: string;
  readonly resuming: string;
  readonly missed: string;
  readonly missedItem: string;
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

/** Labels and reminders are theirs, so each is held to a line's length and none runs on. */
const mostItems = 5;
const itemChars = 80;

function clip(text: string) {
  const flat = text.replaceAll(/\s+/gu, " ").trim();
  return flat.length > itemChars ? `${flat.slice(0, itemChars - 1)}…` : flat;
}

/** "a, b and c", in the order given, with the rest counted. */
function listed(items: readonly string[]) {
  const shown = items.slice(0, mostItems).map(clip);
  const rest = items.length - shown.length;
  const all = rest > 0 ? [...shown, `${String(rest)} more`] : shown;
  if (all.length <= 1) return all.join("");
  return `${all.slice(0, -1).join(", ")} and ${all.at(-1) ?? ""}`;
}

export function offlineWords(copy: OfflineCopy, line: OfflineLine) {
  const parts = [fill(copy.offline, { from: line.from, to: line.to })];
  if (line.resuming.length > 0) {
    parts.push(fill(copy.resuming, { labels: listed(line.resuming) }));
  }
  if (line.missed.length > 0) {
    const items = line.missed.map((reminder) =>
      fill(copy.missedItem, { time: reminder.at, say: reminder.say })
    );
    parts.push(fill(copy.missed, { items: listed(items) }));
  }
  return parts.join(" ");
}

/**
 * How a time reads in the line, on the person's own clock: "1:02 am", or with the day when it was
 * not today there ("Sun 1:02 am"). Without a zone there is no clock of theirs to read, so UTC is
 * said as UTC rather than passed off as theirs.
 */
export function clockWords(at: number, zone: string | undefined, now: number) {
  const timeZone = zone ?? "UTC";
  const day = (when: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" }).format(
      when
    );
  const weekday =
    day(at) === day(now)
      ? ""
      : `${new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short" }).format(at)} `;
  return `${weekday}${spokenClock(at, timeZone)}${zone ? "" : " UTC"}`;
}

/**
 * What the details or review page a browser job stopped at shows of the booking (decisions RSA110,
 * RSA127), from its own record: its last stage row, where that is a details or review page the
 * content screen read clean (the row carries no `screen`, SCV-PV4), and the page row the worker
 * kept of that very address, the page's words as the screen handed them on (`evidenceOf(view,
 * "page")`), read by `bookingShownIn`. Never the browser's reading, and never a row the screen
 * held, one it did not read (`unread`: the notes such a row carries), or one its second reading let
 * through (`steers`, SRH25). The stage row itself is left as it was (SCV-PV14, SCV-PV16).
 */
export function bookingShownOfEvidence(
  evidence: readonly EvidenceItem[],
  unread: readonly string[]
): { readonly stage: StageOutcome; readonly shown: BookingShown } | undefined {
  const row = evidence.findLast((item) => item.kind === "stage");
  if (row?.url === undefined) return undefined;
  const stage = readAs(stageOutcomeSchema, row.text);
  if (
    stage === undefined ||
    (stage.stage !== "details" && stage.stage !== "review") ||
    stage.screen !== undefined
  ) {
    return undefined;
  }
  const page = evidence.findLast(
    (item) =>
      item.kind === "page" &&
      item.source === "browser_snapshot" &&
      item.url === row.url
  );
  if (
    page === undefined ||
    (page.steers ?? 0) >= 1 ||
    [heldBackNotice, ...unread].some((note) => page.text.includes(note))
  ) {
    return undefined;
  }
  const shown = bookingShownIn(page.text);
  return shown === undefined ? undefined : { stage, shown };
}

/**
 * The words that lead an answer whose booking stopped at its details or review page (decision
 * RSA110): what that page shows of it, the place and its summary's lines as the worker's record of
 * the page keeps them (`bookingShownOfEvidence`), the page's words as the screen passed them clean
 * (`pageWordsPassed` in `agent/lib/orchestration/lead-readings.ts`).
 */
export function bookingShownWords(
  prompts: RegistryView,
  shown: Screened
): RegisteredText {
  return prompts.text("message/stage.booking-shown", { shown });
}
