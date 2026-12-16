/**
 * Our own public status page (decisions MS8 and KI1), from a fixture feed in the feed's own shape:
 * the overall state, each component with 90 days of bars and its uptime, an incident happening
 * now with its updates newest first, a past one, the subscribe form, and nothing from anywhere
 * else. The page on the real feed and real SQL is `tests/status/status-page.test.ts`.
 */
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { uptimeBars } from "@core/status/model";
import type { DayOfChecks } from "@core/status/model";
import { statusFeedSchema } from "../../_lib/feed";
import type { StatusFeed } from "../../_lib/feed";
import { statusBoardPage, statusBoardPolicy } from "../page";
import { statusBoardStyle } from "../style";

const now = Date.UTC(2026, 10, 14, 9, 30);
const dayMs = 86_400_000;
const dayOf = (ago: number) =>
  new Date(now - ago * dayMs).toISOString().slice(0, 10);

/** Checks every day for 80 days, a bad day 3 days ago, and nothing before. */
const modelDays: DayOfChecks[] = Array.from({ length: 80 }, (_, ago) => ({
  day: dayOf(ago),
  checks: 1440,
  failed: ago === 3 ? 144 : 0,
  worst: ago === 3 ? "down" : "ok",
}));
const modelBars = uptimeBars(modelDays, now);
const replyBars = uptimeBars(
  Array.from({ length: 90 }, (_, ago) => ({
    day: dayOf(ago),
    checks: 1440,
    failed: 0,
    worst: "ok" as const,
  })),
  now
);

const feed: StatusFeed = statusFeedSchema.parse({
  version: 1,
  name: "Agent",
  generatedAt: new Date(now).toISOString(),
  state: "partial_outage",
  components: [
    {
      id: "messaging",
      name: "Replies",
      state: "operational",
      checkedAt: new Date(now - 30_000).toISOString(),
      current: true,
      uptime: replyBars.uptime,
      days: replyBars.bars,
    },
    {
      id: "models",
      name: "Thinking and writing",
      state: "partial_outage",
      checkedAt: new Date(now - 30_000).toISOString(),
      current: true,
      uptime: modelBars.uptime,
      days: modelBars.bars,
    },
  ],
  incidents: [
    {
      id: "inc-now",
      status: "identified",
      impact: "partial_outage",
      components: ["models"],
      openedAt: new Date(now - 20 * 60_000).toISOString(),
      resolvedAt: null,
      updates: [
        {
          at: new Date(now - 20 * 60_000).toISOString(),
          status: "investigating",
          body: "We're looking into problems with Thinking and writing.",
        },
        {
          at: new Date(now - 5 * 60_000).toISOString(),
          status: "identified",
          body: "We found it <b>and</b> are fixing it.",
        },
      ],
    },
    {
      id: "inc-past",
      status: "resolved",
      impact: "major_outage",
      components: ["messaging"],
      openedAt: new Date(now - 3 * dayMs).toISOString(),
      resolvedAt: new Date(now - 3 * dayMs + 3_600_000).toISOString(),
      updates: [
        {
          at: new Date(now - 3 * dayMs).toISOString(),
          status: "investigating",
          body: "We're looking into problems with Replies.",
        },
        {
          at: new Date(now - 3 * dayMs + 3_600_000).toISOString(),
          status: "resolved",
          body: "This is resolved. Replies has worked normally for 30 minutes.",
        },
      ],
    },
  ],
});

const page = statusBoardPage({ feed });

describe("a page whose checks have stopped (cold audit 124)", () => {
  const checked = new Date(now - 20 * 60_000).toISOString();
  const stale = statusFeedSchema.parse({
    ...feed,
    state: "unknown",
    incidents: [],
    components: [
      {
        ...feed.components[0],
        state: "unknown",
        checkedAt: checked,
        current: false,
      },
    ],
  });
  const stalePage = statusBoardPage({ feed: stale });

  it("says it cannot confirm the service, never that everything works", () => {
    expect(stalePage).toContain("We can&#39;t confirm the service right now.");
    expect(stalePage).toContain("Not checked recently");
    expect(stalePage).not.toContain("Everything is working normally.");
  });

  it("stamps the newest check's time, not the time the page was asked for", () => {
    expect(stalePage).toContain(
      `<time datetime="${checked}">Checked 14 Nov 2026, 09:10 UTC</time>`
    );
    expect(stalePage).not.toContain(`datetime="${stale.generatedAt}"`);
  });
});

/** The HTML of one component's list item. */
function componentHtml(id: string) {
  const found = new RegExp(
    `<li class="component" id="c-${id}">.*?</li>`,
    "u"
  ).exec(page)?.[0];
  if (found === undefined) throw new Error(`No component ${id} on the page.`);
  return found;
}

