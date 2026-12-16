/**
 * An errand's case card (er-r4, EC1; plan round 4): one card per errand watch, one row per party
 * the person's mail went To or copied, each at its furthest step (sent, got it with their reference
 * and when they promised an answer, part answered, asking something of them, answered with a gist
 * of 120 characters or fewer, can't help, didn't get through), and a note for anyone else on the
 * thread and for any mail that claimed a party's name without the proof that places a reply ("not
 * treated as theirs", EC3). Drawn here from the watch's target and log alone, every time (I3): the
 * card is never a second record of anything, so whichever look draws it draws the same thing.
 *
 * And the rider (EC2): what the notify gate kept quiet since the last message, said as one more
 * line on the next one where the card cannot show it in place (a channel with no edits, or Linq
 * past its 15 minutes or 5 edits). Typed fields only, as every errand line is (AE6). Pure.
 */
import { drawChecklist } from "../living/checklist";
import type { ChecklistRow } from "../living/checklist";
import { shownWords } from "./check";
import {
  domainOfAddress as domainOf,
  errandStanding,
  isAnswer,
  namedParties,
  openMailbox,
  registrableDomain,
} from "./errand";
import type {
  ErrandReading,
  ErrandStanding,
  ErrandWatchTarget,
  ToldReading,
} from "./errand";
import type { MonitorCopy, MonitorState } from "./model";
import { fill, refShown, timeShown } from "./words";

/** The most notes a card carries under its heading, and the most items a rider names. */
const notesMost = 4;
const riderMost = 3;

