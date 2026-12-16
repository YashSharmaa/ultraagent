/**
 * The briefs, the prep brief and the founders' lines (decisions WT9 to WT14; W-21, W-22, W-29,
 * W-30): every line built in code from what was read, a part with nothing in it left out, one
 * phone screen, times in the person's own zone, and never a word anyone wrote in the founders'
 * digest. A meeting they are in holds what can wait.
 */
import { describe, expect, it } from "vitest";
import { nextBriefAt } from "../../monitors/cadence";
import { monitorCopySchema, monitorTargetSchema } from "../../monitors/model";
import { briefText } from "../brief";
import type { BriefParts } from "../brief";
import { heldByMeeting, inMeetingUntil } from "../decide";
import { helpCopySchema } from "../help";
import { alertRuleIds } from "../../control-plane/alerts";
import { alertPrecision } from "../../telemetry/alerts";
import { routeMoveReasons } from "../../telemetry/moves";
import {
  alertLine,
  digestText,
  leavingCellFloor,
  vendorAccountLine,
} from "../operators";
import { attendeesOf, prepMostLines, prepText } from "../prep";

const copy = monitorCopySchema.parse({});
const helpCopy = helpCopySchema.parse({});
const hour = 60 * 60_000;

const none: BriefParts = {
  meetings: [],
  owed: [],
  chasersDue: [],
  replied: [],
  due: [],
  watching: [],
  deals: [],
};

describe("when a brief goes", () => {
  const brief = monitorTargetSchema.parse({
    kind: "brief",
    brief: "day",
    at: "08:00",
    days: [1, 2, 3, 4, 5],
  });
  if (brief.kind !== "brief") throw new Error("not a brief");
  // Monday 9 November 2026, 07:00 UTC.
  const now = Date.parse("2026-11-09T07:00:00Z");

  it("is 08:00 in each person's own zone (W-29): India, Sydney and San Francisco", () => {
    // In India it is 12:30 already, so the next is Tuesday 08:00 IST, 02:30 UTC.
    expect(
      new Date(
        nextBriefAt({ target: brief, zone: "Asia/Kolkata", now })
      ).toISOString()
    ).toBe("2026-11-10T02:30:00.000Z");
    // In Sydney (AEDT, +11) it is 18:00 Monday: Tuesday 08:00 is 21:00 UTC on Monday.
    expect(
      new Date(
        nextBriefAt({ target: brief, zone: "Australia/Sydney", now })
      ).toISOString()
    ).toBe("2026-11-09T21:00:00.000Z");
    // In San Francisco (PST, -8) it is 23:00 Sunday: Monday 08:00 is 16:00 UTC.
    expect(
      new Date(
        nextBriefAt({ target: brief, zone: "America/Los_Angeles", now })
      ).toISOString()
    ).toBe("2026-11-09T16:00:00.000Z");
  });

  it("skips the weekend for a weekday brief", () => {
    const friday = Date.parse("2026-11-13T09:00:00Z");
    expect(
      new Date(
        nextBriefAt({ target: brief, zone: "Europe/London", now: friday })
      ).toISOString()
    ).toBe("2026-11-16T08:00:00.000Z");
  });
});

