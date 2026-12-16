/**
 * A site's 429 carries how long it asked to be left alone, and a site that turns the reader away
 * says so in its own code (decision SH2), so nothing above works round either. Made-up answers to
 * a documentation address only.
 */
import { describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  answeredAsRobotCheck,
  browserMayRetry,
  openAgainWhy,
  PageStatusError,
  RateLimitedError,
  TurnedAwayError,
} from "@core/ports/page-read";
import { createOwnReaderPort } from "../port";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

function reader(answer: () => Response) {
  const deps: AdapterDeps = {
    env: {},
    fetch: () => Promise.resolve(answer()),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  };
  return createOwnReaderPort(deps);
}

describe("a site that says no", () => {
  it("a 429 is the site's, with its Retry-After, and never retryable", async () => {
    const port = reader(
      () =>
        new Response("slow down", {
          status: 429,
          headers: { "retry-after": "900" },
        })
    );
    const failure = await port
      .read({ url: "http://93.184.216.34/policies/shipping-policy" }, ctl)
      .catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(RateLimitedError);
    expect(failure).toMatchObject({
      code: "page_read.rate_limited",
      by: "site",
      retryAfterMs: 900_000,
      retryable: false,
    });
    await expect(
      port.fetchPicture(
        { url: "http://93.184.216.34/a.jpg", maxBytes: 1024, maxMs: 1000 },
        ctl
      )
    ).rejects.toMatchObject({ code: "page_read.rate_limited", by: "site" });
  });

  it("a 403, a 451 or a challenge page turns the reader away", async () => {
    for (const response of [
      () => new Response("no", { status: 403 }),
      () => new Response("no", { status: 451 }),
      () =>
        new Response("Just a moment...", {
          status: 503,
          headers: { "cf-mitigated": "challenge" },
        }),
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One answer after another.
      await expect(
        reader(response).read({ url: "http://93.184.216.34/p" }, ctl)
      ).rejects.toMatchObject({ code: "page_read.turned_away" });
    }
    // A page that is simply not there is not a refusal.
    await expect(
      reader(() => new Response("gone", { status: 404 })).read(
        { url: "http://93.184.216.34/p" },
        ctl
      )
    ).rejects.toMatchObject({ code: "page_read.status" });
  });

  it("says which refusals a real browser may try once more, and never a legal notice (SXSY3-1)", async () => {
    const failed = (answer: () => Response) =>
      reader(answer)
        .read({ url: "http://93.184.216.34/p" }, ctl)
        .catch((cause: unknown) => cause);
    const forbidden = await failed(() => new Response("no", { status: 403 }));
    const legal = await failed(() => new Response("no", { status: 451 }));
    const busy = await failed(() => new Response("slow down", { status: 429 }));
    expect(forbidden).toMatchObject({ code: "page_read.turned_away" });
    expect(legal).toMatchObject({ code: "page_read.turned_away" });
    expect(browserMayRetry(forbidden)).toBe(true);
    expect(browserMayRetry(busy)).toBe(true);
    expect(browserMayRetry(legal)).toBe(false);
    // Our own pacing, and a refusal no reader of ours explained, never.
    expect(browserMayRetry(new RateLimitedError("us", "paced"))).toBe(false);
    expect(
      browserMayRetry(new PortError("page_read.turned_away", "someone's"))
    ).toBe(false);
  });

  // SXSF-8 and step F's cold check (SXSF-18): the status rides on the error, so only the 503 a
  // robot check answers with reads as one, never a page that is gone or a passing server error.
  it("gives its own error answer's status, and only a 503 reads as a robot check's", async () => {
    /* oxlint-disable eslint/no-await-in-loop -- One answer after another. */
    for (const [status, robot] of [
      [503, true],
      [404, false],
      [410, false],
      [500, false],
      [502, false],
      [504, false],
    ] as const) {
      const failure = await reader(
        () => new Response("no page here", { status })
      )
        .read({ url: "http://93.184.216.34/p" }, ctl)
        .catch((cause: unknown) => cause);
      expect(failure).toBeInstanceOf(PageStatusError);
      expect(failure).toMatchObject({ code: "page_read.status", status });
      expect(answeredAsRobotCheck(failure)).toBe(robot);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    // An error of that code that carries no status is no robot check's either.
    expect(
      answeredAsRobotCheck(
        new PortError("page_read.status", "The page answered 503.")
      )
    ).toBe(false);
  });

  // SXSY3-14 and SXSY3-15: which of the reader's own errors any job's page opens once more in our
  // own browser after. The live runs' instarem.com answered 403, and a robot check answers 503.
  it("tells a robot check's 503 from an outage's by its own words, and reads no other error's body", async () => {
    const failed = (answer: () => Response) =>
      reader(answer)
        .read({ url: "http://93.184.216.34/p" }, ctl)
        .catch((cause: unknown) => cause);
    const robot = await failed(
      () =>
        new Response(
          "<html><title>Amazon.in</title><body>Enter the characters you see below. Sorry, we just need to make sure you're not a robot. To discuss automated access to Amazon data please contact us.</body></html>",
          { status: 503 }
        )
    );
    const outage = await failed(
      () =>
        new Response(
          "<html><body>We'll be back soon. Scheduled maintenance until 2 am.</body></html>",
          { status: 503 }
        )
    );
    expect(robot).toMatchObject({ status: 503, robotCheck: true });
    expect(outage).toMatchObject({ status: 503, robotCheck: false });
    expect(openAgainWhy(robot)).toBe("robot_check");
    expect(openAgainWhy(outage)).toBeUndefined();
    let read = false;
    const gone = await failed(
      () =>
        new Response(
          new ReadableStream(
            {
              pull(controller) {
                read = true;
                controller.enqueue(new TextEncoder().encode("not a robot"));
                controller.close();
              },
            },
            { highWaterMark: 0 }
          ),
          { status: 404 }
        )
    );
    expect(gone).toMatchObject({ status: 404, robotCheck: false });
    expect(read).toBe(false);
  });

  it("opens again after a 403 or a challenge, never after a 451, a 401's sign-in wall, our pacing or an unstated wait", async () => {
    const failed = (answer: () => Response) =>
      reader(answer)
        .read({ url: "http://93.184.216.34/p" }, ctl)
        .catch((cause: unknown) => cause);
    const forbidden = await failed(() => new Response("no", { status: 403 }));
    const signIn = await failed(() => new Response("no", { status: 401 }));
    const legal = await failed(() => new Response("no", { status: 451 }));
    const challenge = await failed(
      () =>
        new Response("Just a moment...", {
          status: 403,
          headers: { "cf-mitigated": "challenge" },
        })
    );
    expect(signIn).toMatchObject({ status: 401 });
    expect(openAgainWhy(forbidden)).toBe("turned_away");
    expect(openAgainWhy(challenge)).toBe("turned_away");
    expect(openAgainWhy(signIn)).toBeUndefined();
    expect(openAgainWhy(legal)).toBeUndefined();
    // A block page served as the page carries no status, and is the site turning the reader away.
    expect(
      openAgainWhy(
        new TurnedAwayError("block page", false, { retryable: true })
      )
    ).toBe("turned_away");
    expect(openAgainWhy(new RateLimitedError("site", "slow down", 5000))).toBe(
      "rate_limited"
    );
    expect(
      openAgainWhy(new RateLimitedError("site", "slow down"))
    ).toBeUndefined();
    expect(openAgainWhy(new RateLimitedError("us", "paced", 5000))).toBe(
      undefined
    );
    expect(
      openAgainWhy(new PortError("page_read.turned_away", "someone's"))
    ).toBeUndefined();
    // Nor on the shops' way: a 401's sign-in wall is the person's to open, in no browser of ours
    // or hosted (the SXSY3-14 cold check, M1). A 403 still is a shop's to try (SXSY3-1).
    expect(browserMayRetry(signIn)).toBe(false);
    expect(browserMayRetry(forbidden)).toBe(true);
  });
});
