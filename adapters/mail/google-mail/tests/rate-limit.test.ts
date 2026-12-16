/**
 * The Google rate-limit fix (2026-11-17, GRL1 to GRL6), on a fake Gmail that limits as Google does:
 * a first inbox read failed whole on one 429, with ten message reads in flight at once,
 * nothing tried again and Google's reason dropped. Every message is made up, and no request leaves
 * the process.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortError, VendorStatusError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { vendorCallDefaults } from "@core/ports/pacing";
import {
  fakeGmailWithLimits,
  limited,
  plantedSentence,
} from "@tests/helpers/fake-gmail-limits";
import type { FakeGmailOptions } from "@tests/helpers/fake-gmail-limits";
import { mailGoogleDefinition } from "../definition";

const access = { accessToken: "ya29.fake" };

function portOn(fake: ReturnType<typeof fakeGmailWithLimits>) {
  return mailGoogleDefinition.create({
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" }),
    fetch: fake.fetch,
  });
}

function ctlOf(extra: Partial<Ctl> = {}): Ctl & { retries: string[] } {
  const retries: string[] = [];
  return {
    market: "us",
    signal: new AbortController().signal,
    noteRetry: (reason) => {
      retries.push(reason);
    },
    ...extra,
    retries,
  };
}

/** Runs `work` to its end on the fake clock, whatever it waits on. */
async function onFakeClock<T>(work: Promise<T>) {
  const settled = work.then(
    (value) => ({ ok: true as const, value }),
    (cause: unknown) => ({ ok: false as const, cause })
  );
  await vi.runAllTimersAsync();
  return settled;
}

