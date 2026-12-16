/**
 * A count over a real mailbox comes back whole (decision LQC2), on a fake Gmail that keeps Google's
 * own quota: 6,000 units a user a minute, each request priced by Gmail's table (read 2026-12-02),
 * and a 429 with Google's error body and no named wait one past it. A live count over three months
 * read about 270 messages' headers in its first 28 seconds, was turned away for the rest of
 * that minute, and stopped short after 11 tries again. Here the adapter keeps under the quota by
 * itself, so the same read meets no 429 at all. Every message is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ctl } from "@core/ports/common";
import {
  fakeGmailWithLimits,
  googleUnitsOf,
  limited,
} from "@tests/helpers/fake-gmail-limits";
import { mailGoogleDefinition } from "../definition";
import { gmailUnitsOf } from "../port";

const access = { accessToken: "ya29.fake-quota" };

function portOn(fake: ReturnType<typeof fakeGmailWithLimits>) {
  return mailGoogleDefinition.create({
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch: fake.fetch,
  });
}

function ctlOf(): Ctl & { retries: string[] } {
  const retries: string[] = [];
  return {
    market: "us",
    signal: new AbortController().signal,
    noteRetry: (reason) => {
      retries.push(reason);
    },
    retries,
  };
}

async function onFakeClock<T>(work: Promise<T>) {
  const settled = work.then(
    (value) => ({ ok: true as const, value }),
    (cause: unknown) => ({ ok: false as const, cause })
  );
  await vi.runAllTimersAsync();
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(Date.parse("2026-12-02T03:17:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Gmail's quota units, request by request (LQC2)", () => {
  it.each([
    ["GET", "/messages?q=in%3Asent&maxResults=250"],
    ["GET", "/messages/m1?format=metadata&metadataHeaders=From"],
    ["GET", "/messages/m1?format=full"],
    ["GET", "/threads/t1?format=full"],
    ["GET", "/threads/t1?format=metadata"],
    ["POST", "/messages/send"],
  ])("prices %s %s as Google does", (method, path) => {
    expect(gmailUnitsOf(method, path)).toBe(
      googleUnitsOf(
        method,
        new URL(`https://gmail.googleapis.com/gmail/v1/users/me${path}`)
      )
    );
  });
});

describe("a count over three months of an ordinary mailbox (LQC2)", () => {
  it("reads every one of 500 messages' headers a side whole, with no 429 and under Google's minute", async () => {
    const fake = fakeGmailWithLimits({
      messages: 500,
      concurrent: 4,
      latencyMs: 60,
      unitsPerMinute: 6000,
    });
    const port = portOn(fake);
    const ctl = ctlOf();
    // Both sides, as `tally` reads them: the sent side and the inbox, headers alone.
    const result = await onFakeClock(
      Promise.all(
        ["in:sent", "in:inbox"].map((text) =>
          port.search(
            {
              access,
              text,
              maxResults: 500,
              headersOnly: true,
              partial: true,
            },
            ctl
          )
        )
      )
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const side of result.value) {
      expect(side).toHaveLength(500);
      expect(side.unreadIds).toEqual([]);
      expect(side.wholeFirst).toBeUndefined();
    }
    expect(fake.limitedCount()).toBe(0);
    expect(ctl.retries).toEqual([]);
    expect(fake.peakMinuteUnits()).toBeLessThanOrEqual(6000);
  });
});

const outgoing = {
  to: ["ana@mail.example"],
  cc: [],
  bcc: [],
  subject: "Friday",
  body: "Friday works for me.",
  idempotencyId: "lqc7-send-1",
};

/** A count of 500 messages' headers on the inbox side, as `tally` reads it, under `ctl`. */
function countOn(
  port: ReturnType<typeof portOn>,
  who: { readonly accessToken: string; readonly accountRef?: string },
  ctl: Ctl
) {
  return port.search(
    {
      access: who,
      text: "in:inbox",
      maxResults: 500,
      headersOnly: true,
      partial: true,
    },
    ctl
  );
}

describe("a person's own request while a count reads their mailbox (LQC7)", () => {
  it("sends what they said yes to at once, inside a chaser's 20 seconds, while the count reads on", async () => {
    const fake = fakeGmailWithLimits({
      messages: 500,
      concurrent: 4,
      latencyMs: 60,
      unitsPerMinute: 6000,
    });
    const port = portOn(fake);
    const count = countOn(port, access, ctlOf());
    // The count has filled what background work may take of the minute.
    await vi.advanceTimersByTimeAsync(10_000);
    const askedAt = Date.now();
    const send = port.send(
      { access, mail: outgoing },
      { ...ctlOf(), deadlineAt: askedAt + 20_000 }
    );
    const both = await onFakeClock(Promise.all([send, count]));
    expect(both.ok).toBe(true);
    const sent = fake.seen.find((hit) => hit.path.endsWith("/messages/send"));
    expect(sent?.status).toBe(200);
    // On the wire within a moment of being asked, not after the count's minute.
    expect((sent?.at ?? Infinity) - askedAt).toBeLessThan(2000);
    expect(fake.limitedCount()).toBe(0);
  });

  it("reads what their chat turn waits on ahead of the count's reads", async () => {
    const fake = fakeGmailWithLimits({
      messages: 500,
      concurrent: 4,
      latencyMs: 60,
      unitsPerMinute: 6000,
    });
    const port = portOn(fake);
    const count = countOn(port, access, ctlOf());
    await vi.advanceTimersByTimeAsync(10_000);
    const askedAt = Date.now();
    let answeredAt = Infinity;
    const turnRead = port
      .search(
        { access, text: "from:ana", maxResults: 10, headersOnly: true },
        { ...ctlOf(), personWaiting: true }
      )
      .then((found) => {
        answeredAt = Date.now();
        return found;
      });
    const both = await onFakeClock(Promise.all([turnRead, count]));
    expect(both.ok).toBe(true);
    expect(answeredAt - askedAt).toBeLessThan(2000);
    expect(fake.limitedCount()).toBe(0);
  });
});