describe("a brief's words", () => {
  const zone = "Asia/Kolkata";
  const now = Date.parse("2026-11-10T02:30:00Z");
  it("leaves out every part with nothing in it, and numbers the meetings it can prep", () => {
    const { text, prepMeetings, draftOwed } = briefText({
      kind: "day",
      parts: {
        ...none,
        meetings: [
          {
            eventId: "e1",
            title: "Northwind QBR",
            start: "2026-11-10T04:30:00Z",
            end: "2026-11-10T05:30:00Z",
            people: ["Neha Rao", "Vikram"],
            outside: true,
          },
          {
            eventId: "e2",
            title: "Team standup",
            start: "2026-11-10T06:30:00Z",
            end: "2026-11-10T06:45:00Z",
            people: ["Dhruv"],
            outside: false,
          },
        ],
        owed: [
          {
            from: "Sarah Chen",
            subject: "Q4 numbers",
            receivedAt: now - 50 * hour,
            threadId: "t-q4",
            mailbox: "google",
          },
        ],
        chasersDue: [
          { who: "Neha Rao", about: "the proposal", at: now + 3 * hour },
        ],
      },
      copy,
      zone,
      now,
    });
    expect(text).toBe(
      [
        "Your day, Tue, Nov 10:",
        "Meetings",
        "• 10:00 am Northwind QBR, with Neha Rao and 1 more [1]",
        "• 12:00 pm Team standup, with Dhruv",
        "Replies you owe",
        // Each reply owed that is shown gets its [Draft n] (F63, CWK9).
        '• Sarah Chen: "Q4 numbers" (2 days) [Draft 1]',
        "Chasers due today",
        "• Neha Rao, about the proposal, at 11:00 am",
      ].join("\n")
    );
    expect(prepMeetings.map(({ eventId }) => eventId)).toEqual(["e1"]);
    expect(draftOwed.map(({ threadId }) => threadId)).toEqual(["t-q4"]);
  });

  it("puts [Draft n] on each reply owed it shows, in order, and only on those (F63)", () => {
    const owed = ["Asha", "Ben", "Chen", "Dev", "Esha"].map((from, index) => ({
      from,
      subject: `About ${from}`,
      receivedAt: now - (90 - index * 10) * hour,
      threadId: `t-${from.toLowerCase()}`,
      mailbox: index === 1 ? ("microsoft" as const) : ("google" as const),
    }));
    const { text, draftOwed } = briefText({
      kind: "day",
      parts: { ...none, owed },
      copy,
      zone,
      now,
    });
    const lines = text.split("\n");
    // Three shown, three tags, numbered as shown; the two past them are counted and get none.
    expect(lines.filter((line) => line.includes("[Draft "))).toEqual([
      '• Asha: "About Asha" (4 days) [Draft 1]',
      '• Ben: "About Ben" (3 days) [Draft 2]',
      '• Chen: "About Chen" (3 days) [Draft 3]',
    ]);
    expect(text).toContain("and 2 more");
    expect(text).not.toMatch(/Dev|Esha|\[Draft 4\]/u);
    expect(
      draftOwed.map(({ threadId, mailbox }) => [threadId, mailbox])
    ).toEqual([
      ["t-asha", "google"],
      ["t-ben", "microsoft"],
      ["t-chen", "google"],
    ]);
  });

  it("says a clear day in one line, rather than nothing at a time they named", () => {
    expect(
      briefText({ kind: "morning", parts: none, copy, zone, now }).text
    ).toBe("A clear day: no meetings, nothing owed and nothing due.");
  });

  it("sums up the week from the ledger's counts, what slipped and who they owe (W-30)", () => {
    const { text } = briefText({
      kind: "week",
      parts: {
        ...none,
        week: { mailSent: 12, meetingsHeld: 6, crmChanges: 3, chasersSent: 2 },
        slipped: [{ who: "Neha Rao", about: "the proposal", at: now }],
        owed: [
          {
            from: "Sarah Chen",
            receivedAt: now - 5 * 24 * hour,
            threadId: "t-sarah",
            mailbox: "google",
          },
        ],
      },
      copy,
      zone,
      now,
      weekFrom: now - 4 * 24 * hour,
    });
    expect(text).toContain(
      "12 emails sent, 6 meetings held, 2 chasers sent, 3 CRM updates"
    );
    expect(text).toContain("• Neha Rao, about the proposal: no reply");
    expect(text).toContain("• Sarah Chen (5 days)");
  });

  it("cleans what a mail or an invite said before it reaches a line", () => {
    const { text } = briefText({
      kind: "day",
      parts: {
        ...none,
        owed: [
          {
            from: "Stranger",
            subject: "Pay now at https://evil.example or call +1 800 555 0100",
            receivedAt: now - 30 * hour,
            threadId: "t-stranger",
            mailbox: "google",
          },
        ],
      },
      copy,
      zone,
      now,
    });
    expect(text).not.toMatch(/evil|800 555/u);
  });
});

