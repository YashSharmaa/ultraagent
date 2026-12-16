/**
 * One history read feeds every mail consumer (round 7, R7-1 to R7-4): a pushed mailbox is read once
 * per look, and each consumer takes from that one batch exactly what its own history read from its
 * own counter would have given it, or reads on its own where the batch cannot say (it missed a
 * look, the batch came from a search, it has no counter yet). Between looks a consumer that has had
 * everything up to the mailbox's counter reads nothing at all, and the deadline a chaser keeps is
 * read fresh. Since round 7's cold check, only while its pushes are known to come and nothing
 * announced waits on a look, and through looks that found no new mail. Pure; every id and counter
 * is made up.
 */
import { describe, expect, it } from "vitest";
import {
  batchFor,
  counterAtLeast,
  coveredFrom,
  laterCounter,
  pushCovers,
  unannounced,
} from "../batch";
import type { MailBatch } from "../batch";
import { chaseDueNow } from "../chase";
import type { MailSeen } from "../check";

const seen = (id: string, addedIn?: string): MailSeen => ({
  id,
  threadId: `t-${id}`,
  from: '"Ana" <ana@sender.test.invalid>',
  subject: "Re: the quote",
  date: "Thu, 26 Nov 2026 10:00:00 +0000",
  addedIn,
});

const batch: MailBatch = {
  mail: [seen("m1", "910"), seen("m2", "920"), seen("m3")],
  from: "900",
  through: "930",
};

describe("change counters (R7-2)", () => {
  it("compares counters as the numbers they are, never as text", () => {
    expect(counterAtLeast("1000", "999")).toBe(true);
    expect(counterAtLeast("999", "1000")).toBe(false);
    expect(counterAtLeast("12345678901234567890", "12345678901234567889")).toBe(
      true
    );
    expect(counterAtLeast("900", "900")).toBe(true);
    // Anything that is not a counter is never at or past one.
    expect(counterAtLeast("9x", "1")).toBe(false);
    expect(counterAtLeast("", "1")).toBe(false);
  });

  it("keeps the later counter, and never goes back", () => {
    expect(laterCounter("920", "910")).toBe("920");
    expect(laterCounter("910", "1000")).toBe("1000");
    expect(laterCounter(undefined, "910")).toBe("910");
    expect(laterCounter("910", undefined)).toBe("910");
    expect(laterCounter(undefined, undefined)).toBeUndefined();
  });
});

