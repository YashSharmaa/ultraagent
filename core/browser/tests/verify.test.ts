import { describe, expect, it } from "vitest";
import { deliveredBy, ladderCode, maxRungs, nextRung } from "../ladder";
import { verify } from "../steps";
import {
  commitShows,
  countsTowardsVision,
  judge,
  needsConfirmation,
  verdictCode,
  verdictLine,
} from "../verify";
import type { VerifyInput } from "../verify";
import type { Heard, HeardRequest, RungTried } from "@core/ports/browser";

const before = { url: "https://book.example/a", fingerprint: "1" };
const same: VerifyInput = {
  before,
  after: before,
  afterText: "",
  navigated: false,
  targetStillThere: true,
};
const heard = (...requests: HeardRequest[]): Heard => ({
  requests,
  consoleErrors: 0,
  pageErrors: 0,
});
const post = (status?: number, extra: Partial<HeardRequest> = {}) => ({
  method: "POST",
  host: "www.book.example",
  kind: "fetch" as const,
  status,
  ...extra,
});

describe("the hear channel", () => {
  it("confirms a write the site took though the page is the same, where the page alone refutes", () => {
    expect(verify(same)).toBe("refuted");
    expect(judge({ ...same, heard: heard(post(200)) })).toEqual({
      verification: "confirmed",
      proof: "hear",
      status: 200,
    });
    expect(judge({ ...same, heard: heard(post(303)) }).proof).toBe("hear");
  });

  it("refutes a write the site refused as the page's state, and calls one still out or broken a race", () => {
    expect(judge({ ...same, heard: heard(post(422)) })).toMatchObject({
      verification: "refuted",
      cause: "state",
      status: 422,
    });
    expect(judge({ ...same, heard: heard(post()) })).toMatchObject({
      verification: "inconclusive",
      cause: "race",
    });
    expect(judge({ ...same, heard: heard(post(502)) })).toMatchObject({
      verification: "inconclusive",
      cause: "race",
      status: 502,
    });
    // Any answer that took it wins over one that did not.
    expect(
      judge({ ...same, heard: heard(post(500), post(201)) }).verification
    ).toBe("confirmed");
  });

  it("hears nothing in reads, beacons, pictures or another site's requests", () => {
    for (const request of [
      post(200, { method: "GET" }),
      post(200, { kind: "other" }),
      post(200, { host: "tracker.example" }),
    ]) {
      expect(judge({ ...same, heard: heard(request) })).toMatchObject({
        verification: "refuted",
      });
    }
    // The acted-on frame's own site counts as well as the page's.
    expect(
      judge({
        ...same,
        heard: heard(post(200, { host: "widget.example" })),
        actedHost: "widget.example",
      }).verification
    ).toBe("confirmed");
  });

  it("after a new document, hears only a document's write, since the old page's own were cut off", () => {
    const moved = {
      ...same,
      navigated: true,
      after: { url: "https://book.example/b", fingerprint: "2" },
    };
    expect(judge({ ...moved, heard: heard(post()) })).toMatchObject({
      verification: "confirmed",
      proof: "page",
    });
    expect(
      judge({ ...moved, heard: heard(post(422, { kind: "document" })) })
    ).toMatchObject({ verification: "refuted", cause: "state" });
  });

  // Audit of wave 3c, VA1: a booking that failed with a 200 must never be confirmed.
  const review = { url: "https://book.example/review", fingerprint: "a" };
  const failed = {
    before: review,
    after: { ...review, fingerprint: "b" },
    beforeText: "Review your booking. Total $84.00",
    afterText: "Sorry, that time is no longer available. Total $84.00",
    navigated: false,
    targetStillThere: true,
    actedHost: "book.example",
    rungs: [{ rung: "dom" as const, outcome: "delivered" as const }],
  };

  it("never confirms on a 200 when the page shows an error and the expectation is unmet", () => {
    const verdict = judge({
      ...failed,
      expect: { text: "Booking confirmed" },
      heard: heard(post(200)),
    });
    expect(verdict).toMatchObject({
      verification: "inconclusive",
      cause: "race",
      status: 200,
    });
    expect(verdictLine(verdict)).toContain("never pressed again");
    expect(verdictLine(verdict)).not.toContain("took it");
  });

  it("never confirms on a 200 with the expectation unmet on an unchanged page", () => {
    const verdict = judge({
      ...failed,
      after: review,
      afterText: "Review your booking. Total $84.00 Please fix the card expiry",
      expect: { text: "Booking confirmed" },
      heard: heard(post(200)),
    });
    expect(verdict).toMatchObject({
      verification: "inconclusive",
      cause: "race",
    });
  });

  it("lets a changed page decide over a 200 when nothing was expected, as it would unheard", () => {
    const verdict = judge({ ...failed, heard: heard(post(200)) });
    expect(verdict).toEqual({ ...judge({ ...failed }), status: 200 });
    expect(verdict.proof).toBe("page");
  });

  // Recheck of VA1 (VB1): a press that commits always has an expectation, derived from its yes.
  const pressed = { ...failed, commits: "Confirm booking" };
  it("refutes a commit press whose page turns into an error, whatever the site answered", () => {
    for (const heardNow of [undefined, heard(post(200)), heard(post(303))]) {
      const verdict = judge({ ...pressed, heard: heardNow });
      expect(verdict).toMatchObject({
        verification: "refuted",
        cause: "state",
        failed: true,
      });
      expect(verdictLine(verdict)).toContain("did not go through");
      expect(verdictLine(verdict)).not.toContain("refused it (200)");
      expect(verdictCode(verdict)).toMatch(/^failed/u);
    }
    expect(
      judge({
        ...pressed,
        afterText: "Payment failed. Your card was declined.",
        expect: { text: "Payment" },
      })
    ).toMatchObject({ verification: "refuted", failed: true });
  });

  it("never confirms a commit press on a changed page that does not newly show it done", () => {
    const plain = { ...pressed, afterText: "Your booking. Total $84.00" };
    expect(judge(plain)).toMatchObject({
      verification: "inconclusive",
      cause: "missed",
    });
    expect(judge({ ...plain, heard: heard(post(200)) })).toMatchObject({
      verification: "inconclusive",
      cause: "race",
    });
    // Words the review page already showed prove nothing.
    expect(
      judge({
        ...pressed,
        beforeText: "Review. A confirmation will be emailed. Total $84.00",
        afterText: "A confirmation will be emailed. Total $84.00",
      }).verification
    ).toBe("inconclusive");
    // An unchanged page the site answered is never a confirmation either.
    expect(
      judge({
        ...pressed,
        after: review,
        afterText: failed.beforeText,
        heard: heard(post(200)),
      }).verification
    ).toBe("inconclusive");
  });

  it("confirms a commit press only when the page changed and newly shows it done", () => {
    expect(
      judge({
        ...pressed,
        afterText: "Booking confirmed. Reference BK-5520. Total $84.00",
        confirmation: "succeeded",
      })
    ).toEqual({ verification: "confirmed", proof: "expect" });
    expect(
      judge({
        ...pressed,
        afterText: "Your reservation number is R-48213.",
        heard: heard(post(200)),
        confirmation: "succeeded",
      }).proof
    ).toBe("expect");
    // An error beside a confirmation is unclear: never confirmed, never pressed again.
    expect(
      judge({
        ...pressed,
        afterText: "Booking confirmed. Sorry, the window seat is unavailable.",
      })
    ).toMatchObject({ verification: "inconclusive", cause: "missed" });
    // The model's own expectation must be met as well.
    expect(
      judge({
        ...pressed,
        afterText: "Booking confirmed. Reference BK-5520.",
        expect: { urlIncludes: "/done" },
        confirmation: "succeeded",
      }).verification
    ).toBe("inconclusive");
  });

  // Decision VC1: the decision layer's clear "succeeded" is the one proof; the lists only take away.
  it("never confirms a commit press without the decision layer's clear success", () => {
    const done = {
      ...pressed,
      afterText: "Booking confirmed. Reference BK-5520. Total $84.00",
    };
    for (const confirmation of [undefined, "unclear", "failed"] as const) {
      const verdict = judge({ ...done, confirmation });
      expect(verdict.verification).not.toBe("confirmed");
      expect(verdict.unconfirmed).toBe(true);
    }
    expect(judge({ ...done, confirmation: "failed" })).toMatchObject({
      verification: "refuted",
      failed: true,
    });
    expect(verdictLine(judge({ ...done, confirmation: "unclear" }))).toContain(
      "nothing confirms it went through"
    );
  });

  it("takes a confirmation away on any failure signal, and never adds one", () => {
    const done = {
      ...pressed,
      afterText: "Booking confirmed. Reference BK-5520.",
      confirmation: "succeeded" as const,
    };
    expect(needsConfirmation(done)).toBe(true);
    for (const signal of [
      { heard: heard(post(402)) },
      { heard: heard(post(503)) },
      { alerted: true },
      { afterText: "Booking confirmed. Payment pending." },
      { afterText: "Reference BK-5520. Complete your payment to finish." },
      { afterText: "Sorry, something went wrong. Reference BK-5520." },
    ]) {
      expect(needsConfirmation({ ...done, ...signal })).toBe(false);
      expect(judge({ ...done, ...signal }).verification).not.toBe("confirmed");
    }
    // An unchanged page, or one that shows nothing new, is never asked about.
    expect(
      needsConfirmation({
        ...done,
        after: review,
        afterText: failed.beforeText,
      })
    ).toBe(false);
    expect(
      judge({ ...done, after: review, afterText: failed.beforeText })
        .verification
    ).not.toBe("confirmed");
    // A page with no done words is the decision layer's call, never the lists'.
    expect(
      judge({
        ...done,
        afterText: "Your table for two is waiting for you at 8 pm, ref 4471.",
      })
    ).toEqual({ verification: "confirmed", proof: "expect" });
  });

  it("reads what a commit press was for when deciding it is done", () => {
    expect(commitShows("Pay now", "Total $84", "Payment received").done).toBe(
      true
    );
    expect(commitShows("Cancel booking", "", "Booking cancelled").done).toBe(
      true
    );
    expect(commitShows("Send", "", "Message sent").done).toBe(true);
    expect(commitShows("Confirm booking", "", "Thanks, see you").failed).toBe(
      false
    );
    expect(
      commitShows("Confirm booking", "", "Fully booked on that day").failed
    ).toBe(true);
    expect(
      commitShows("Bestellen", "Gesamt 89 €", "Danke für Ihre Bestellung").done
    ).toBe(true);
    // A next step, or a booking not confirmed yet, is not done.
    expect(
      commitShows("Confirm booking", "", "Complete your payment. Total $84")
        .done
    ).toBe(false);
    expect(
      commitShows(
        "Confirm booking",
        "",
        "Your booking is not confirmed yet. Reference BK-5520"
      ).done
    ).toBe(false);
  });

  it("confirms by hearing alone only on an unchanged page with no expectation unmet", () => {
    expect(judge({ ...same, heard: heard(post(200)) }).proof).toBe("hear");
    expect(
      judge({
        ...same,
        expect: { text: "Booking confirmed" },
        heard: heard(post(200)),
      }).verification
    ).toBe("inconclusive");
  });

  it("takes no 2xx from a GraphQL-style endpoint as proof, and hears no telemetry", () => {
    expect(
      judge({ ...same, heard: heard(post(200, { role: "query" })) })
    ).toMatchObject({
      verification: "inconclusive",
      cause: "race",
      status: 200,
    });
    expect(
      judge({ ...same, heard: heard(post(422, { role: "query" })) })
    ).toMatchObject({ verification: "refuted", cause: "state" });
    expect(
      judge({ ...same, heard: heard(post(200, { role: "telemetry" })) })
    ).toMatchObject({ verification: "refuted" });
  });

  it("counts errors the page logged and threw, and says only the count", () => {
    const verdict = judge({
      ...same,
      heard: { requests: [], consoleErrors: 2, pageErrors: 1 },
    });
    expect(verdict.pageErrors).toBe(3);
    expect(verdictLine(verdict)).toContain("3 script errors");
  });
});