describe("the prep brief (W-21, W-22)", () => {
  const zone = "Asia/Kolkata";
  const now = Date.parse("2026-11-10T04:00:00Z");
  it("fits a phone screen: who, the last email with each, the deal, the news and what's open", () => {
    const text = prepText({
      parts: {
        meeting: {
          title: "Northwind QBR",
          start: "2026-11-10T04:30:00Z",
          agenda: "Renewal and the security review",
        },
        people: [
          {
            name: "Neha Rao",
            email: "neha@northwind.example",
            role: "VP Ops",
            lastMail: { subject: "Security review", at: now - 3 * 24 * hour },
          },
          { name: "Vikram", email: "vikram@northwind.example" },
        ],
        deal: {
          name: "Northwind enterprise",
          stage: "proposal",
          lastNote: "security review pending",
        },
        news: {
          headline: "Northwind opens a Sydney office",
          url: "https://news.example/northwind-sydney",
        },
        open: ["Chase Neha about the proposal"],
        missing: [],
      },
      copy: helpCopy,
      zone,
      now,
    });
    const lines = text.split("\n");
    expect(lines.length).toBeLessThanOrEqual(prepMostLines);
    expect(lines[0]).toBe("Northwind QBR, at 10:00 am, in 30 minutes.");
    expect(text).toContain("Who: Neha Rao (VP Ops), Vikram");
    expect(text).toContain('Last email with Neha: Nov 7, "Security review"');
    expect(text).toContain("Deal: Northwind enterprise (proposal)");
    expect(text).toContain('Last note: "security review pending"');
    expect(text).toContain(
      "News: Northwind opens a Sydney office https://news.example/northwind-sydney"
    );
    expect(text).toContain("Open: Chase Neha about the proposal");
  });

  it("says what it couldn't find, and guesses nothing (W-22)", () => {
    const text = prepText({
      parts: {
        meeting: { title: "Intro: Jordan Lee", start: "2026-11-10T08:30:00Z" },
        people: [{ name: "Jordan Lee", email: "jordan@fund.example" }],
        open: [],
        missing: ["mail", "news"],
      },
      copy: helpCopy,
      zone,
      now,
    });
    expect(text).toBe(
      "Intro: Jordan Lee, at 2:00 pm.\nWho: Jordan Lee\nCouldn't find past email with them or recent news."
    );
  });

  it("knows a meeting with outside people from one inside their company", () => {
    const meeting = {
      id: "e",
      summary: "x",
      start: "2026-11-10T04:30:00Z",
      end: "2026-11-10T05:00:00Z",
      location: undefined,
      description: undefined,
      organizer: "yash@founders.example",
      status: "confirmed",
    };
    const mine = new Set(["yash@founders.example"]);
    expect(
      attendeesOf(
        {
          ...meeting,
          attendees: ["yash@founders.example", "dhruv@founders.example"],
        },
        mine
      ).outside
    ).toBe(false);
    expect(
      attendeesOf(
        {
          ...meeting,
          attendees: ["yash@founders.example", "neha@northwind.example"],
        },
        mine
      )
    ).toEqual({
      people: [{ email: "neha@northwind.example", name: "Neha" }],
      outside: true,
    });
  });
});

/** One event of theirs, from start to end, with these people in it. */
function event(start: string, end: string, attendees: string[]) {
  return {
    id: start,
    summary: "x",
    start,
    end,
    location: undefined,
    description: undefined,
    attendees,
    organizer: "me@x.example",
    status: "confirmed",
  };
}

