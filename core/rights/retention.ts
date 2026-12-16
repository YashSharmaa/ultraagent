/**
 * The published schedule: one row per kind of data, for one market, with why it is that long.
 * The numbers live in each market's `retention` block in the config, and the purge job and the
 * erasure path read them from here. Where a purge runs on a constant of its own, the config's
 * schema refuses a value it would not run (the ledger's tiers and the timing records' period,
 * PT10), and the rest print that constant, so what is published and what runs cannot drift. Where a law
 * sets a floor, its row says which law, from when, and that it applies to a deletion as well.
 * These are readings for a lawyer to confirm, from the audit design, and none of
 * it says a law is satisfied.
 */
import { telemetryRetention } from "../audit/retention";
import { projectKeptDays } from "../compute/project-format";
import { originalLimits } from "../media/originals";
import { usageDaysKeptDays } from "../telemetry/usage";
import { backupWindowDaysAtMost, erasureListKeptDays } from "./erasure-list";
import { groupContextHours } from "../groups/policy";
import { presenceLimits } from "../presence/latest";
import { storePeriods } from "./store-periods";
import type { ControlPlane } from "../control-plane/types";

type MarketConfig = ControlPlane["markets"][string];
export type RetentionBlock = MarketConfig["retention"];
export type RetentionFloor = RetentionBlock["floors"][number];
export type FlooredClass = RetentionFloor["class"];

const dayMs = 24 * 60 * 60 * 1000;
const daysPerMonth = 30.4375;

function dayOf(at: number) {
  return new Date(at).toISOString().slice(0, 10);
}

/** The same date a number of months on, as a person would count it. */
export function addMonths(at: number, months: number) {
  const date = new Date(at);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.getTime();
}

function floorIsInForce(floor: RetentionFloor, at: number) {
  return floor.from === undefined || floor.from <= dayOf(at);
}

/**
 * The longest floor binding this class on this day. A floor that starts later binds nothing
 * yet. What it covers is judged by when the data was processed, and not by when anyone asks.
 */
export function floorInForce(
  retention: RetentionBlock,
  retentionClass: FlooredClass,
  at: number
) {
  return retention.floors
    .filter(
      (floor) => floor.class === retentionClass && floorIsInForce(floor, at)
    )
    .toSorted((left, right) => right.days - left.days)[0];
}

/**
 * The floors an erasure keeps in a market now (cold audit 151): message bodies sealed under the
 * messages floor, and processing logs under the traces floor. One reading for the live erasure
 * and for the replay after a restore, so a replay never deletes what the live path keeps.
 */
export function erasureFloors(
  retention: RetentionBlock | undefined,
  at: number
) {
  return {
    messageFloor: retention
      ? floorInForce(retention, "messages", at)
      : undefined,
    traceFloor: retention ? floorInForce(retention, "traces", at) : undefined,
  };
}

/** What an erasure's receipt says those floors kept, and until when. */
export function floorsHeld(input: {
  readonly messageFloor: RetentionFloor | undefined;
  readonly traceFloor: RetentionFloor | undefined;
  /** The last day a sealed message is kept, when any was sealed. */
  readonly sealedUntil: number | Date | undefined;
  readonly at: number;
}) {
  const held: {
    readonly kind: "floor";
    readonly class: "messages" | "traces";
    readonly until: string;
    readonly obligation: string;
    readonly why: string;
  }[] = [];
  if (input.messageFloor && input.sealedUntil !== undefined) {
    held.push({
      kind: "floor",
      class: "messages",
      until: new Date(input.sealedUntil).toISOString().slice(0, 10),
      obligation: input.messageFloor.obligation,
      why: input.messageFloor.basis,
    });
  }
  if (input.traceFloor) {
    held.push({
      kind: "floor",
      class: "traces",
      until: dayOf(input.at + input.traceFloor.days * dayMs),
      obligation: input.traceFloor.obligation,
      why: input.traceFloor.basis,
    });
  }
  return held;
}

/** Until when a floor keeps something processed at this moment. */
export function heldUntil(floor: RetentionFloor, processedAt: number) {
  return processedAt + floor.days * dayMs;
}