const rungs = (...tried: RungTried[]) => tried;

describe("a cause on every verdict", () => {
  it("keeps the verdicts of before wave 3c L when there is nothing else to go on", () => {
    expect(judge(same)).toMatchObject({
      verification: "refuted",
      cause: "dropped",
    });
    expect(
      judge({
        ...same,
        after: { url: before.url, fingerprint: "2" },
        expect: { text: "Booking confirmed" },
        afterText: "Something went wrong",
      })
    ).toMatchObject({ verification: "inconclusive", cause: "missed" });
    expect(
      judge({ ...same, targetStillThere: false, expect: { text: "Booked" } })
    ).toMatchObject({ verification: "inconclusive", cause: "missed" });
  });

  it("names a press no rung delivered dropped, one covered everywhere state, and one delivered and unseen missed", () => {
    expect(
      judge({
        ...same,
        rungs: rungs(
          { rung: "dom", outcome: "unreachable" },
          { rung: "input", outcome: "unreachable" },
          { rung: "point", outcome: "unreachable" }
        ),
      }).cause
    ).toBe("dropped");
    expect(
      judge({
        ...same,
        rungs: rungs(
          { rung: "dom", outcome: "covered" },
          { rung: "point", outcome: "covered" }
        ),
      }).cause
    ).toBe("state");
    expect(
      judge({ ...same, rungs: rungs({ rung: "dom", outcome: "delivered" }) })
        .cause
    ).toBe("missed");
    expect(
      judge({
        ...same,
        rungs: rungs({ rung: "dom", outcome: "not-ready" }),
        blocked: "disabled",
      })
    ).toMatchObject({ verification: "refuted", cause: "state" });
  });

  it("takes no proof from words the page already showed before, when nothing changed or was heard", () => {
    const shown = {
      ...same,
      afterText: "Saffron House",
      beforeText: "Saffron House",
    };
    expect(
      judge({ ...shown, expect: { text: "Saffron House" } })
    ).toMatchObject({
      verification: "refuted",
    });
    expect(
      judge({
        ...shown,
        expect: { text: "Saffron House" },
        heard: heard(post(200)),
      }).proof
    ).toBe("hear");
    expect(
      judge({
        ...shown,
        expect: { text: "Saffron House" },
        after: { url: before.url, fingerprint: "2" },
      }).proof
    ).toBe("expect");
  });

  it("calls a page still loading a race, never refuted", () => {
    expect(
      judge({
        ...same,
        stillLoading: true,
        rungs: rungs({ rung: "dom", outcome: "delivered" }),
      })
    ).toMatchObject({ verification: "inconclusive", cause: "race" });
  });

  it("counts towards pixels everything refuted but the page's state", () => {
    expect(countsTowardsVision(judge(same))).toBe(true);
    expect(countsTowardsVision(judge({ ...same, blocked: "covered" }))).toBe(
      false
    );
    expect(
      countsTowardsVision(judge({ ...same, heard: heard(post(200)) }))
    ).toBe(false);
  });

  it("writes codes for the trace with no page words", () => {
    expect(verdictCode(judge({ ...same, heard: heard(post(422)) }))).toBe(
      "state.422"
    );
    expect(verdictCode(judge({ ...same, heard: heard(post(200)) }))).toBe(
      "hear.200"
    );
  });
});

