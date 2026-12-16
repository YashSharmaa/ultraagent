import { describe, expect, it } from "vitest";
import { SiteRateLimiter, siteRateLimits } from "../ratelimit";

describe("a site's rate limit", () => {
  it("lets a burst through, holds the next one's turn briefly, then refuses", () => {
    const limiter = new SiteRateLimiter({
      site: { burst: 2, refillMs: 1000 },
      waitMs: 1500,
    });
    expect(limiter.take("bank.example", undefined, 0)).toEqual({
      go: true,
      waitMs: 0,
    });
    expect(limiter.take("bank.example", undefined, 0)).toEqual({
      go: true,
      waitMs: 0,
    });
    expect(limiter.take("bank.example", undefined, 0)).toEqual({
      go: true,
      waitMs: 1000,
    });
    expect(limiter.take("bank.example", undefined, 0)).toEqual({
      go: false,
      retryInMs: 2000,
      closed: false,
    });
    // Another site has a budget of its own.
    expect(limiter.take("other.example", undefined, 0).go).toBe(true);
    // And time gives it back.
    expect(limiter.take("bank.example", undefined, 3000).go).toBe(true);
  });

  it("holds one person to their own budget on a site, under the site's", () => {
    const limiter = new SiteRateLimiter({
      site: { burst: 100, refillMs: 10 },
      person: { burst: 1, refillMs: 60_000 },
      waitMs: 0,
    });
    expect(limiter.take("resy.example", "person-a", 0).go).toBe(true);
    expect(limiter.take("resy.example", "person-a", 1).go).toBe(false);
    expect(limiter.take("resy.example", "person-b", 1).go).toBe(true);
  });

  it("is sized so a person's whole hour on one site stays under two hundred", () => {
    const limiter = new SiteRateLimiter();
    let went = 0;
    for (let at = 0; at < 3_600_000; at += 1000) {
      if (limiter.take("resy.example", "person-a", at).go) went += 1;
    }
    expect(went).toBeLessThan(200);
    expect(went).toBeGreaterThan(siteRateLimits.person.burst);
  });

  it("leaves a site that said 429 alone for a while", () => {
    const limiter = new SiteRateLimiter();
    limiter.backOff("busy.example", 0, 60_000);
    expect(limiter.take("busy.example", undefined, 1000)).toEqual({
      go: false,
      retryInMs: 59_000,
      closed: true,
    });
    expect(limiter.take("busy.example", undefined, 60_000).go).toBe(true);
  });

  it("says when a refusal is our own budget and not a site that said 429 (SH2)", () => {
    const limiter = new SiteRateLimiter({
      person: { burst: 1, refillMs: 60_000 },
    });
    expect(limiter.take("shop.example", "p", 0).go).toBe(true);
    expect(limiter.take("shop.example", "p", 1)).toMatchObject({
      go: false,
      closed: false,
    });
  });

  it("keeps a site alone for as long as it asked, up to half an hour (SH2)", () => {
    const limiter = new SiteRateLimiter();
    limiter.backOff("busy.example", 0, 20 * 60_000);
    expect(limiter.take("busy.example", undefined, 19 * 60_000).go).toBe(false);
    expect(limiter.take("busy.example", undefined, 20 * 60_000).go).toBe(true);
    limiter.backOff("busier.example", 0, 3 * 60 * 60_000);
    expect(
      limiter.take("busier.example", undefined, siteRateLimits.maxBackOffMs).go
    ).toBe(true);
  });
});

describe("a 429 closes only the reader it answered (CO-1)", () => {
  it("a server read's 429 leaves the browser free, and the browser's own 429 closes the browser alone", () => {
    const limiter = new SiteRateLimiter();
    limiter.backOff("store.example", 0, 60_000, "server");
    expect(limiter.take("store.example", undefined, 1000, "server")).toEqual({
      go: false,
      retryInMs: 59_000,
      closed: true,
    });
    expect(limiter.take("store.example", undefined, 1000, "browser").go).toBe(
      true
    );
    limiter.backOff("shop.example", 0, 60_000, "browser");
    expect(limiter.take("shop.example", undefined, 1000, "browser")).toEqual({
      go: false,
      retryInMs: 59_000,
      closed: true,
    });
    expect(limiter.take("shop.example", undefined, 1000, "server").go).toBe(
      true
    );
    // A reader left out is the server, as every caller before CO-1 was.
    expect(limiter.take("store.example", undefined, 1000)).toMatchObject({
      go: false,
      closed: true,
    });
  });

  it("the token budgets stay shared by both readers", () => {
    const limiter = new SiteRateLimiter({
      site: { burst: 2, refillMs: 60_000 },
      waitMs: 0,
    });
    expect(limiter.take("bank.example", undefined, 0, "server").go).toBe(true);
    expect(limiter.take("bank.example", undefined, 0, "browser").go).toBe(true);
    expect(limiter.take("bank.example", undefined, 0, "browser")).toMatchObject(
      { go: false, closed: false }
    );
    expect(limiter.take("bank.example", undefined, 0, "server")).toMatchObject({
      go: false,
      closed: false,
    });
  });
});