/** Whichever is longer: this market's own period, or a floor in force. */
export function tracesKeptDays(retention: RetentionBlock, at: number) {
  return Math.max(
    retention.tracesDays,
    floorInForce(retention, "traces", at)?.days ?? 0
  );
}

type EnforcedBy =
  /** The job in this application deletes it. */
  | "purge_job"
  /** A row ends by its own stamp, from the front of its chain. */
  | "ledger"
  /** It is not in this application: the host's own settings have to say this. */
  | "host"
  /**
   * A vendor keeps it and its API gives no way to delete it: someone clears it by hand on the
   * vendor's website, and `pnpm ctl vendor-items` and the operators' digest count what is left
   * (the sound round, SNA5).
   */
  | "by_hand"
  /** Nothing here ends it on a clock: the person deletes it, or everything (the vault, PT13). */
  | "person"
  /**
   * Nothing ends it, on purpose, and it holds nothing that names anyone: the keyed check of each
   * assistant address ever given out, so none is given to anyone else (AMH8).
   */
  | "kept_for_good";

export interface ScheduleRow {
  readonly class: string;
  /** In words a person can read. */
  readonly kept: string;
  /** What happens to this class when someone asks for everything to go. */
  readonly onErasure: "purged_at_once" | "held_to_floor" | "kept_to_its_end";
  readonly enforcedBy: EnforcedBy;
  readonly basis: string;
  /** Floors that apply, including any that have not started yet. */
  readonly floors: readonly RetentionFloor[];
}

function floorsOf(retention: RetentionBlock, retentionClass: FlooredClass) {
  return retention.floors.filter((floor) => floor.class === retentionClass);
}

/**
 * What our audio vendor keeps of what we made, where the market makes audio at all (SNA5): a
 * narration and a cleaned recording are deleted there by their ids within a day, and a sound effect
 * or a song stays until we clear it by hand, since its API can neither list nor delete them.
 */
function madeAudioAtVendor(market: MarketConfig): readonly ScheduleRow[] {
  const { features } = market;
  const makesAudio =
    features.narration === true ||
    features.soundMaking === true ||
    features.audioCleanup === true;
  if (!makesAudio) return [];
  return [
    {
      class: "made_audio_at_vendor",
      kept: "Narration and cleaned recordings: deleted from our audio vendor within a day. Sound effects and music we make: kept by our audio vendor until we clear them by hand, since it gives no way to delete them for us. We check each description before it goes, so it names no one and carries none of your words or details.",
      onErasure: "kept_to_its_end",
      enforcedBy: "by_hand",
      basis:
        "The founders' decision of 2026-11-17 to make sound effects and music although the vendor's API cannot delete them, on conditions held in code (decision SNA5). Only a checked description of a sound is sent, never anything about a person, so what stays holds nothing of anyone.",
      floors: [],
    },
  ];
}

/**
 * Everything kept about a person, in this market. A class with nothing to do with a person is
 * left out, and a checkpoint is here only because it is the longest-lived thing there is.
 */