const mail = {
  to: ["ana@mail.example"],
  cc: [],
  bcc: [],
  subject: "Friday",
  body: "Friday works.",
  idempotencyId: "grl-send-1",
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(Date.parse("2026-11-17T09:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("an inbox read on a Gmail that limits (pass line a)", () => {
  it.each<[number, FakeGmailOptions]>([
    [10, { messages: 10, concurrent: 4, perWindow: 6 }],
    [250, { messages: 250, concurrent: 4, perWindow: 20 }],
  ])(
    "reads all %i messages through several 429s, never more than the bound in flight",
    async (count, options) => {
      const fake = fakeGmailWithLimits(options);
      const ctl = ctlOf();
      const result = await onFakeClock(
        portOn(fake).search(
          { access, text: "in:inbox", maxResults: count },
          ctl
        )
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.map((message) => message.id)).toEqual(
        Array.from({ length: count }, (_, at) => `m${String(at)}`)
      );
      expect(result.value.unreadIds ?? []).toEqual([]);
      expect(fake.maxInFlight()).toBeLessThanOrEqual(
        vendorCallDefaults.inFlight
      );
      expect(fake.limitedCount()).toBeGreaterThanOrEqual(2);
      // Each 429 tried again is one retry, said with its closed reason.
      expect(ctl.retries).toHaveLength(fake.limitedCount());
      expect(new Set(ctl.retries)).toEqual(new Set(["rate_user"]));
    }
  );
});

describe("waits and deadlines (pass line b)", () => {
  it("waits as long as Retry-After says, longer than its own backoff", async () => {
    let first = true;
    const fake = fakeGmailWithLimits({
      messages: 1,
      script: (hit) => {
        if (!hit.path.endsWith("/messages") || !first) return undefined;
        first = false;
        return limited("userRateLimitExceeded", 3);
      },
    });
    const result = await onFakeClock(
      portOn(fake).search({ access, text: "", maxResults: 1 }, ctlOf())
    );
    expect(result.ok).toBe(true);
    const lists = fake.seen.filter((hit) => hit.path.endsWith("/messages"));
    expect(lists).toHaveLength(2);
    expect((lists[1]?.at ?? 0) - (lists[0]?.at ?? 0)).toBeGreaterThanOrEqual(
      3000
    );
  });

  it("never waits past the caller's deadline, and gives Google's reason when it stops", async () => {
    const fake = fakeGmailWithLimits({
      messages: 1,
      script: () => limited("rateLimitExceeded", 2),
    });
    const startedAt = Date.now();
    const deadlineAt = startedAt + 5000;
    const result = await onFakeClock(
      portOn(fake).search(
        { access, text: "", maxResults: 1 },
        ctlOf({ deadlineAt })
      )
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.cause).toBeInstanceOf(VendorStatusError);
    expect(result.cause).toMatchObject({
      code: "connector.rate_limited",
      reason: "rate",
      retryAfterMs: 2000,
      retryable: true,
    });
    expect(Date.now()).toBeLessThanOrEqual(deadlineAt);
    for (const hit of fake.seen) expect(hit.at).toBeLessThan(deadlineAt);
  });

  it("stops at once when the caller stops, with Google's reason", async () => {
    const stop = new AbortController();
    const fake = fakeGmailWithLimits({
      messages: 1,
      script: (hit) => {
        if (hit.path.endsWith("/messages")) stop.abort();
        return limited("rateLimitExceeded", 1);
      },
    });
    const result = await onFakeClock(
      portOn(fake).search(
        { access, text: "", maxResults: 1 },
        ctlOf({ signal: stop.signal })
      )
    );
    expect(result.ok).toBe(false);
    expect(fake.seen).toHaveLength(1);
  });

  it("does not wait out a Retry-After longer than its longest wait", async () => {
    const fake = fakeGmailWithLimits({
      messages: 1,
      script: () => limited("rateLimitExceeded", 60),
    });
    const result = await onFakeClock(
      portOn(fake).search({ access, text: "", maxResults: 1 }, ctlOf())
    );
    expect(result.ok).toBe(false);
    expect(fake.seen).toHaveLength(1);
    expect(result.ok ? undefined : result.cause).toMatchObject({
      retryAfterMs: 60_000,
    });
  });
});

describe("a send is never sent twice (pass line c)", () => {
  it("does not send again after a 5xx, which may have sent it", async () => {
    const fake = fakeGmailWithLimits({
      messages: 0,
      script: (hit) =>
        hit.path.endsWith("/send")
          ? Response.json(
              { error: { code: 500, message: plantedSentence } },
              { status: 500 }
            )
          : undefined,
    });
    const result = await onFakeClock(
      portOn(fake).send({ access, mail }, ctlOf())
    );
    expect(result.ok).toBe(false);
    expect(fake.seen.filter((hit) => hit.path.endsWith("/send"))).toHaveLength(
      1
    );
  });

  it("does not send again when the answer was lost on the way", async () => {
    let sent = 0;
    const port = mailGoogleDefinition.create({
      env: {},
      now: () => Date.now(),
      routeFor: () => ({ model: "none" }),
      fetch: () => {
        sent += 1;
        return Promise.reject(new TypeError("socket hang up"));
      },
    });
    const result = await onFakeClock(port.send({ access, mail }, ctlOf()));
    expect(result.ok).toBe(false);
    expect(sent).toBe(1);
  });

  it("sends once after a 429, which Google answers before doing anything", async () => {
    let first = true;
    const fake = fakeGmailWithLimits({
      messages: 0,
      script: (hit) => {
        if (!hit.path.endsWith("/send") || !first) return undefined;
        first = false;
        return limited("userRateLimitExceeded", 1);
      },
    });
    const result = await onFakeClock(
      portOn(fake).send({ access, mail }, ctlOf())
    );
    expect(result.ok).toBe(true);
    expect(fake.sends).toHaveLength(1);
  });

  it("does not make a second draft after a 5xx", async () => {
    const fake = fakeGmailWithLimits({
      messages: 0,
      script: (hit) =>
        hit.path.endsWith("/drafts")
          ? new Response("{}", { status: 503 })
          : undefined,
    });
    const result = await onFakeClock(
      portOn(fake).draft({ access, mail }, ctlOf())
    );
    expect(result.ok).toBe(false);
    expect(
      fake.seen.filter((hit) => hit.path.endsWith("/drafts"))
    ).toHaveLength(1);
  });
});

describe("Google's reason, as a closed code (pass line d)", () => {
  it.each([
    ["userRateLimitExceeded", 429, "rate_user", true],
    ["rateLimitExceeded", 403, "rate", true],
    ["dailyLimitExceeded", 403, "quota_day", false],
    // A reason not on the list falls to the body's `status`, which says a limit.
    ["somethingNew", 429, "rate", true],
  ] as const)(
    "reads %s on a %i as %s",
    async (reason, status, code, retryable) => {
      const fake = fakeGmailWithLimits({
        messages: 1,
        script: () => limited(reason, undefined, status),
      });
      const result = await onFakeClock(
        portOn(fake).search(
          { access, text: "", maxResults: 1 },
          ctlOf({ deadlineAt: Date.now() + 2500 })
        )
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.cause).toBeInstanceOf(VendorStatusError);
      expect(result.cause).toMatchObject({ reason: code, retryable });
      const shown = [
        String(result.cause),
        JSON.stringify(result.cause),
        result.cause instanceof Error ? (result.cause.stack ?? "") : "",
        result.cause instanceof Error ? String(result.cause.cause) : "",
      ].join("\n");
      expect(shown).not.toContain("heron");
    }
  );

  it("keeps a 403 that names no rate a refusal of access, tried once", async () => {
    const fake = fakeGmailWithLimits({
      messages: 1,
      script: () =>
        Response.json(
          {
            error: {
              code: 403,
              message: plantedSentence,
              errors: [{ reason: "insufficientPermissions" }],
              status: "PERMISSION_DENIED",
            },
          },
          { status: 403 }
        ),
    });
    const result = await onFakeClock(
      portOn(fake).search({ access, text: "", maxResults: 1 }, ctlOf())
    );
    expect(result.ok ? undefined : result.cause).toMatchObject({
      code: "connector.forbidden",
    });
    expect(fake.seen).toHaveLength(1);
  });
});

describe("what was read reaches the caller (pass line f, the port's half)", () => {
  it("returns the messages it read and the ids it could not, once the tries are spent", async () => {
    const fake = fakeGmailWithLimits({
      messages: 6,
      script: (hit) =>
        hit.path.endsWith("/m2") || hit.path.endsWith("/m4")
          ? limited("userRateLimitExceeded", 1)
          : undefined,
    });
    const result = await onFakeClock(
      // A caller that shows part of an inbox asks for it (GRV4); one that does not gets a failure.
      portOn(fake).search(
        { access, text: "", maxResults: 6, partial: true },
        ctlOf()
      )
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.map((message) => message.id)).toEqual([
      "m0",
      "m1",
      "m3",
      "m5",
    ]);
    expect(result.value.unreadIds).toEqual(["m2", "m4"]);
    expect(fake.seen.filter((hit) => hit.path.endsWith("/m2"))).toHaveLength(
      vendorCallDefaults.attempts
    );
  });

  it("says how many from the newest were read with nothing it listed left unread between them (OWN2)", async () => {
    const fake = fakeGmailWithLimits({
      messages: 6,
      script: (hit) =>
        hit.path.endsWith("/m2") || hit.path.endsWith("/m4")
          ? limited("userRateLimitExceeded", 1)
          : undefined,
    });
    const cut = await onFakeClock(
      portOn(fake).search(
        { access, text: "", maxResults: 6, partial: true },
        ctlOf()
      )
    );
    expect(cut.ok ? cut.value.wholeFirst : "failed").toBe(2);
    const whole = await onFakeClock(
      portOn(fakeGmailWithLimits({ messages: 3 })).search(
        { access, text: "", maxResults: 6, partial: true },
        ctlOf()
      )
    );
    expect(whole.ok ? whole.value.wholeFirst : "failed").toBeUndefined();
  });

  it("fails whole when a refusal of access comes mid-way, so the person is asked to reconnect", async () => {
    const fake = fakeGmailWithLimits({
      messages: 4,
      script: (hit) =>
        hit.path.endsWith("/m1")
          ? Response.json({ error: { code: 401 } }, { status: 401 })
          : undefined,
    });
    const result = await onFakeClock(
      portOn(fake).search({ access, text: "", maxResults: 4 }, ctlOf())
    );
    expect(result.ok ? undefined : result.cause).toBeInstanceOf(PortError);
    expect(result.ok ? undefined : result.cause).toMatchObject({
      code: "connector.unauthorized",
    });
  });

  it("fails whole when not one message could be read", async () => {
    const fake = fakeGmailWithLimits({
      messages: 3,
      script: (hit) =>
        /\/m\d$/u.test(hit.path)
          ? limited("userRateLimitExceeded", 1)
          : undefined,
    });
    const result = await onFakeClock(
      portOn(fake).search({ access, text: "", maxResults: 3 }, ctlOf())
    );
    expect(result.ok ? undefined : result.cause).toMatchObject({
      code: "connector.rate_limited",
      reason: "rate_user",
    });
  });
});