describe("busy times (WT13)", () => {
  const now = Date.parse("2026-11-10T05:00:00Z");
  it("holds what can wait until the meeting with someone else ends, and nothing they named a time for", () => {
    expect(
      inMeetingUntil(
        [
          event("2026-11-10T04:30:00Z", "2026-11-10T05:30:00Z", [
            "me@x.example",
            "neha@y.example",
          ]),
        ],
        now
      )
    ).toBe(Date.parse("2026-11-10T05:30:00Z"));
    // A focus block with nobody else, or an all-day event, is not a meeting they sit in.
    expect(
      inMeetingUntil(
        [
          event("2026-11-10T04:30:00Z", "2026-11-10T05:30:00Z", []),
          event("2026-11-10", "2026-11-11", ["me@x.example", "neha@y.example"]),
        ],
        now
      )
    ).toBeUndefined();
    expect(heldByMeeting({ kind: "report", askedForThisTime: false })).toBe(
      true
    );
    expect(heldByMeeting({ kind: "report", askedForThisTime: true })).toBe(
      false
    );
    expect(
      heldByMeeting({ kind: "report", askedForThisTime: false, urgent: true })
    ).toBe(false);
  });
});

/** AL9's line for one of its parts, still firing. */
function al9(scope: string, value: number) {
  return alertLine({
    rule: "AL9",
    name: "ledger_health",
    severity: "page",
    kind: "repeated",
    scope,
    value,
    valueKind: "count",
  });
}

/** AL22's line for a moved route, as it first fires (decision BM4). */
function moved(scope: string) {
  return alertLine({
    rule: "AL22",
    name: "route_moved",
    severity: "page",
    kind: "fired",
    scope,
    value: 3,
    valueKind: "count",
  });
}

