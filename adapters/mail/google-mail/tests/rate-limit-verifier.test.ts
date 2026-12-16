/**
 * The Google rate-limit fix, the verifier's QA cases on our own safeguards (decisions GRV1 to
 * GRV5): a Gmail that answers 429 forever, a wait of an hour, many calls for one account at once,
 * a refused token mid-way, a caller that cannot take part of an inbox, a background read beside a
 * person's own, and a vendor body full of a person's words. Every message is made up, and no
 * request leaves the process.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ctl } from "@core/ports/common";
import { vendorCallDefaults } from "@core/ports/pacing";
import {
  fakeGmailWithLimits,
  limited,
  plantedSentence,
} from "@tests/helpers/fake-gmail-limits";
import { mailGoogleDefinition } from "../definition";

const access = { accessToken: "ya29.fake" };
const { attempts, inFlight } = vendorCallDefaults;
/** The tries again one call may spend before it starts nothing new (GRV1). */
const retryBudget = (attempts - 1) * inFlight;

function portOn(fake: ReturnType<typeof fakeGmailWithLimits>) {
  return mailGoogleDefinition.create({
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch: fake.fetch,
  });
}

function ctlOf(extra: Partial<Ctl> = {}): Ctl {
  return { market: "us", signal: new AbortController().signal, ...extra };
}

async function onFakeClock<T>(work: Promise<T>) {
  const settled = work.then(
    (value) => ({ ok: true as const, value }),
    (cause: unknown) => ({ ok: false as const, cause })
  );
  await vi.runAllTimersAsync();
  return settled;
}

const isMessageRead = (path: string) => /\/messages\/m\d+$/u.test(path);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(Date.parse("2026-11-17T09:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a Gmail that answers 429 forever (GRV1)", () => {
  it("makes a bounded number of requests over 250 messages, not four a message", async () => {
    const fake = fakeGmailWithLimits({
      messages: 250,
      script: (hit) =>
        isMessageRead(hit.path)
          ? limited("userRateLimitExceeded", undefined)
          : undefined,
    });
    const startedAt = Date.now();
    const result = await onFakeClock(
      portOn(fake).search(
        { access, text: "in:inbox", maxResults: 250, partial: true },
        ctlOf()
      )
    );
    expect(result.ok ? undefined : result.cause).toMatchObject({
      code: "connector.rate_limited",
      reason: "rate_user",
    });
    // The list, the call's retry budget, and what was already in flight when it ran out.
    expect(fake.seen.length).toBeLessThanOrEqual(
      1 + retryBudget + 2 * inFlight
    );
    // A minute at most, not the quarter of an hour four tries a message would take.
    expect(Date.now() - startedAt).toBeLessThan(60_000);
  });

  it("ends inside its deadline and starts nothing at or after it", async () => {
    const fake = fakeGmailWithLimits({
      messages: 250,
      script: (hit) =>
        isMessageRead(hit.path)
          ? limited("userRateLimitExceeded", 1)
          : undefined,
    });
    const deadlineAt = Date.now() + 25_000;
    const result = await onFakeClock(
      portOn(fake).search(
        { access, text: "in:inbox", maxResults: 250, partial: true },
        ctlOf({ deadlineAt })
      )
    );
    expect(result.ok).toBe(false);
    expect(fake.seen.filter((hit) => hit.at >= deadlineAt)).toEqual([]);
  });

  it("stops at its deadline with what it read, the rest counted as not read", async () => {
    // Every fourth message is turned away for good, so the read is slow but not spent, and the
    // deadline is what ends it.
    const fake = fakeGmailWithLimits({
      messages: 200,
      latencyMs: 400,
      script: (hit) => {
        const at = Number(/\/m(\d+)$/u.exec(hit.path)?.[1] ?? "-1");
        return at >= 0 && at % 4 === 3
          ? limited("userRateLimitExceeded", undefined)
          : undefined;
      },
    });
    const deadlineAt = Date.now() + 10_000;
    const result = await onFakeClock(
      portOn(fake).search(
        { access, text: "in:inbox", maxResults: 200, partial: true },
        ctlOf({ deadlineAt })
      )
    );
    expect(fake.seen.filter((hit) => hit.at >= deadlineAt)).toEqual([]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.length + (result.value.unreadIds?.length ?? 0)).toBe(
      200
    );
    expect(result.value.unreadIds?.length ?? 0).toBeGreaterThan(50);
  });
});

describe("a Retry-After of an hour (GRV1)", () => {
  it.each([
    ["in seconds", "3600"],
    ["as a date", new Date(Date.parse("2026-11-17T10:00:00Z")).toUTCString()],
  ])(
    "is never waited out, and the call stops asking (%s)",
    async (_, retryAfter) => {
      const fake = fakeGmailWithLimits({
        messages: 40,
        script: (hit) =>
          isMessageRead(hit.path)
            ? Response.json(
                { error: { code: 429, message: plantedSentence } },
                { status: 429, headers: { "retry-after": retryAfter } }
              )
            : undefined,
      });
      const startedAt = Date.now();
      const result = await onFakeClock(
        portOn(fake).search(
          { access, text: "in:inbox", maxResults: 40, partial: true },
          ctlOf()
        )
      );
      expect(result.ok ? undefined : result.cause).toMatchObject({
        code: "connector.rate_limited",
      });
      expect(Date.now() - startedAt).toBeLessThan(5_000);
      // The vendor said the whole account waits: what was in flight, and nothing new.
      expect(fake.seen.length).toBeLessThanOrEqual(1 + inFlight);
    }
  );
});

describe("several calls for one account at once (GRV2)", () => {
  it("keeps one account's requests in flight to the bound across calls", async () => {
    const fake = fakeGmailWithLimits({ messages: 12, concurrent: 99 });
    const port = portOn(fake);
    const results = await onFakeClock(
      Promise.all(
        [0, 1, 2].map(() =>
          port.search({ access, text: "in:inbox", maxResults: 12 }, ctlOf())
        )
      )
    );
    expect(valueOf(results)).toHaveLength(3);
    expect(fake.maxInFlight()).toBeLessThanOrEqual(inFlight);
  });

  it("does not hold one account back for another's", async () => {
    const fake = fakeGmailWithLimits({ messages: 12, concurrent: 99 });
    const port = portOn(fake);
    await onFakeClock(
      Promise.all([
        port.search({ access, text: "", maxResults: 12 }, ctlOf()),
        port.search(
          { access: { accessToken: "ya29.other" }, text: "", maxResults: 12 },
          ctlOf()
        ),
      ])
    );
    expect(fake.maxInFlight()).toBe(2 * inFlight);
  });

  it("lets a person's own read through beside a big background read", async () => {
    const fake = fakeGmailWithLimits({ messages: 200, concurrent: 99 });
    const port = portOn(fake);
    const ended: string[] = [];
    const background = port
      .search({ access, text: "background", maxResults: 200 }, ctlOf())
      .then(() => ended.push("background"));
    const own = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      await port.search({ access, text: "own", maxResults: 8 }, ctlOf());
      ended.push("own");
    })();
    await onFakeClock(Promise.all([background, own]));
    expect(ended).toEqual(["own", "background"]);
    expect(fake.maxInFlight()).toBeLessThanOrEqual(inFlight);
  });
});