export function retentionSchedule(
  market: MarketConfig
): readonly ScheduleRow[] {
  const { retention } = market;
  const recommendation = "A period chosen for this service.";
  const messageFloors = floorsOf(retention, "messages");
  const traceFloors = floorsOf(retention, "traces");
  return [
    {
      class: "messages",
      kept: `${String(retention.messagesDays)} days`,
      onErasure: messageFloors.length > 0 ? "held_to_floor" : "purged_at_once",
      enforcedBy: "purge_job",
      basis: retention.basis ?? recommendation,
      floors: messageFloors,
    },
    {
      class: "session_runs",
      kept: `While a session is open, and at most ${String(retention.messagesDays)} days from its first message. Run rows go within a day of it ending. Beside your words it holds the shape each reply was read to need, such as a short goodbye or a few words for a hard day, as a closed code and one line of that turn's note: never added to what is remembered about you or to anything counted with your name, never carried into a summary, and gone with the session.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis:
        "The framework holds a session's words for its whole life, so a session outliving the schedule would outlive the messages.",
      floors: [],
    },
    {
      class: "memory",
      kept: `While you keep using it, and ${String(retention.memoryIdleMonths)} months past your last message. A fact with an end date goes on that date.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis: recommendation,
      floors: [],
    },
    {
      class: "reminders",
      kept: `While a reminder is set. Its words go as soon as it has run or you cancel it, and what is left of it, and one left paused, after ${String(retention.messagesDays)} days.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis: recommendation,
      floors: [],
    },
    {
      class: "account",
      kept: "For as long as the account is open, with no end date. That is how to reach you, your number where one was verified, and what your age was found to be. Nothing removes an account for going quiet.",
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis:
        "Stated as it is: whether an idle account should have an end is not decided.",
      floors: [],
    },
    {
      class: "group_context",
      kept: `What other people say in a group the agent is in, ${String(groupContextHours(market))} hours at most, and the agent's conversation there no longer. Removing the agent or asking it to leave deletes it at once. None of it is memory about anyone.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis:
        "Third parties never agreed to anything, so their words are kept only for as long as the person may ask about the room (decision GR3).",
      floors: [],
    },
    {
      class: "group_errands",
      kept: `What you carry in a group the agent is in: a poll's question and its counts (never who voted for what) until ${String(groupContextHours(market))} hours after it closes; a bill split for a week; a reminder until it is posted or cancelled; someone's "I've paid" on a share for ${String(groupContextHours(market))} hours unless you confirm it; and your UPI ID or PayID for splits, sealed, until you say forget it. Each goes with the group, with you, and with "forget" for whatever it names.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis:
        "Votes and claims are other people's taps, so they last no longer than their words would (decisions GR3 and GR7); the rest is yours, kept as long as it is useful (GR16).",
      floors: [],
    },
    {
      class: "filed_mail",
      // A reply's words go once they are passed on in the chat, and the sweep takes any left at two
      // days (`markFiledNotified`, `stripUntoldReplyWords`; C3A3, ruling R2): who wrote and the
      // subject stay with the filing, in the words the record's mail address uses.
      kept: `Facts from what you forward to your assistant's address, such as an order number or a due date, for ${String(retention.messagesDays)} days. From a reply to mail it sent for you, who replied and the subject are kept for ${String(retention.messagesDays)} days, and what they wrote only until it has been passed on to you in the chat, at most two days. The forwarded mail itself is not kept here. Who mail it sent went to is kept as a keyed check, never as an address, for 30 days at most, so a reply can find you.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis: recommendation,
      floors: [],
    },
    {
      class: "attachments",
      // The nightly pass deletes a file once it is past its hours, so it can last a pass longer
      // (PT12): said as the cadence makes it, never as the hours alone.
      // A night the pass does not run, or a store it cannot reach that night, waits for the next
      // one (compose/retention-schedule.ts), so the bound holds only on nights it runs.
      kept: `${String(retention.attachmentHours)} hours. A nightly pass deletes each file once it is that old, so a file is gone within ${String(retention.attachmentHours + storePeriods.attachmentPassEveryHours)} hours of arriving on nights the pass runs. A night it does not run, or cannot reach where the file is, adds a day.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis: recommendation,
      floors: [],
    },
    {
      class: "code_files",
      kept: `Only where code jobs are on. Each file you send, byte for byte, beside your conversation so a code job can open it, for ${String(originalLimits.keepDays)} days after it arrived; and a code job's project, the files it made there, sealed so only a job of yours can open it, for ${String(projectKeptDays)} days after its last use. The attachment above is the chat's own copy, and goes at its time.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis:
        "So a code job can read the whole of a file and build on what an earlier one made (decisions HX14 and HX61). It is longer than an attachment's own hours.",
      floors: [],
    },
    {
      class: "screenshots",
      kept: `${String(retention.screenshotDays)} days`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis: recommendation,
      floors: [],
    },
    {
      class: "traces",
      kept: `${String(retention.tracesDays)} days, with no words in them`,
      onErasure: traceFloors.length > 0 ? "held_to_floor" : "purged_at_once",
      enforcedBy: "purge_job",
      basis: retention.basis ?? recommendation,
      floors: traceFloors,
    },
    {
      class: "infrastructure_logs",
      kept: `${String(retention.infrastructureLogsDays)} days`,
      onErasure: "kept_to_its_end",
      enforcedBy: "host",
      basis:
        "CERT-In sets 180 days, and one rule is simpler than a cut per market. These sit with the host, so its log settings have to say this.",
      floors: floorsOf(retention, "infrastructure_logs"),
    },
    {
      class: "audit",
      kept: `${retention.auditMonths.join(", ")} months by tier, with no words in them`,
      onErasure: "kept_to_its_end",
      enforcedBy: "ledger",
      basis:
        "Decision 18. The rows stay to prove the chain, and the key linking them to a person goes at the latest floor.",
      floors: floorsOf(retention, "audit"),
    },
    {
      class: "consent",
      kept: `While it stands, and ${String(retention.consentKeptMonths)} months after it is withdrawn`,
      onErasure: "kept_to_its_end",
      enforcedBy: "purge_job",
      basis:
        "Evidence if consent is ever disputed. It is kept past a deletion as a narrow record, and the receipt says so.",
      floors: [],
    },
    {
      class: "cost",
      kept: `${String(telemetryRetention.costLedger.months)} months. What a call cost and what it served, as codes, never what it said. Your share of a day's totals moves to a row with nobody on it when you delete everything, so the totals stay whole.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis: recommendation,
      floors: [],
    },
    {
      class: "usage_counts",
      kept: `Only where usage counts are on. Counts of what you did, by kind and family, with dates and durations and no words: each of your days for ${String(usageDaysKeptDays)} days, and your totals since you joined for as long as your account is open. A stop freezes them.`,
      onErasure: "purged_at_once",
      enforcedBy: "purge_job",
      basis:
        "Running the service: ceilings, cost, quality, capacity and support (observability decision OV8). Never used to train anything.",
      floors: [],
    },
    {
      class: "policy_decisions",
      kept: `${String(telemetryRetention.decisions.months)} months, with a trace id and nobody's name on them`,
      onErasure: "kept_to_its_end",
      enforcedBy: "purge_job",
      basis: recommendation,
      floors: [],
    },
    {
      class: "rights_requests",
      kept: "24 months",
      onErasure: "kept_to_its_end",
      enforcedBy: "purge_job",
      basis: `A log of each request. A closed deletion keeps a keyed hash of who asked for ${String(storePeriods.erasedRequesterDays)} days, so a message that arrives late is not taken for someone new, and then no way back to them.`,
      floors: [],
    },
    {
      class: "backups",
      kept: `As long as the host's restore window, 7 days and ${String(backupWindowDaysAtMost)} at most`,
      onErasure: "kept_to_its_end",
      enforcedBy: "host",
      basis: `After a restore, an operator replays the list of deletions by hand, with pnpm ctl rights replay-erasures: no restore runs it on its own. That list is kept outside the database, so a backup cannot hold it back: random ids and keyed hashes, no number, name or words, each kept ${String(erasureListKeptDays)} days, the longest restore window and two days to finish one.`,
      floors: [],
    },
    ...storesBesideTheConfig(market),
    ...madeAudioAtVendor(market),
  ];
}