describe("the press ladder", () => {
  it("climbs only while nothing was sent, and stops at the first that may have delivered", () => {
    expect(nextRung([])).toBe("dom");
    expect(nextRung([{ rung: "dom", outcome: "unreachable" }])).toBe("input");
    expect(nextRung([{ rung: "dom", outcome: "not-ready" }])).toBe("input");
    expect(nextRung([{ rung: "dom", outcome: "delivered" }])).toBeUndefined();
    // Input that may have gone counts as gone: never a second rung after it.
    expect(nextRung([{ rung: "dom", outcome: "unknown" }])).toBeUndefined();
    expect(
      nextRung([
        { rung: "dom", outcome: "unreachable" },
        { rung: "input", outcome: "delivered" },
      ])
    ).toBeUndefined();
  });

  it("passes over the middle when the middle was covered, and ends at the last rung", () => {
    expect(nextRung([{ rung: "dom", outcome: "covered" }])).toBe("point");
    expect(
      nextRung([
        { rung: "dom", outcome: "unreachable" },
        { rung: "input", outcome: "covered" },
      ])
    ).toBe("point");
    const all: RungTried[] = [
      { rung: "dom", outcome: "unreachable" },
      { rung: "input", outcome: "unreachable" },
      { rung: "point", outcome: "covered" },
    ];
    expect(all).toHaveLength(maxRungs);
    expect(nextRung(all)).toBeUndefined();
    expect(deliveredBy(all)).toBeUndefined();
    // Re-baselined in the open (decision B4X): `:` joins the rungs, since `>` is no telemetry
    // code and every press that climbed was dropped as a leak, paging AL8.
    expect(ladderCode(all)).toBe(
      "dom.unreachable:input.unreachable:point.covered"
    );
  });
});