function valueOf<T>(
  settled: { ok: true; value: T } | { ok: false; cause: unknown }
) {
  if (!settled.ok) throw settled.cause;
  return settled.value;
}

describe("a refused token in the middle of a batch (GRV3)", () => {
  it("stops starting reads at the first 401, so the one refresh is not paid for in requests", async () => {
    const fake = fakeGmailWithLimits({
      messages: 60,
      script: (hit) => {
        const at = Number(/\/m(\d+)$/u.exec(hit.path)?.[1] ?? "-1");
        return at >= 5
          ? Response.json({ error: { code: 401 } }, { status: 401 })
          : undefined;
      },
    });
    const outcome = await onFakeClock(
      portOn(fake).search(
        { access, text: "in:inbox", maxResults: 60, partial: true },
        ctlOf()
      )
    );
    expect(outcome.ok ? undefined : outcome.cause).toMatchObject({
      code: "connector.unauthorized",
    });
    const refused = fake.seen.filter((hit) => hit.status === 401);
    // The first 401, and what was already in flight beside it.
    expect(refused.length).toBeLessThanOrEqual(inFlight);
  });
});

describe("a caller that cannot take part of an inbox (GRV4)", () => {
  it("fails whole unless it asked for what could be read, so no list is shown as complete", async () => {
    const fake = fakeGmailWithLimits({
      messages: 6,
      script: (hit) =>
        hit.path.endsWith("/m2")
          ? limited("userRateLimitExceeded", undefined)
          : undefined,
    });
    const outcome = await onFakeClock(
      portOn(fake).search({ access, text: "", maxResults: 6 }, ctlOf())
    );
    expect(outcome.ok ? undefined : outcome.cause).toMatchObject({
      code: "connector.rate_limited",
      reason: "rate_user",
    });
  });
});

describe("a vendor body full of a person's words (GRV5)", () => {
  it.each([400, 404, 409, 500])("keeps none of it on a %i", async (status) => {
    const fake = fakeGmailWithLimits({
      messages: 1,
      script: (hit) =>
        hit.path.endsWith("/messages")
          ? Response.json(
              {
                error: {
                  code: status,
                  message: plantedSentence,
                  status: plantedSentence,
                  errors: [
                    { reason: plantedSentence, message: plantedSentence },
                  ],
                },
              },
              { status }
            )
          : undefined,
    });
    const outcome = await onFakeClock(
      portOn(fake).search({ access, text: "", maxResults: 1 }, ctlOf())
    );
    expect(outcome.ok).toBe(false);
    const cause = outcome.ok ? undefined : outcome.cause;
    const seen = JSON.stringify({
      cause,
      message: cause instanceof Error ? cause.message : "",
      stack: cause instanceof Error ? cause.stack : "",
    });
    expect(seen).not.toContain("heron");
  });
});