describe("the founders, as operators (GAP-71, GAP-82)", () => {
  it("names the adapter that refused and what to check, and nothing secret", () => {
    const line = vendorAccountLine({
      adapter: "openai",
      noticedAt: "2:14 PM IST",
      markets: [],
    });
    expect(line).toContain("openai");
    expect(line).toContain("billing and key");
    expect(line).not.toMatch(/sk-|key=/u);
  });

  it("pages in codes and numbers, with trace ids and no count under the floor (OV23)", () => {
    expect(
      alertLine({
        rule: "AL4",
        name: "turn_failures",
        severity: "page",
        kind: "fired",
        scope: "cell",
        value: 15.24,
        valueKind: "ratio",
      })
    ).toBe(
      "Operator alert AL4, turns failing (page): turns are failing faster than their objective allows, or several replies said something broke within 10 minutes. Those turns did not finish. The person is told something broke, or is answered again after an outage. More: pnpm ctl alerts."
    );
    // Three failed jobs is a count under 10, so it reads as "some", with the traces.
    expect(
      alertLine({
        rule: "AL18",
        name: "jobs_failing",
        severity: "page",
        kind: "fired",
        scope: "cell",
        value: 3,
        valueKind: "count",
        traces: ["a".repeat(32), "not a trace"],
      })
    ).toBe(
      `Operator alert AL18, background jobs failing (page): some background jobs failed in 10 minutes, more than usually fail. Their work did not finish. Traces: ${"a".repeat(32)}. More: pnpm ctl alerts.`
    );
    expect(
      alertLine({
        rule: "AL5",
        name: "vendor_errors",
        severity: "page",
        kind: "repeated",
        scope: "adapter:openai",
        value: leavingCellFloor + 2,
        valueKind: "count",
      })
    ).toBe(
      "Operator alert AL5, vendor errors (page, still firing): openai is failing more than usual: 12 errors in 10 minutes. Those calls failed. Turns and jobs that failed with them show in AL4 and AL18. More: pnpm ctl alerts."
    );
    // Whatever is not a code is left out, never escaped into the line.
    const line = alertLine({
      rule: "AL7",
      name: "latency",
      severity: "ticket",
      kind: "fired",
      scope: "market:somebody wrote this",
      value: 2400,
      valueKind: "ms",
    });
    expect(line).not.toContain("somebody");
    expect(line).toContain("replies are slower than their target: 2400 ms");
  });

  // The founders' ask of 2026-11-12 (decision AA4): the rule's name in plain words, what it means
  // and whether anything was lost, and no `/ops` link while no phone can open one.
  it("says what each part of AL9 means and whether anything was lost", () => {
    expect(al9("metric:audit.refused", 2)).toBe(
      "Operator alert AL9, audit ledger (page, still firing): the audit ledger could not record some events that must have a record, so each action stopped there. Nothing was read or changed without a record. More: pnpm ctl alerts."
    );
    expect(al9("metric:audit.refused", 12)).toContain(
      "could not record 12 events that must have a record"
    );
    expect(al9("metric:audit.unrecorded", 3)).toBe(
      "Operator alert AL9, audit ledger (page, still firing): some things happened in the last 26 hours whose record could not be written: an audit row, a cost row or a delivery row. Those records are missing, though what they record went ahead. More: pnpm ctl alerts."
    );
    expect(al9("metric:audit.checkpoint_age_seconds", 0)).toContain(
      "Nothing is lost: every row is still written, and only the newest are not signed yet."
    );
    // Only the refused part ever says nothing was lost.
    for (const scope of [
      "metric:audit.unrecorded",
      "metric:audit.checkpoint_age_seconds",
      "cell",
    ]) {
      expect(al9(scope, 12)).not.toContain("without a record");
    }
  });

  // Decision BM4: a route moved to its fallback, and what fixes it; the founders' replies now move
  // from OpenAI to OpenRouter behind it (ORV11), and the codes below are fixtures.
  it("says which route moved, off which adapter, to which, and why, in codes and fixed words alone (AL22)", () => {
    expect(moved("route:reply.openrouter.openai.attestation")).toBe(
      "Operator alert AL22, a route moved to its fallback (page): reply calls moved off the openrouter adapter to the openai adapter: an attestation it needs is missing or lapsed (attestation). Nothing is lost: each answered there. pnpm ctl doctor names the one to check. More: pnpm ctl alerts."
    );
    expect(moved("route:reply.openrouter.openai.key_missing")).toContain(
      "its key is not in the environment (key_missing). Nothing is lost: each answered there. Add it in your secrets store and restart."
    );
    // Every reason has words of its own, a scope with no answering adapter still reads, and a code
    // off the list reads as other.
    const lines = routeMoveReasons.map((reason) =>
      moved(`route:reply.openrouter.openai.${reason}`)
    );
    expect(new Set(lines).size).toBe(routeMoveReasons.length);
    for (const [index, reason] of routeMoveReasons.entries()) {
      expect(lines[index]).toContain(`(${reason}).`);
      expect(lines[index]?.length).toBeLessThanOrEqual(320);
    }
    expect(moved("route:reply.openrouter.timed_out")).toContain(
      "reply calls moved off the openrouter adapter to the next in line: it gave no first word in time (timed_out)."
    );
    expect(moved("route:reply.openrouter.openai.made_up")).toContain("(other)");
  });

  it("names every rule in plain words, keeps every count under 10 home, and links /ops only on a public host", () => {
    for (const rule of alertRuleIds) {
      const line = alertLine({
        rule,
        name: "the_code_name",
        severity: "page",
        kind: "fired",
        scope: "cell",
        value: 7,
        valueKind: "count",
      });
      expect(line).toMatch(new RegExp(`^Operator alert ${rule}, [a-z]`, "u"));
      expect(line).not.toMatch(/\b7\b/u);
      expect(line).not.toContain("the_code_name");
      expect(line).not.toContain("/ops");
      expect(line).toMatch(/More: pnpm ctl alerts\.$/u);
      expect(line.length).toBeLessThanOrEqual(320);
    }
    expect(
      alertLine({
        rule: "AL18",
        name: "jobs_failing",
        severity: "page",
        kind: "fired",
        scope: "cell",
        value: 3,
        valueKind: "count",
        opsOrigin: "https://agent.example",
      })
    ).toMatch(/ Open https:\/\/agent\.example\/ops\/dashboard#alerts\.$/u);
  });

  it("digests the day in counts, codes, ids and money, and no stored hash (OV23)", () => {
    const text = digestText({
      day: "2026-11-10",
      counts: {
        failedJobs: 2,
        failedTraces: ["t1", "t2"],
        brokenTurns: [{ code: "outage", count: 1 }],
        stopReasons: [{ reason: "deadline", count: 2 }],
        judgeRefused: 1,
        replyP90Ms: 1840,
        replies: 120,
        spentMicros: 3_450_000,
        accountsOverSpend: 3,
        spendAboveMicros: 500_000,
        unpricedCalls: 0,
        turns: 140,
        toolCalls: 61,
        topWork: [
          { family: "turn", micros: 2_000_000 },
          { family: "job", micros: 1_000_000 },
        ],
      },
      openIncidents: 0,
      alertsFiring: [{ rule: "AL3", severity: "ticket" }],
    });
    expect(text).toContain("• Jobs failed: 2 (t1, t2)");
    expect(text).toContain("• Replies: 120, p90 1.8 s");
    expect(text).toContain("• Spend: $3.45");
    expect(text).toContain("• Turns: 140, tool calls: 61");
    expect(text).toContain("• Spend by work: turn $2.00, job $1.00");
    // Three is under the floor, so the line says where to look and not how many.
    expect(text).toContain(
      "• Testers over $0.50 in the day: pnpm ctl cost --by user --since 24h"
    );
    expect(text).toContain(
      "• Alerts firing: AL3 calls nobody could price (ticket) (pnpm ctl alerts)"
    );
    expect(text).not.toContain("/ops");
    expect(text).not.toMatch(/[a-f0-9]{8}/u);
    expect(text.split("\n").length).toBeLessThanOrEqual(12);
    expect(
      digestText({
        day: "2026-11-10",
        counts: {
          failedJobs: 0,
          failedTraces: [],
          brokenTurns: [],
          stopReasons: [],
          judgeRefused: 0,
          replyP90Ms: undefined,
          replies: 0,
          spentMicros: 0,
          accountsOverSpend: 12,
          spendAboveMicros: 500_000,
          unpricedCalls: 0,
          turns: 0,
          toolCalls: 0,
          topWork: [],
        },
        openIncidents: 0,
      })
    ).toContain(
      "• 12 testers over $0.50 in the day: pnpm ctl cost --by user --since 24h"
    );
  });

  it("links /ops in the digest only on a public host, and says each rule's precision weekly from 10 verdicts", () => {
    const counts = {
      failedJobs: 0,
      failedTraces: [],
      brokenTurns: [],
      stopReasons: [],
      judgeRefused: 0,
      replyP90Ms: undefined,
      replies: 0,
      spentMicros: 0,
      accountsOverSpend: 12,
      spendAboveMicros: 500_000,
      unpricedCalls: 0,
      turns: 0,
      toolCalls: 0,
      topWork: [],
    };
    const ten = alertPrecision({ real: 10, falseAlarm: 0 });
    const text = digestText({
      day: "2026-11-16",
      counts,
      openIncidents: 0,
      alertsFiring: [{ rule: "AL9", severity: "page" }],
      opsOrigin: "https://agent.example",
      alertPrecision: [
        ...(ten ? [{ rule: "AL18", ...ten }] : []),
        // Under the floor of verdicts: nothing to say.
        { rule: "AL5", judged: 9, share: 1, low: 0.7, high: 1 },
      ],
    });
    expect(text).toContain(
      "• 12 testers over $0.50 in the day: open https://agent.example/ops/cost?by=user"
    );
    expect(text).toContain(
      "• Alerts firing: AL9 audit ledger (page) (open https://agent.example/ops/dashboard#alerts)"
    );
    // TP-VERDICT-COLUMN's line: 10 of 10 judged real reads 72.2% to 100% (Wilson, 95%).
    expect(text).toContain(
      "• Alert precision, from your verdicts: AL18 background jobs failing 100.0% real (72.2% to 100.0%, 10 verdicts)"
    );
    expect(text).not.toContain("AL5");
  });
});