describe("what a request's path says it is for (audit VA1)", () => {
  it("names telemetry and GraphQL-style endpoints, and leaves an ordinary save alone", async () => {
    const { heardRoleOf } = await import("@core/ports/browser");
    for (const path of [
      "/g/collect",
      "/api/events",
      "/v1/traces",
      "/log",
      "/rum",
      "/beacon.gif",
      "/api/telemetry/batch-events",
    ]) {
      expect(heardRoleOf(path)).toBe("telemetry");
    }
    for (const path of [
      "/graphql",
      "/api/graphql",
      "/gql",
      "/trpc/booking.create",
    ]) {
      expect(heardRoleOf(path)).toBe("query");
    }
    for (const path of [
      "/act/save",
      "/api/bookings",
      "/reserve/confirm",
      "/catalog",
    ]) {
      expect(heardRoleOf(path)).toBeUndefined();
    }
  });
});

describe("stand-ins as evidence keeps them (decision VB2)", () => {
  it("shows each stand-in as what it stood for, never its value", async () => {
    const { maskStandIns, showsMaskedStandIn, showsPlainStandIn } =
      await import("../stand-ins");
    const kept = maskStandIns(
      "Passenger: Standin Placeholder. Guest: PLACEHOLDER, Standin. Email: stand-in@example.com. Phone: (202) 555-0100. Total $612.00"
    );
    expect(kept).toBe(
      "Passenger: [name not entered]. Guest: [name not entered]. Email: [email not entered]. Phone: [phone not entered]. Total $612.00"
    );
    expect(showsPlainStandIn(kept)).toBe(false);
    expect(showsMaskedStandIn(kept)).toBe(true);
    expect(maskStandIns("Call 1 202 555 01001 or $555.00")).toBe(
      "Call 1 202 555 01001 or $555.00"
    );
  });
});
