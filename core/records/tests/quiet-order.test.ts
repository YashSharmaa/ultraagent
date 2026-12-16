/**
 * Which rows a count hands back when it is asked who went quiet with no split (decision QCN21):
 * the rows gone quiet at the line rank ahead of those still in touch, and the rows hold both kinds
 * the answer speaks of, those they wrote to who went quiet and the first-time senders who have no
 * answer from them, so neither crowds the other out; a split keeps its order exactly. Every person,
 * company and address here is invented, on example domains.
 */
import { describe, expect, it } from "vitest";
import { taskCopySchema } from "../../control-plane/types";
import type { MailMessageSummary } from "../../ports/mail";
import { dayOnTheirClock, readLine } from "../lines";
import { mailRowOf } from "../normalize";
import { handedBack, quietKindOf, rosterMost, rosterOf } from "../roster";
import type { RosterRow } from "../roster";

const day = 86_400_000;
const now = Date.UTC(2026, 11, 3, 12);
const own = "sam@home.example";
const readFrom = now - 91 * day;
const quietBefore = now - 7 * day;

interface Made {
  readonly mail: ReturnType<typeof mailRowOf>[];
  readonly inTouch: readonly string[];
  readonly quiet: readonly string[];
  readonly firstTime: readonly string[];
}

/**
 * A mailbox of `inTouch` people in touch this week (two threads each, the person's reply last),
 * `quiet` people whose last word was the person's, 50 days or more ago, or, as `owed`, who wrote
 * last and wait on the person, `firstTime` people who wrote once and had no answer, and `notices`
 * no-reply alerts.
 */
function made(input: {
  readonly inTouch: number;
  readonly quiet: number;
  readonly owed?: boolean;
  readonly firstTime: number;
  readonly notices: number;
}): Made {
  let next = 0;
  const mail: ReturnType<typeof mailRowOf>[] = [];
  const message = (
    folder: "sent" | "inbox",
    thread: string,
    from: string,
    to: string,
    daysAgo: number
  ) => {
    next += 1;
    const summary: MailMessageSummary = {
      id: `o${String(next)}`,
      threadId: thread,
      from,
      to,
      subject: `About ${thread}`,
      date: new Date(now - daysAgo * day - next * 1000).toUTCString(),
      messageId: undefined,
      snippet: "",
      labels: [],
    };
    mail.push(mailRowOf(summary, folder));
  };
  const inTouch: string[] = [];
  for (let at = 0; at < input.inTouch; at += 1) {
    const address = `b${String(at)}@busy${String(at)}.example`;
    inTouch.push(address);
    const them = `Busy Person ${String(at)} <${address}>`;
    for (const step of [0, 1]) {
      const thread = `busy-${String(at)}-${String(step)}`;
      const back = step === 0 ? 40 - (at % 20) : 6 - (at % 5);
      for (const extra of [0.3, 0.2, 0.1]) {
        message("inbox", thread, them, own, back + extra);
      }
      message("sent", thread, own, address, back);
    }
  }
  const quiet: string[] = [];
  for (let at = 0; at < input.quiet; at += 1) {
    const address = `q${String(at)}@quiet${String(at)}.example`;
    quiet.push(address);
    const them = `Quiet Person ${String(at)} <${address}>`;
    const thread = `quiet-${String(at)}`;
    if (input.owed === true) {
      // The person wrote first; they wrote last, from 20 days ago back, and wait on the person.
      message("sent", thread, own, address, 30 + at / 2);
      message("inbox", thread, them, own, 20 + at / 2);
    } else {
      const back = 50 + at;
      message("inbox", thread, them, own, back + 20);
      message("sent", thread, own, address, back + 19);
      message("inbox", thread, them, own, back + 10);
      message("sent", thread, own, address, back);
    }
  }
  const firstTime: string[] = [];
  for (let at = 0; at < input.firstTime; at += 1) {
    const address = `f${String(at)}@first${String(at)}.example`;
    firstTime.push(address);
    message(
      "inbox",
      `first-${String(at)}`,
      `First Writer ${String(at)} <${address}>`,
      own,
      12 + at * 2
    );
  }
  for (let at = 0; at < input.notices; at += 1) {
    message(
      "inbox",
      `notice-${String(at)}`,
      `Bank <noreply@bank${String(at)}.example>`,
      own,
      3 + at
    );
  }
  return { mail, inTouch, quiet, firstTime };
}

function rosterFor(box: Made, more?: { split?: number; most?: number }) {
  return rosterOf({
    mail: box.mail.flatMap((row) => row ?? []),
    own: [own],
    liveFrom: readFrom,
    quietBefore,
    group: "person",
    split: more?.split,
    most: more?.most,
  });
}

/** Whether a row went quiet at the split, as QCN1 reads it. */
function quietSince(row: RosterRow) {
  return row.since?.messages === 0 && (row.meetingsSince ?? 0) === 0;
}