/** A party as its row says it: the name its machine signed with, its domain's word, or its address. */
function partyName(address: string, signed: string | undefined) {
  if (signed !== undefined) return signed;
  const domain = registrableDomain(domainOf(address));
  if (domain === undefined || openMailbox(domain)) {
    return shownWords(address, 60) ?? address;
  }
  const word = domain.split(".")[0] ?? domain;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function tickOf(input: {
  readonly reading: ErrandReading | undefined;
  readonly ref: string | undefined;
  readonly dueAt: number | undefined;
  readonly copy: MonitorCopy;
  readonly zone: string;
  readonly now: number;
}): Pick<ChecklistRow, "state" | "tick"> {
  const { reading, copy } = input;
  if (reading === undefined)
    return { state: "running", tick: copy.errandCardSent };
  const gist = reading.gist;
  const withGist = (template: string, bare: string) =>
    gist === undefined ? bare : fill(template, { gist });
  switch (reading.kind) {
    case "bounce":
      return { state: "failed", tick: copy.errandCardBounce };
    case "declined":
      return {
        state: isAnswer(reading) ? "done" : "running",
        tick: withGist(copy.errandCardDeclined, copy.errandCardDeclinedNoGist),
      };
    case "needs_you":
      return {
        state: "waiting",
        tick: withGist(copy.errandCardNeedsYou, copy.errandCardNeedsYouNoGist),
      };
    case "partial":
      return {
        state: "running",
        tick: withGist(copy.errandCardPartial, copy.errandCardPartialNoGist),
      };
    case "away":
      return { state: "running", tick: copy.errandCardAway };
    case "acknowledged": {
      const ref = refShown(input.ref, copy);
      return {
        state: "running",
        tick:
          input.dueAt === undefined
            ? fill(copy.errandCardAck, { ref })
            : fill(copy.errandCardAckDue, {
                ref,
                due: timeShown(
                  new Date(input.dueAt).toISOString(),
                  input.zone,
                  input.now
                ),
              }),
      };
    }
    case "answer":
      break;
  }
  return {
    state: isAnswer(reading) ? "done" : "running",
    tick: withGist(copy.errandCardAnswered, copy.errandCardAnsweredNoGist),
  };
}

/** What the card shows, and the keys of the quiet readings it shows (marked shown once it lands). */
export interface ErrandCardRender {
  readonly text: string;
  /** The same: the card has no clock, so any change is news. */
  readonly content: string;
  readonly settled: boolean;
  /** The quiet readings this card shows, by key (EC2): only those it actually displays (er-fix). */
  readonly shows: readonly string[];
}

/** A note under the card's heading, and the quiet readings it displays. */
interface CardNote {
  /** Who and what it is about, so two readings of one note are one note. */
  readonly id: string;
  readonly kind: "provisional" | "claimed" | "someone_else";
  readonly told?: ToldReading | undefined;
  readonly keys: string[];
}

/**
 * Whether a party's row, which shows its newest step, also displays an earlier step's content
 * (er-esc, EG7): only an acknowledgement under an acknowledgement's row, whose reference (if it gave
 * one) is the reference the row shows and, on a To row, whose promise (if it gave one) is the time
 * the row shows (a CC row never shows a promise, nor does a rider), and an away notice under an
 * away row. Anything else is not on the row, and stays owed (I2).
 */
function rowDisplays(input: {
  readonly earlier: ErrandReading;
  readonly newest: ErrandReading;
  readonly ref: string | undefined;
  /** The promise the row shows: only a To row shows one. */
  readonly due?: { readonly at: number | undefined } | undefined;
}) {
  const { earlier, newest } = input;
  if (earlier.kind === "away") return newest.kind === "away";
  if (earlier.kind !== "acknowledged" || newest.kind !== "acknowledged") {
    return false;
  }
  return (
    (earlier.ref === undefined || earlier.ref === input.ref) &&
    (input.due === undefined ||
      earlier.promisedBy === undefined ||
      earlier.promisedBy === input.due.at)
  );
}

/**
 * The card's parts as the watch stands, with no words yet: each party's row and the reading it
 * shows, and the notes in order, each with the readings it displays, cut at `notesMost`.
 */
function cardParts(target: ErrandWatchTarget, state: MonitorState) {
  const standing = errandStanding(target, state);
  const byParty = new Map<string, ToldReading[]>();
  for (const told of standing.told) {
    if (told.party === undefined) continue;
    byParty.set(told.party, [...(byParty.get(told.party) ?? []), told]);
  }
  const displayed = new Set<string>();
  const rows = standing.parties.map((party) => {
    const address = party.address.toLowerCase();
    const since = (byParty.get(address) ?? []).filter(
      ({ reading }) => reading.at >= party.askedAt
    );
    const answered = since.findLast(({ reading }) => isAnswer(reading));
    const newest = answered ?? since.at(-1);
    // A row is its party's furthest step: it shows that reading. An earlier step counts as shown
    // only where the row displays its content too (er-esc, EG7): an acknowledgement's reference and
    // promise under a row that still says "got it" with that reference and that promise, or an away
    // notice under a row that says away. An away notice never shows an earlier reference, and an
    // answer's row shows no reference at all; a later step past an answer is not on it (I2).
    if (newest !== undefined) {
      displayed.add(newest.key);
      const due = party.role === "to" ? { at: party.promisedBy } : undefined;
      for (const told of since) {
        if (told.key === newest.key || told.reading.at > newest.reading.at) {
          continue;
        }
        if (
          rowDisplays({
            earlier: told.reading,
            newest: newest.reading,
            ref: party.ref,
            due,
          })
        ) {
          displayed.add(told.key);
        }
      }
    }
    return { party, newest };
  });
  const notes: CardNote[] = [];
  // The provisional reading, labelled, until a party's own word is in (er-r56, plan round 5).
  if (state.reply?.errand?.provisional !== undefined && !standing.toAnswered) {
    notes.push({ id: "provisional", kind: "provisional", keys: [] });
  }
  for (const told of standing.told) {
    if (told.from !== "claimed" && told.from !== "someone_else") continue;
    const id =
      told.from === "claimed"
        ? `claimed:${told.reading.who}:${registrableDomain(domainOf(told.reading.from)) ?? ""}`
        : `someone_else:${told.reading.who}`;
    const same = notes.find((note) => note.id === id);
    if (same === undefined) {
      notes.push({ id, kind: told.from, told, keys: [told.key] });
    } else {
      same.keys.push(told.key);
    }
  }
  // Only the notes the card has room for are on it: any past the cap stay owed, for the next line's
  // rider or the end line (er-fix, I2).
  const shownNotes = notes.slice(0, notesMost);
  for (const note of shownNotes) {
    for (const key of note.keys) displayed.add(key);
  }
  const shows = standing.quiet
    .map(({ key }) => key)
    .filter((key) => displayed.has(key));
  return { standing, rows, notes: shownNotes, shows };
}

/**
 * The quiet readings a card drawn now would display, by key (er-fix): what a line's rider leaves to
 * the card where one lives, so a reading past the card's notes still rides a line. Pure.
 */
export function errandCardShows(
  target: ErrandWatchTarget,
  state: MonitorState
): ReadonlySet<string> {
  return new Set(cardParts(target, state).shows);
}

/**
 * The card as the watch stands (EC1): its heading, the notes, one row per party. `ended` once the
 * watch is over, when it settles and takes no more changes.
 */
export function drawErrandCard(input: {
  readonly target: ErrandWatchTarget;
  readonly state: MonitorState;
  readonly copy: MonitorCopy;
  readonly zone: string;
  readonly now: number;
  readonly ended: boolean;
}): ErrandCardRender {
  const { target, state, copy } = input;
  const parts = cardParts(target, state);
  const named = namedParties(target, state);
  const rows = parts.rows.map(({ party, newest }): ChecklistRow => {
    const address = party.address.toLowerCase();
    const who = partyName(
      party.address,
      named.find((each) => each.address.toLowerCase() === address)?.shown
    );
    return {
      text: fill(party.role === "to" ? copy.errandCardTo : copy.errandCardCc, {
        who,
      }),
      ...tickOf({
        reading: newest?.reading,
        ref: party.ref,
        dueAt: party.role === "to" ? party.promisedBy : undefined,
        copy,
        zone: input.zone,
        now: input.now,
      }),
      actions: [],
    };
  });
  const provisional = state.reply?.errand?.provisional;
  const notes = parts.notes.flatMap((note) => {
    if (note.kind === "provisional") {
      return provisional === undefined
        ? []
        : [
            fill(copy.errandCardProvisional, {
              text: provisional.text.replace(/[.\s]+$/u, ""),
              site: provisional.site,
            }),
          ];
    }
    const reading = note.told?.reading;
    if (reading === undefined) return [];
    return [
      note.kind === "claimed"
        ? fill(copy.errandCardClaimed, {
            who: reading.who,
            domain: registrableDomain(domainOf(reading.from)) ?? "another",
          })
        : fill(copy.errandCardOther, { who: reading.who }),
    ];
  });
  const subject = shownWords(target.errand.subject, 80);
  const drawn = drawChecklist(
    {
      tag: "errand00",
      kind: "card",
      heading:
        subject === undefined
          ? copy.errandCardHeadingNoSubject
          : fill(copy.errandCardHeading, { subject }),
      notes,
      rows,
    },
    { buttons: false }
  );
  const text = input.ended
    ? `${drawn.text}\n\n${copy.errandCardEnded}`
    : drawn.text;
  return {
    text,
    content: text,
    settled: input.ended,
    shows: parts.shows,
  };
}

/**
 * One quiet reading as a rider names it, never with a date (er-del, EL1): an acknowledgement with
 * a promise other than the one told has its own line (EJ2), so a quiet one only repeats a told
 * date, and saying it here could only repeat or contradict it.
 */
function riderItem(
  told: ToldReading,
  standing: ErrandStanding,
  copy: MonitorCopy
) {
  const { reading } = told;
  if (told.from === "claimed") {
    return fill(copy.errandRiderClaimed, {
      who: reading.who,
      domain: registrableDomain(domainOf(reading.from)) ?? "another",
    });
  }
  if (reading.kind === "away")
    return fill(copy.errandRiderAway, { who: reading.who });
  const party = standing.parties.find(
    ({ address }) => address.toLowerCase() === told.party
  );
  return fill(copy.errandRiderAck, {
    who: reading.who,
    ref: refShown(reading.ref ?? party?.ref, copy),
  });
}

/**
 * The quiet readings a rider names (er-ship, EI3): its first three, in arrival order. Only these
 * are shown by the line it rides; those its "{{count}} more" counts are not, and stay owed to the
 * next line or the card.
 */
export function riderNamed(quiet: readonly ToldReading[]) {
  return quiet.slice(0, riderMost);
}

/**
 * What the notify gate kept quiet, as the one rider the next message carries (EC2; critic low 20:
 * at most one): its first three, in arrival order (`riderNamed`), and how many more. Undefined when
 * there is none.
 */
export function errandRider(
  quiet: readonly ToldReading[],
  standing: ErrandStanding,
  copy: MonitorCopy
) {
  if (quiet.length === 0) return undefined;
  const items = riderNamed(quiet).map((told) =>
    riderItem(told, standing, copy)
  );
  if (quiet.length > riderMost) {
    items.push(
      fill(copy.errandRiderMore, { count: String(quiet.length - riderMost) })
    );
  }
  return fill(copy.errandRider, { items: items.join("; ") });
}
