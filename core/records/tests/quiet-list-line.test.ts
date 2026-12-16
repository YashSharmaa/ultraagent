/**
 * The answer's list and the read line's count come from the same rows by the same test (QCN43):
 * a line once counted people gone quiet both ways while the answer listed one. For any mailbox, with a split or none, the
 * people the count lists plus the rest it counts are exactly the people its line counts as gone
 * quiet, each once, and the list names every one of them up to its cap. Made-up mailboxes, drawn
 * from a seeded generator so a failure names its seed. Every address is on an example domain.
 */
import { describe, expect, it } from "vitest";
import type { MailMessageSummary } from "../../ports/mail";
import { mailRowOf } from "../normalize";
import { listedOf, quietKindOf, rosterOf } from "../roster";
import type { RosterRow } from "../roster";

const day = 86_400_000;
const now = Date.UTC(2026, 11, 3, 11);
const own = "pat@home.example";
const quietBefore = now - 7 * day;
const most = 10;

/** A small seeded generator (mulberry32), so every mailbox can be made again from its seed. */
function generator(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * A mailbox of people each with a few threads, every way a thread can end: their word last or the
 * person's, recent or old, some who only wrote once, some written to and never answering, some in
 * touch this week, so one person may owe a reply in one thread and wait on one in another.
 */
function mailboxOf(seed: number) {
  const random = generator(seed);
  const people = 3 + Math.floor(random() * 80);
  const messages: MailMessageSummary[] = [];
  let next = 0;
  const message = (at: number, from: string, to: string, thread: string) => {
    next += 1;
    messages.push({
      id: `m${String(next)}`,
      threadId: thread,
      from,
      to,
      subject: `About ${thread}`,
      date: new Date(at).toUTCString(),
      messageId: undefined,
      snippet: "",
      labels: from === own ? ["SENT"] : ["INBOX"],
    });
  };
  for (let person = 0; person < people; person += 1) {
    const address = `p${String(person)}@firm${String(person)}.example`;
    const them = `Person ${String(person)} <${address}>`;
    const threads = 1 + Math.floor(random() * 3);
    const onlyTheyWrote = random() < 0.25;
    for (let one = 0; one < threads; one += 1) {
      const thread = `t-${String(person)}-${String(one)}`;
      let at = now - Math.floor(random() * 85 + 1) * day;
      const words = 1 + Math.floor(random() * 4);
      let theirs = onlyTheyWrote || random() < 0.5;
      for (let word = 0; word < words && at < now; word += 1) {
        if (theirs || onlyTheyWrote) message(at, them, own, thread);
        else message(at, own, address, thread);
        theirs = !theirs;
        at += Math.floor(random() * 20 + 1) * day;
      }
    }
  }
  return messages;
}

/** How many of these rows are first-time senders. */
const firstTimeOf = (rows: readonly RosterRow[]) =>
  rows.filter((row) => row.firstTime === true).length;

const asRows = (messages: readonly MailMessageSummary[]) =>
  messages.flatMap((message) => {
    const row = mailRowOf(message, message.from === own ? "sent" : "inbox");
    return row === undefined ? [] : [row];
  });

describe("the answer's list and the read line's count agree, for any mailbox (QCN43)", () => {
  for (const split of [undefined, "at the window's first day", "a month in"]) {
    it(`names every person the line counts as gone quiet, up to the list's cap, each once, ${split ?? "with no split"}`, () => {
      for (let seed = 1; seed <= 300; seed += 1) {
        const mail = asRows(mailboxOf(seed));
        const from = now - 91 * day;
        const at =
          split === undefined
            ? undefined
            : split === "a month in"
              ? from + 30 * day
              : from;
        const roster = rosterOf({
          mail,
          own: [own],
          liveFrom: from,
          quietBefore,
          split: at,
          group: "person",
        });
        const { quiet, listed } = listedOf(roster.rows, {
          most,
          split: at,
          quietBefore,
        });
        const counted = roster.quiet.owed + roster.quiet.unanswered;
        const label = `seed ${String(seed)}, ${split ?? "no split"}`;
        // Each person the line counts is one row gone quiet one way: the two counts add up to them,
        // over every row, past the most a read hands back.
        const goneQuiet = rosterOf({
          mail,
          own: [own],
          liveFrom: from,
          quietBefore,
          split: at,
          group: "person",
          most: Number.MAX_SAFE_INTEGER,
        }).rows.filter((row) => quietKindOf(row, quietBefore) !== undefined);
        expect({ label, counted }).toEqual({
          label,
          counted: goneQuiet.length,
        });
        // The list names them all up to its cap; the answer says the rest as more, from the count
        // (`countedList` in the hand-back), so its names and its "more" add up to the line's count.
        expect({ label, listed: listed.length }).toEqual({
          label,
          listed: Math.min(counted, most),
        });
        // Both kinds, with a split too: the first-time senders gone quiet keep their share of a
        // list too short for everyone (QCN21), as the line counts them.
        const share = Math.min(firstTimeOf(quiet), Math.floor(most / 2));
        const others = quiet.length - firstTimeOf(quiet);
        expect({ label, firstTime: firstTimeOf(listed) }).toEqual({
          label,
          firstTime:
            quiet.length <= most
              ? firstTimeOf(quiet)
              : Math.min(
                  firstTimeOf(quiet),
                  share + Math.max(0, most - others - share)
                ),
        });
        // Only people gone quiet, each once.
        expect(listed.every((row) => quiet.includes(row))).toBe(true);
        expect(new Set(listed).size).toBe(listed.length);
      }
    });
  }
});