/** QCN1's order and cut as they stood before QCN21, for a split, which keeps them exactly. */
function qcn1Order(rows: readonly RosterRow[], most: number) {
  return rows
    .toSorted((a, b) => {
      if ((a.firstTime === true) !== (b.firstTime === true)) {
        return a.firstTime === true ? 1 : -1;
      }
      if (a.firstTime === true && b.firstTime === true) {
        return (b.last ?? 0) - (a.last ?? 0);
      }
      const waitingA = a.awaitingSince;
      const waitingB = b.awaitingSince;
      if (waitingA !== undefined || waitingB !== undefined) {
        if (waitingA === undefined) return 1;
        if (waitingB === undefined) return -1;
        if (waitingA !== waitingB) return waitingA - waitingB;
      }
      if (quietSince(a) !== quietSince(b)) return quietSince(a) ? -1 : 1;
      const weightA =
        (a.before?.threads ?? a.threads) + (a.meetingsBefore ?? a.meetings);
      const weightB =
        (b.before?.threads ?? b.threads) + (b.meetingsBefore ?? b.meetings);
      if (weightA !== weightB) return weightB - weightA;
      return (b.last ?? 0) - (a.last ?? 0);
    })
    .slice(0, most)
    .map((row) => row.key);
}

describe("who went quiet, with no split: the rows handed back (QCN21)", () => {
  it("ranks those gone quiet at the line ahead of those still in touch, and the first-time senders last", () => {
    const box = made({ inTouch: 40, quiet: 12, firstTime: 8, notices: 5 });
    const roster = rosterFor(box);
    expect(roster.rows.length).toBe(rosterMost);
    const keys = roster.rows.map((row) => row.key);
    expect(keys.slice(0, 12).toSorted()).toEqual([...box.quiet].toSorted());
    expect(keys.slice(12, 52).toSorted()).toEqual([...box.inTouch].toSorted());
    // The first-time senders, newest first, as QCN1 has them.
    expect(keys.slice(52)).toEqual(box.firstTime);
    expect(roster.leftOut.one_way).toBe(5);
  });

  it("keeps all 12 gone quiet and all 8 first-time senders in the rows where the still in touch outnumber the reach", () => {
    // The same mailbox read to half the reach, and one twice its size to the whole: either way the
    // still in touch alone would fill every row.
    const box = made({ inTouch: 40, quiet: 12, firstTime: 8, notices: 5 });
    const half = rosterFor(box, { most: rosterMost / 2 });
    const twice = made({ inTouch: 80, quiet: 24, firstTime: 16, notices: 10 });
    const whole = rosterFor(twice);
    for (const [roster, read] of [
      [half, box],
      [whole, twice],
    ] as const) {
      const keys = new Set(roster.rows.map((row) => row.key));
      expect(read.quiet.filter((key) => !keys.has(key))).toEqual([]);
      expect(read.firstTime.filter((key) => !keys.has(key))).toEqual([]);
      // Anyone they wrote to still comes first, then the first-time senders.
      const firstAt = roster.rows.findIndex((row) => row.firstTime === true);
      expect(roster.rows.slice(firstAt).every((row) => row.firstTime)).toBe(
        true
      );
    }
    expect(half.rows.length).toBe(rosterMost / 2);
    expect(whole.rows.length).toBe(rosterMost);
    // The counts stay over every row, never only those handed back; the still in touch had an
    // answer this week, so none of them is counted.
    expect(half.quiet).toEqual({ owed: 8, unanswered: 12, firstTime: 8 });
    expect(whole.quiet).toEqual({ owed: 16, unanswered: 24, firstTime: 16 });
    expect(whole.people).toBe(120);
  });

  // QCN49: a split's cut keeps the first-time senders gone quiet as QCN21 keeps them with none, so
  // its line never counts someone its rows cut; its order is QCN1's as before.
  it("keeps a split's order as before, and its cut keeps the first-time senders gone quiet as with none", () => {
    const box = made({ inTouch: 80, quiet: 24, firstTime: 16, notices: 10 });
    const split = now - 30 * day;
    const all = rosterFor(box, { split, most: Number.MAX_SAFE_INTEGER });
    const cut = rosterFor(box, { split });
    expect(all.rows.map((row) => row.key)).toEqual(
      qcn1Order(all.rows, Number.MAX_SAFE_INTEGER)
    );
    const quietFirstTime = all.rows.filter(
      (row) =>
        row.firstTime === true && quietKindOf(row, quietBefore) !== undefined
    );
    const share = quietFirstTime.slice(0, rosterMost / 2);
    const kept = new Set([
      ...share.map((row) => row.key),
      ...qcn1Order(
        all.rows.filter((row) => !share.includes(row)),
        rosterMost - share.length
      ),
    ]);
    expect(cut.rows.map((row) => row.key)).toEqual(
      all.rows.map((row) => row.key).filter((key) => kept.has(key))
    );
    expect(share.length).toBeGreaterThan(0);
    expect(cut.rows).toHaveLength(rosterMost);
  });

  it("with 100 gone quiet hands back the longest-waiting first beside the first-time senders, and the read's line counts them all", () => {
    const box = made({
      inTouch: 40,
      quiet: 100,
      owed: true,
      firstTime: 8,
      notices: 5,
    });
    const roster = rosterFor(box);
    const keys = roster.rows.map((row) => row.key);
    expect(keys.slice(0, rosterMost - 8)).toEqual(
      box.quiet.toReversed().slice(0, rosterMost - 8)
    );
    expect(keys.slice(rosterMost - 8)).toEqual(box.firstTime);
    expect(roster.people).toBe(148);
    expect(roster.quiet).toEqual({ owed: 108, unanswered: 0, firstTime: 8 });
    const copy = taskCopySchema.parse({});
    const line = readLine({
      read: {
        source: "mail",
        account: "Gmail",
        counts: { wrote: 0, came: 0 },
        reach: { from: readFrom, until: now },
        complete: true,
        quiet: { ...roster.quiet, days: 7 },
      },
      words: copy.recordsRead,
      day: (at) => dayOnTheirClock(at, "UTC", "au"),
      today: "today",
      now,
    });
    expect(line).toContain(
      "Gone quiet for 7 days or more: 108 wrote to you and have no answer from you (8 of them you have never written to)"
    );
  });

  it("hands back from every row exactly what the count hands back, for the screen to read first", () => {
    for (const box of [
      made({ inTouch: 80, quiet: 24, firstTime: 16, notices: 10 }),
      made({ inTouch: 10, quiet: 5, firstTime: 70, notices: 0 }),
      made({ inTouch: 40, quiet: 100, owed: true, firstTime: 8, notices: 5 }),
    ]) {
      const all = rosterFor(box, { most: Number.MAX_SAFE_INTEGER });
      expect(
        handedBack(all.rows, {
          most: rosterMost,
          split: undefined,
          quietBefore,
        }).map((row) => row.key)
      ).toEqual(rosterFor(box).rows.map((row) => row.key));
    }
  });

  it("fills from the other side where one is short: 70 first-time senders take half the rows, never all", () => {
    const roster = rosterFor(
      made({ inTouch: 10, quiet: 5, firstTime: 70, notices: 0 })
    );
    expect(roster.rows.filter((row) => row.firstTime).length).toBe(45);
    expect(roster.rows.filter((row) => row.firstTime !== true).length).toBe(15);
  });
});