describe("the public status page (MS8, KI1)", () => {
  it("says the overall state and when it was checked, in UTC", () => {
    expect(page).toContain("<title>UltraAgent status</title>");
    expect(page).toContain("Some things aren&#39;t working right now.");
    // The newest check's time (30 seconds before the page), never the request's (cold audit 124).
    expect(page).toContain("Checked 14 Nov 2026, 09:29 UTC");
  });

  it("lists each component with its state in words and 90 days of bars", () => {
    const models = componentHtml("models");
    expect(models).toContain("Thinking and writing");
    expect(models).toContain("Partly down");
    expect(models.match(/class="bar[ "]/gu)).toHaveLength(90);
    // Ten days before the checks began are no data, never up.
    expect(models.match(/class="bar"/gu)).toHaveLength(10);
    expect(models).toContain(`no checks ran`);
    // The bad day is the worst it was, with its share of checks that passed.
    expect(models).toContain(
      `class="bar w-down" role="img" aria-label="11 Nov 2026: 90% of checks passed"`
    );
    expect(models).toContain(`${String(modelBars.uptime)}% uptime`);
    expect(modelBars.uptime).toBeLessThan(100);
    const replies = componentHtml("messaging");
    expect(replies).toContain("Working normally");
    expect(replies.match(/class="bar w-ok"/gu)).toHaveLength(90);
    expect(replies).toContain("100% uptime");
    expect(replies).toContain("90 days ago");
    expect(replies).toContain("Today");
  });

  it("shows the incident happening now, with what it affects and its updates newest first", () => {
    const open = /<section aria-labelledby="open".*?<\/section>/u.exec(
      page
    )?.[0];
    expect(open).toBeDefined();
    expect(open).toContain("Partial outage · Identified");
    expect(open).toContain("Affects Thinking and writing");
    expect(open?.indexOf("We found it")).toBeLessThan(
      open?.indexOf("We&#39;re looking into problems") ?? 0
    );
    // An update's words are a person's or config's, and still never HTML.
    expect(open).toContain("We found it &lt;b&gt;and&lt;/b&gt; are fixing it.");
    expect(open).not.toContain("<b>");
    expect(open).not.toContain("inc-past");
  });

  it("keeps a resolved incident under the past 14 days", () => {
    const past = /<section aria-labelledby="past".*?<\/section>/u.exec(
      page
    )?.[0];
    expect(past).toContain("Major outage · Resolved");
    expect(past).toContain("Affects Replies");
    expect(past).toContain("has worked normally for 30 minutes");
    const quiet = statusBoardPage({
      feed: { ...feed, state: "operational", incidents: [] },
    });
    expect(quiet).toContain("No incidents in the past 14 days.");
    expect(quiet).toContain("Everything is working normally.");
    expect(quiet).not.toContain('aria-labelledby="open"');
  });

  it("carries the status emails form, and only the page's own line for its answer", () => {
    expect(page).toContain('<form action="/status/subscribe" method="post"');
    expect(page).toContain('name="consent" type="checkbox" value="yes"');
    const sent = statusBoardPage({ feed, result: "sent" });
    expect(sent).toContain("Check your inbox for a link to confirm.");
    const forged = statusBoardPage({
      feed,
      result: "<script>alert(1)</script>",
    });
    expect(forged).not.toContain("alert(1)");
    expect(forged).not.toContain('role="status"');
  });

  it("says it cannot show the status when the feed could not be read, and keeps the form", () => {
    const down = statusBoardPage({ feed: undefined });
    expect(down).toContain("We can&#39;t show our status right now.");
    expect(down).toContain('<form action="/status/subscribe"');
    expect(down).not.toContain('class="component"');
  });
});

describe("what the page reads, and what it loads", () => {
  it("reads only the feed's own shape: a field the feed does not have is refused", () => {
    expect(() =>
      statusFeedSchema.parse({ ...feed, operator: "someone@example.com" })
    ).toThrow(/Unrecognized key|Too small/u);
    expect(() =>
      statusFeedSchema.parse({
        ...feed,
        components: [{ ...feed.components[0], vendor: "a-vendor" }],
      })
    ).toThrow(/Unrecognized key|Too small/u);
    expect(() =>
      statusFeedSchema.parse({
        ...feed,
        components: [
          { ...feed.components[0], days: feed.components[0]?.days.slice(1) },
        ],
      })
    ).toThrow(/Unrecognized key|Too small/u);
  });

  it("runs no script, loads nothing from another origin, and is light", async () => {
    expect(page).not.toContain("<script");
    expect(page).not.toMatch(/(?:src|href|action)="(?:https?:)?\/\//u);
    expect(page).not.toMatch(/\.woff2?|\/_next\//u);
    expect(gzipSync(page).length).toBeLessThan(20 * 1024);
    const policy = await statusBoardPolicy();
    const hash = createHash("sha256").update(statusBoardStyle).digest("base64");
    expect(page).toContain(`<style>${statusBoardStyle}</style>`);
    expect(policy).toContain(`style-src 'sha256-${hash}'`);
    expect(policy).toContain("script-src 'none'");
    expect(policy).toContain("form-action 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
  });
});