describe("one window for the account, whatever its token (LQC8)", () => {
  it("keeps two counts under one account's minute when its token was renewed between them", async () => {
    const fake = fakeGmailWithLimits({
      messages: 500,
      concurrent: 8,
      latencyMs: 60,
      unitsPerMinute: 6000,
    });
    const port = portOn(fake);
    const ctl = ctlOf();
    const result = await onFakeClock(
      Promise.all([
        countOn(
          port,
          { accessToken: "ya29.before-refresh", accountRef: "account-ana" },
          ctl
        ),
        countOn(
          port,
          { accessToken: "ya29.after-refresh", accountRef: "account-ana" },
          ctl
        ),
      ])
    );
    expect(result.ok).toBe(true);
    expect(fake.limitedCount()).toBe(0);
    expect(fake.peakMinuteUnits()).toBeLessThanOrEqual(6000);
  });
});

describe("Google's word on what it refused (LQC8)", () => {
  /** A search of one message whose first read Google turns away with `refusal`, then answers. */
  async function firstReadRefused(refusal: () => Response) {
    vi.setSystemTime(Date.parse("2026-12-02T03:17:30Z"));
    let refused = false;
    const fake = fakeGmailWithLimits({
      messages: 1,
      script: (hit) => {
        if (refused || !hit.path.endsWith("/messages/m0")) return undefined;
        refused = true;
        return refusal();
      },
    });
    const port = portOn(fake);
    const result = await onFakeClock(
      port.search(
        { access, text: "in:inbox", maxResults: 1, headersOnly: true },
        ctlOf()
      )
    );
    expect(result.ok).toBe(true);
    const reads = fake.seen.filter((hit) => hit.path.endsWith("/messages/m0"));
    expect(reads).toHaveLength(2);
    return reads[1]?.at ?? 0;
  }

  it("holds the account until the minute turns where Google says its quota is spent", async () => {
    const again = await firstReadRefused(() =>
      limited("rateLimitExceeded", undefined, 429, true)
    );
    expect(again).toBeGreaterThanOrEqual(Date.parse("2026-12-02T03:18:00Z"));
  });

  it("holds nothing past the retry's own wait where Google refused too many requests in flight", async () => {
    const again = await firstReadRefused(() =>
      limited("rateLimitExceeded", undefined)
    );
    expect(again).toBeLessThan(Date.parse("2026-12-02T03:17:40Z"));
  });
});

describe("a chat turn's whole minute while a count reads their mailbox (LQC7, the LQC cold check)", () => {
  it("searches 25 of their messages, reads a whole thread, makes the draft and sends it, each at once", async () => {
    const fake = fakeGmailWithLimits({
      messages: 500,
      concurrent: 4,
      latencyMs: 60,
      unitsPerMinute: 6000,
    });
    const port = portOn(fake);
    const count = countOn(port, access, ctlOf());
    // The count has filled what background work may take of the minute.
    await vi.advanceTimersByTimeAsync(10_000);
    const turn = { ...ctlOf(), personWaiting: true as const };
    const waits: number[] = [];
    const timed = async <T>(step: () => Promise<T>) => {
      const askedAt = Date.now();
      const done = await step();
      waits.push(Date.now() - askedAt);
      return done;
    };
    const chat = (async () => {
      // The most one chat search hands over: a listing and 25 messages' headers (505 units).
      await timed(() =>
        port.search(
          { access, text: "from:ana", maxResults: 25, headersOnly: true },
          turn
        )
      );
      // The whole thread it opens (120), the draft (10) and its send (100), inside a chaser's 20 s.
      await timed(() => port.readThread({ access, threadId: "t0" }, turn));
      await timed(() =>
        port.draft(
          { access, mail: { ...outgoing, idempotencyId: "lqc-cold-draft" } },
          { ...turn, deadlineAt: Date.now() + 20_000 }
        )
      );
      await timed(() =>
        port.send(
          { access, mail: { ...outgoing, idempotencyId: "lqc-cold-send" } },
          { ...turn, deadlineAt: Date.now() + 20_000 }
        )
      );
    })();
    const both = await onFakeClock(Promise.all([chat, count]));
    expect(both.ok).toBe(true);
    expect(waits).toHaveLength(4);
    for (const waited of waits) expect(waited).toBeLessThan(2000);
    expect(fake.limitedCount()).toBe(0);
  });
});