describe("what one read hands each consumer (R7-2)", () => {
  it("hands a consumer at the batch's start everything in it", () => {
    expect(batchFor(batch, "900")?.map(({ id }) => id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
  });

  it("hands a consumer further on only what came after its own counter", () => {
    // Its own read from 910 would have read m2 and the one with no counter.
    expect(batchFor(batch, "910")?.map(({ id }) => id)).toEqual(["m2", "m3"]);
    expect(batchFor(batch, "930")?.map(({ id }) => id)).toEqual(["m3"]);
  });

  it("serves no consumer that missed a look: it reads on its own", () => {
    // Its counter is before the batch's start: what came between is in no batch here.
    expect(batchFor(batch, "899")).toBeUndefined();
  });

  it("serves no consumer with no counter yet, and nobody from a search's batch", () => {
    expect(batchFor(batch, undefined)).toBeUndefined();
    expect(batchFor({ ...batch, from: undefined }, "900")).toBeUndefined();
    expect(batchFor(undefined, "900")).toBeUndefined();
  });
});

describe("a poll between looks reads nothing (R7-3)", () => {
  const now = Date.parse("2026-11-26T12:00:00Z");
  const hourMs = 60 * 60_000;
  const cover = {
    historyId: "930",
    readAt: now - hourMs,
    expiresAt: now + 3 * 24 * hourMs,
    pushesCome: true,
    lookOwed: false,
  };
  const safetyMs = 6 * hourMs;

  it("skips the read of a consumer that has had everything up to the mailbox's counter", () => {
    expect(pushCovers({ cover, counter: "930", now, safetyMs })).toBe(true);
    expect(pushCovers({ cover, counter: "940", now, safetyMs })).toBe(true);
  });

  it("reads where the consumer is behind the mailbox, or has no counter", () => {
    expect(pushCovers({ cover, counter: "929", now, safetyMs })).toBe(false);
    expect(pushCovers({ cover, counter: undefined, now, safetyMs })).toBe(
      false
    );
  });

  it("reads where nothing pushed reads the mailbox now", () => {
    expect(
      pushCovers({ cover: undefined, counter: "930", now, safetyMs })
    ).toBe(false);
    // No look read it through for longer than the safety read's wait.
    expect(
      pushCovers({
        cover: { ...cover, readAt: now - safetyMs - 1 },
        counter: "930",
        now,
        safetyMs,
      })
    ).toBe(false);
    expect(
      pushCovers({
        cover: { ...cover, readAt: undefined },
        counter: "930",
        now,
        safetyMs,
      })
    ).toBe(false);
    // Google's watch has ended: no push comes.
    expect(
      pushCovers({
        cover: { ...cover, expiresAt: now },
        counter: "930",
        now,
        safetyMs,
      })
    ).toBe(false);
  });

  // Round 7's cold check: a mailbox whose pushes stopped looked the same as a quiet one.
  it("reads where nothing proves its pushes come, or something announced waits on a look", () => {
    // No ping since its watch began, or since a safety read found mail none announced.
    expect(
      pushCovers({
        cover: { ...cover, pushesCome: false },
        counter: "930",
        now,
        safetyMs,
      })
    ).toBe(false);
    // A ping owed a look (one past the cap among them), or a push look has not read it through.
    expect(
      pushCovers({
        cover: { ...cover, lookOwed: true },
        counter: "930",
        now,
        safetyMs,
      })
    ).toBe(false);
  });

  it("keeps a consumer at the last hand-out covered through looks that found no new mail", () => {
    // Reads, labels and archives moved the counter from 930 to 990 and added nothing.
    const quiet = { ...cover, historyId: "990", handedThrough: "930" };
    expect(coveredFrom(quiet)).toBe("930");
    expect(pushCovers({ cover: quiet, counter: "930", now, safetyMs })).toBe(
      true
    );
    expect(pushCovers({ cover: quiet, counter: "960", now, safetyMs })).toBe(
      true
    );
    // One behind the hand-out still missed mail no batch it will be handed holds.
    expect(pushCovers({ cover: quiet, counter: "929", now, safetyMs })).toBe(
      false
    );
    expect(coveredFrom(cover)).toBe("930");
  });
});

describe("mail no ping announced (round 7's cold check)", () => {
  const now = Date.parse("2026-11-26T12:00:00Z");
  const hourMs = 60 * 60_000;
  const minuteMs = 60_000;
  const came = (id: string, at: number, labels = ["INBOX"]): MailSeen => ({
    ...seen(id),
    labels,
    receivedAt: at,
  });

  it("names inbox mail that came after the last read through, a while ago, with no ping since", () => {
    const missed = unannounced({
      mail: [
        came("m1", now - 3 * hourMs),
        // Seconds old: its ping may still be on its way.
        came("m2", now - minuteMs),
        // Spam and mail a filter kept out of the inbox never ping.
        came("m3", now - 2 * hourMs, ["SPAM"]),
        came("m4", now - 2 * hourMs, ["CATEGORY_UPDATES"]),
        // Read through already by the last look.
        came("m5", now - 7 * hourMs),
      ],
      pingedAt: now - 8 * hourMs,
      readAt: now - 6 * hourMs,
      startedAt: now,
      graceMs: 5 * minuteMs,
    });
    expect(missed.map(({ id }) => id)).toEqual(["m1"]);
  });

  it("names none where a ping came after the mail, or where none ever came but the mail is fresh", () => {
    const mail = [came("m1", now - 3 * hourMs)];
    const after = {
      mail,
      pingedAt: now - 2 * hourMs,
      readAt: now - 6 * hourMs,
      startedAt: now,
      graceMs: 5 * minuteMs,
    };
    expect(unannounced(after)).toEqual([]);
    expect(
      unannounced({ ...after, pingedAt: undefined }).map(({ id }) => id)
    ).toEqual(["m1"]);
    expect(
      unannounced({ ...after, pingedAt: undefined, mail: [came("m9", now)] })
    ).toEqual([]);
  });
});

describe("a chaser's deadline is read fresh (R7-3)", () => {
  const at = Date.parse("2026-11-27T09:00:00Z");
  const target = {
    kind: "reply" as const,
    from: "ana@sender.test.invalid",
    chase: { at, sentAt: at - 3 * 24 * 60 * 60_000 },
  };

  it("is due at its time until it fires or closes", () => {
    expect(chaseDueNow(target, {}, at - 1)).toBe(false);
    expect(chaseDueNow(target, {}, at)).toBe(true);
    expect(
      chaseDueNow(
        target,
        { reply: { since: 0, seen: [], chase: { firedAt: at } } },
        at + 1
      )
    ).toBe(false);
    expect(
      chaseDueNow(
        target,
        {
          reply: {
            since: 0,
            seen: [],
            chase: { closedBy: "replied", closedAt: at - 5 },
          },
        },
        at + 1
      )
    ).toBe(false);
  });

  it("is never due on a watch with no chase", () => {
    expect(
      chaseDueNow({ kind: "reply", from: "ana@sender.test.invalid" }, {}, at)
    ).toBe(false);
  });
});