describe("who is still in touch is never gone quiet (QCN24)", () => {
  /**
   * `stale` people written with this week whose old thread ended with their word 20 days ago,
   * `renewed` people who answered the person's mail of 50 days ago in a new thread two days ago,
   * and `quiet` people whose last word was the person's, 60 days ago.
   */
  function mailbox(stale: number, renewed: number, quiet: number) {
    let next = 0;
    const mail: ReturnType<typeof mailRowOf>[] = [];
    const message = (
      folder: "sent" | "inbox",
      thread: string,
      from: string,
      to: string,
      daysAgo: number
    ) => {
      next += 1;
      mail.push(
        mailRowOf(
          {
            id: `s${String(next)}`,
            threadId: thread,
            from,
            to,
            subject: `About ${thread}`,
            date: new Date(now - daysAgo * day - next * 1000).toUTCString(),
            messageId: undefined,
            snippet: "",
            labels: [],
          },
          folder
        )
      );
    };
    for (let at = 0; at < stale; at += 1) {
      const address = `s${String(at)}@stale${String(at)}.example`;
      const them = `Stale Person <${address}>`;
      message("inbox", `stale-${String(at)}-old`, them, own, 20);
      message("inbox", `stale-${String(at)}-new`, them, own, 2.1);
      message("sent", `stale-${String(at)}-new`, own, address, 2);
    }
    for (let at = 0; at < renewed; at += 1) {
      const address = `r${String(at)}@renewed${String(at)}.example`;
      message("sent", `renewed-${String(at)}-old`, own, address, 50);
      message(
        "inbox",
        `renewed-${String(at)}-new`,
        `Renewed Person <${address}>`,
        own,
        2
      );
    }
    const gone: string[] = [];
    for (let at = 0; at < quiet; at += 1) {
      const address = `q${String(at)}@gone${String(at)}.example`;
      gone.push(address);
      message(
        "inbox",
        `gone-${String(at)}`,
        `Gone Person <${address}>`,
        own,
        65
      );
      message("sent", `gone-${String(at)}`, own, address, 60);
    }
    return { mail, gone };
  }

  it("ranks and counts only those with nothing either way since the line", () => {
    const { mail, gone } = mailbox(40, 30, 5);
    const roster = rosterOf({
      mail: mail.flatMap((row) => row ?? []),
      own: [own],
      liveFrom: readFrom,
      quietBefore,
      group: "person",
    });
    expect(roster.people).toBe(75);
    // Those gone quiet lead and are in the rows; 70 still in touch neither outrank nor crowd them.
    expect(
      roster.rows
        .slice(0, 5)
        .map((row) => row.key)
        .toSorted()
    ).toEqual(gone.toSorted());
    expect(roster.quiet).toEqual({ owed: 0, unanswered: 5, firstTime: 0 });
    expect(
      handedBack(roster.rows, {
        most: 3,
        split: undefined,
        quietBefore,
      }).every((row) => gone.includes(row.key))
    ).toBe(true);
  });
});