/** A row with no floor, which a job here ends unless it says who else does. */
function row(
  retentionClass: string,
  kept: string,
  basis: string,
  onErasure: ScheduleRow["onErasure"] = "purged_at_once",
  enforcedBy: EnforcedBy = "purge_job"
): ScheduleRow {
  return {
    class: retentionClass,
    kept,
    onErasure,
    enforcedBy,
    basis,
    floors: [],
  };
}

/**
 * The stores the schedule used to leave out (PT8, PT13), each from the value the code that keeps
 * it reads: `storePeriods`, `presenceLimits` and the market's own `retention`.
 */
function storesBesideTheConfig(market: MarketConfig): readonly ScheduleRow[] {
  const { retention } = market;
  const hourMs = 3_600_000;
  const pageDays = Math.min(retention.pageDays, storePeriods.madeFileDays);
  return [
    row(
      "form_details",
      `The details you give it to fill in forms for you, such as your name, email, address and date of birth: while you keep using it, and ${String(retention.memoryIdleMonths)} months past your last message, as what it remembers is. You can change or remove any of them by asking.`,
      "So a form can be filled in without asking again."
    ),
    row(
      "made_files",
      // Reads stop at `expiresAt`; the row and its bytes go at the next nightly pass after it
      // (`purgeExpiredMadeFiles` in compose/retention-schedule.ts), so both halves are said.
      `${pageDays === storePeriods.madeFileDays ? `Pages and files it made for you: ${String(pageDays)} days at most` : `Files it made for you: ${String(storePeriods.madeFileDays)} days at most, and pages ${String(pageDays)} days`} from when each was made. After that they no longer open, and the next nightly pass deletes them. A link sent in place of a file works for ${String(storePeriods.madeFileLinkHours)} hours at most.`,
      "Long enough to come back to what it made, and no longer."
    ),
    row(
      "work_desk",
      `A card on an email it listed for you (who sent it, the subject and one line of theirs) and a draft it wrote: ${String(storePeriods.workCardHours)} hours. Disconnecting that account deletes them at once.`,
      "So a card's buttons and a draft's yes can be used, and no longer (finding 145)."
    ),
    row(
      "live_location",
      `Where you are, only while you share your live location: the newest point, until the share ends. With location history on, a point every few minutes, each for ${String(presenceLimits.historyKeepsMs / hourMs)} hours. A parking spot you ask it to remember: ${String(presenceLimits.parkedKeepsMs / hourMs)} hours. A place you send in a message stays with that message.`,
      "So a reminder for a place, and an arrival time you let it send, can work (the founders' answer F9)."
    ),
    row(
      "kept_sign_ins",
      `A site's sign-in you ask it to keep, sealed: used until the site's own sign-in ends and ${String(storePeriods.keptSignInDays)} days at most, then deleted the next time it is looked for. Saying to forget that login, or deleting everything, deletes it at once.`,
      "So a later errand on that site can carry on signed in, where a place allows it (decisions BW14 and C3F15)."
    ),
    row(
      "vault",
      "What you put in your vault, sealed under a key of your own: until you delete it, or delete everything.",
      "It is yours to keep, and nothing else ends it.",
      "purged_at_once",
      "person"
    ),
    row(
      "export_links",
      `A link to an export of your data: ${String(storePeriods.exportLinkMinutes)} minutes, and its row goes after that.`,
      "Long enough to open it on the phone it was sent to."
    ),
    row(
      "receipts",
      `A deletion's signed receipt, which names nobody: ${String(storePeriods.receiptMonths)} months, or longer while a hold a law sets, named on it, lasts.`,
      "So a deletion can be shown to have happened.",
      "kept_to_its_end"
    ),
    // `agent_mail_retired_addresses` (AMH8): one column, a keyed hash of the local part, under the
    // subject key, which the database does not hold. No user, no time, no plain address.
    row(
      "retired_mail_addresses",
      "Where the assistant has its own email address: each address it has ever given out, as a keyed check of the part before the @ and nothing else, with no name, number, account or date on it. It is kept for good, and deleting everything leaves it.",
      "So an address that was once yours is never given to anyone else, and mail meant for you never reaches a stranger who took it later (decision AMH8). The check cannot be turned back into an address, or tied to you, without a key the database does not hold.",
      "kept_to_its_end",
      "kept_for_good"
    ),
  ];
}

/**
 * When a ledger row written now ends. A market whose floor on the ledger is in force reads it as
 * a ceiling as well, so a tier that would outlast it stops there: research 5.2's reading of
 * India's rule, for counsel. A row's end is stamped on it, so this holds from the day it starts
 * and changes nothing already written. Consent stays provable for as long as it stands, because
 * that is what `consent_records` keeps, and not this row. The ledger's own table refuses anything
 * under 12 calendar months, which is 366 days across a leap day, so this counts in months too.
 */
export function auditEndsAt(
  retention: RetentionBlock | undefined,
  at: number,
  tierEnd: number
) {
  const floor = retention && floorInForce(retention, "audit", at);
  return floor === undefined
    ? tierEnd
    : Math.min(tierEnd, addMonths(at, Math.round(floor.days / daysPerMonth)));
}
