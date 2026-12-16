/**
 * A research job whose words nothing backed, with only pages read (W9, ruling K12): one honest line
 * that names at most two sites with their links, never a list of page titles, never a site that
 * turned the reader away, and never "Want the rest?" after it. On real SQL through the job's real
 * hand-back. Made-up banks and pages.
 */
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Database from "@db";
import { workerKinds } from "@core/orchestration/kinds";
import { backgroundTasks } from "@db/schema/tasks";
import { createMadeFile } from "@db/services/files";
import {
  ensureConversation,
  provisionChannelIdentity,
} from "@db/services/messaging";
import { moveTask, readTask, saveEvidence } from "@db/services/tasks";

const out = vi.hoisted(() => {
  const results: {
    text: string;
    bubbles?: readonly string[];
    link?: { readonly label: string; readonly url: string };
    pickLink?: { readonly label: string; readonly url: string };
  }[] = [];
  return { results, composed: "" };
});

vi.mock("@agent/lib/orchestration/control", () => ({
  tickSoon: () => undefined,
  retireWorkers: async () => undefined,
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  deliverWorkResult: async (input: {
    text: string;
    bubbles?: readonly string[];
    link?: { readonly label: string; readonly url: string };
    pickLink?: { readonly label: string; readonly url: string };
  }) => {
    out.results.push({
      text: input.text,
      bubbles: input.bubbles,
      link: input.link,
      pickLink: input.pickLink,
    });
    return { outcome: "sent" };
  },
}));
vi.mock("@agent/lib/documents/results", () => ({
  prepareResultFile: async () => undefined,
  resultFileLine: () => undefined,
  // No file carries the words here (OF1).
  pageOnWords: async () => undefined,
  pageRidesOnFile: async () => false,
  resultFileCarrier: async () => undefined,
  // No picture is left to go, and nothing was listed to preview (CBK12).
  picturesToGo: async () => false,
  // What still goes, as every send reads it (PCM14): nothing here.
  stillToGo: async () => [],
  previewOfJob: async () => ({ listed: [], main: undefined }),
  sendResultFiles: async () => undefined,
}));
vi.mock("@compose/production", async () => {
  const { default: plane } = await import("@config/control-plane");
  return {
    productionComposition: {
      source: { effective: async () => ({ plane }) },
      meter: { flush: async () => undefined },
      stackFor: () => ({
        blob: { get: async () => undefined },
        llm: { complete: async () => ({ text: out.composed }) },
      }),
    },
  };
});

const client = new PGlite();
const database = drizzle(client);
const { deliverIfFinished } = await import("@agent/lib/orchestration/fan-in");

beforeAll(async () => {
  await migrate(database, { migrationsFolder: "db/migrations" });
  // SAFETY: PGlite implements the same query-builder contract, and only the driver changes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real services on a real SQL database.
  vi.spyOn(Database, "db", "get").mockReturnValue(database as never);
});
afterAll(async () => {
  await client.close();
});
beforeEach(() => {
  out.results.length = 0;
});

type Item = Parameters<typeof saveEvidence>[1]["items"][number];

const page = (id: string, url: string, title: string): Item => ({
  id,
  kind: "page",
  source: "web_fetch",
  url,
  text: `${title}\nFees, onboarding and what the account costs each month, as the bank writes it on its own page.`,
});

/** A portal's block page, kept as a page by a version before SBR1. */
const blockPage: Item = {
  id: "eblock",
  kind: "page",
  source: "web_fetch",
  url: "https://www.taxportal.example/services/startup",
  text: "Request Rejected\nThe requested URL was rejected. Please consult with your administrator.",
};

/** A store's reader refusal, as the page-read chain writes it (SH4). */
const refusal: Item = {
  id: "erefused",
  kind: "refused",
  source: "web_fetch",
  url: "https://www.walledbank.example/business",
  text: JSON.stringify({ site: "walledbank.example", why: "turned_away" }),
};

async function jobEnded(
  name: string,
  kind: "research" | "flight",
  items: readonly Item[],
  judged: {
    readonly kept: readonly { text: string; evidence: string[] }[];
    readonly couldNotCheck?: readonly string[];
  } = { kept: [] },
  /** Stopped on a limit instead of finishing. */
  stopReason?: "budget",
  /**
   * The browser's card of these options, kept with the job naming the record it was drawn from, as
   * `report_options` keeps it (OFC1, PCM25): since PCM25 a card goes only as such a file (PCM31).
   */
  cardOf?: string
) {
  const { identity } = await provisionChannelIdentity(database, {
    channel: "simulator",
    externalId: `person-${name}`,
    market: "dev",
    method: "channel_sender",
    syntheticEmail: `person-${name}@channel.invalid`,
  });
  const conversationId = await ensureConversation(database, {
    channel: "simulator",
    providerConversationId: `thread-${name}`,
    userId: identity.userId,
    market: "dev",
  });
  const id = randomUUID();
  const spec = workerKinds[kind];
  const request =
    kind === "flight"
      ? "Find a Delhi to Sydney flight on a Friday, at most one stop, under $900."
      : "Compare the 5 best business bank accounts for a small software company that bills US clients.";
  await database.insert(backgroundTasks).values({
    id,
    rootId: id,
    conversationId,
    userId: identity.userId,
    market: "dev",
    channel: "simulator",
    subjectHash: "h",
    originTurnKey: `turn-${name}`,
    kind,
    label:
      kind === "flight" ? "Delhi to Sydney flight" : "business bank accounts",
    request,
    assignment: request,
    grantedTools: [...spec.tools],
    readOnly: spec.readOnly,
    tainted: false,
    stepLimit: spec.stepLimit,
    deadlineAt: new Date(Date.now() + spec.deadlineMs),
    budgetMicros: spec.budgetMicros,
    traceId: randomUUID().replaceAll("-", ""),
  });
  await saveEvidence(database, { taskId: id, items: [...items] });
  if (cardOf !== undefined) {
    await createMadeFile(database, {
      id: randomUUID(),
      conversationId,
      userId: identity.userId,
      market: "dev",
      taskId: id,
      kind: "image",
      format: "png",
      title: "DEL to SYD, Fridays",
      name: "options.png",
      mediaType: "image/png",
      bytes: 3,
      blobKey: `made/${name}-card`,
      page: { checkedAt: Date.now(), sources: [], drawnFrom: cardOf },
      expiresAt: new Date(Date.now() + 86_400_000),
    });
  }
  const now = Date.now();
  await moveTask(database, { taskId: id, to: "running", now });
  if (stopReason !== undefined) {
    await moveTask(database, { taskId: id, to: "failed", now, stopReason });
    const stopped = await readTask(database, id);
    if (!stopped) throw new Error("no task");
    await deliverIfFinished(stopped.rootId);
    return out.results.at(-1);
  }
  await moveTask(database, { taskId: id, to: "judging", now });
  await moveTask(database, {
    taskId: id,
    to: "done",
    now,
    verdict: judged.kept.length > 0 ? "partial" : "fail",
    judged: {
      kept: [...judged.kept],
      hedged: [],
      marked: false,
      incomplete: false,
      couldNotCheck: [...(judged.couldNotCheck ?? [])],
      honest: judged.kept.length === 0,
    },
  });
  const row = await readTask(database, id);
  if (!row) throw new Error("no task");
  await deliverIfFinished(row.rootId);
  return out.results.at(-1);
}

const researchEndedUnbacked = (name: string, items: readonly Item[]) =>
  jobEnded(name, "research", items);

describe("a research job with only pages read and nothing backed (W9, K12)", () => {
  it("says one honest line naming two sites with their links, no titles, no refused site, no 'Want the rest?'", async () => {
    const sent = await researchEndedUnbacked("two-sites", [
      blockPage,
      refusal,
      page(
        "e1",
        "https://www.bankone.example/startup-current-account",
        "Open Startup Current Account For Small Business"
      ),
      page(
        "e2",
        "https://banktwo.example/current-account",
        "Open Current Account Online"
      ),
      page(
        "e3",
        "https://banktwo.example/startup",
        "Best Startup Current Account"
      ),
      page(
        "e4",
        "https://www.bankone.example/fees",
        "Startup Current Account Fees & Charges"
      ),
    ]);
    expect(sent?.text).toBe(
      "I read pages on business bank accounts, but nothing I found there held up when I checked. The closest pages were bankone.example (https://www.bankone.example/startup-current-account) and banktwo.example (https://banktwo.example/current-account)."
    );
    expect(sent?.bubbles).toHaveLength(1);
    expect(sent?.text).not.toMatch(
      /Pages I'd read|couldn't confirm|Want the rest\?|taxportal|walledbank|Open Startup/iu
    );
  });

  it("names the one site when only one gave a page", async () => {
    const sent = await researchEndedUnbacked("one-site", [
      blockPage,
      page(
        "e1",
        "https://www.bankone.example/startup-current-account",
        "Open Startup Current Account For Small Business"
      ),
      page(
        "e2",
        "https://www.bankone.example/fees",
        "Startup Current Account Fees & Charges"
      ),
    ]);
    expect(sent?.text).toBe(
      "I read pages on business bank accounts, but nothing I found there held up when I checked. The closest page was bankone.example (https://www.bankone.example/startup-current-account)."
    );
  });

  it("says the honest line alone when every page turned the reader away", async () => {
    const sent = await researchEndedUnbacked("all-refused", [
      blockPage,
      refusal,
    ]);
    expect(sent?.text).not.toMatch(
      /closest|Pages I'd read|taxportal|Want the rest\?/iu
    );
    // Row ANA1's wording of the line for a job that produced nothing at all.
    expect(sent?.text).toMatch(
      /couldn't back up anything I found, so I won't guess/u
    );
  });
});

/** Fares the job's own search listed, kept as a card by `report_options` (W20). */
const listedFares: Item = {
  id: "efares",
  kind: "options",
  source: "report_options",
  url: "https://fares.example/del-syd",
  text: JSON.stringify({
    heading: "DEL to SYD, Fridays",
    vertical: "flight",
    offers: [
      {
        id: "1",
        title: "Skyline Air, 1 stop",
        supplier: "Skyline Air",
        price: { amountMinor: 3_870_600, currency: "INR" },
        stops: 1,
        link: "https://fares.example/del-syd/fri-18-dec",
      },
      {
        id: "2",
        title: "Harbour Jet, 1 stop",
        supplier: "Harbour Jet",
        price: { amountMinor: 4_120_000, currency: "INR" },
        stops: 1,
        link: "https://fares.example/del-syd/fri-11-dec",
      },
    ],
  }),
};

describe("a flight search's answer leads with its pick (W20)", () => {
  it("says the pick and its price first, as its site showed it, its link as a button, and the gap after it in one line", async () => {
    out.composed = "";
    const sent = await jobEnded(
      "flight-pick",
      "flight",
      [
        page(
          "efare",
          "https://fares.example/del-syd",
          "Delhi to Sydney flights"
        ),
        listedFares,
      ],
      {
        kept: [
          {
            text: "No qualifying flight or final total was verified, so there is no proof of a fare ready for payment.",
            evidence: ["efares"],
          },
        ],
        couldNotCheck: ["the airline's own final total"],
      },
      undefined,
      "efares"
    );
    const first = sent?.bubbles?.[0] ?? sent?.text ?? "";
    expect(first.split("\n")[0]).toBe(
      "Number 1 on the card is Skyline Air, 1 stop at ₹38,706, from fares.example."
    );
    // Its link goes under the words as a button, byte for byte, never as their text (SXS2-P3-3),
    // and as the site's own page, never as a page of ours (SXS2-P3-7).
    expect(sent?.pickLink).toEqual({
      label: "Open on fares.example",
      url: "https://fares.example/del-syd/fri-18-dec",
    });
    expect(sent?.link).toBeUndefined();
    expect(sent?.text).not.toContain("https://");
    const text = sent?.text ?? "";
    expect(text.indexOf("Number 1 on the card")).toBeLessThan(
      text.indexOf("No qualifying flight")
    );
    // Row AZ10 (under ANA1): the worker's first gap, said as what it couldn't find out.
    expect(text).toContain(
      "I couldn't find out: the airline's own final total."
    );
  });

  it("leads with the pick when nothing it said stood, too", async () => {
    const sent = await jobEnded(
      "flight-unbacked",
      "flight",
      [listedFares],
      undefined,
      undefined,
      "efares"
    );
    expect((sent?.text ?? "").split("\n")[0]).toBe(
      "Number 1 on the card is Skyline Air, 1 stop at ₹38,706, from fares.example."
    );
    expect(sent?.pickLink?.url).toBe(
      "https://fares.example/del-syd/fri-18-dec"
    );
    expect(sent?.link).toBeUndefined();
  });

  it("sends a search's own long link whole as a button under the words, never cut (C3)", async () => {
    // The acceptance run's link was cut to its path and opened an empty search (28).
    const search = `https://fares.example/travel/flights/search?tfs=${"CBwQAhoo_".repeat(50)}&curr=INR`;
    const longFares: Item = {
      ...listedFares,
      id: "elongfares",
      text: listedFares.text.replace(
        '"https://fares.example/del-syd/fri-18-dec"',
        JSON.stringify(search)
      ),
    };
    expect(longFares.text).toContain(search);
    const sent = await jobEnded(
      "flight-long-link",
      "flight",
      [longFares],
      undefined,
      undefined,
      "elongfares"
    );
    expect((sent?.text ?? "").split("\n")[0]).toBe(
      "Number 1 on the card is Skyline Air, 1 stop at ₹38,706, from fares.example."
    );
    expect(sent?.text).not.toContain("tfs=");
    // The fare's own button, as every flight pick's link goes (SXS2-P3-3), never a page of ours
    // (SXS2-P3-7): the same button C3 asked for, whole (SXR2I-2).
    expect(sent?.pickLink).toEqual({
      label: "Open on fares.example",
      url: search,
    });
    expect(sent?.link).toBeUndefined();
  });

  // Since PCM25 the browser's card goes only as a kept file: where none was kept, or it was held,
  // nothing names a card, and the words carry the list the number counts in (PCM31).
  it("names no card where none goes: the same pick, by its number in the list the words carry", async () => {
    const sent = await jobEnded("flight-no-card", "flight", [listedFares]);
    const text = sent?.text ?? "";
    expect(text).not.toContain("on the card");
    expect(text).toMatch(/^1\. Skyline Air · 1 stop · ₹38,706/mu);
    expect(text).toMatch(/^2\. Harbour Jet · 1 stop · ₹41,200/mu);
    expect(sent?.pickLink?.url).toBe(
      "https://fares.example/del-syd/fri-18-dec"
    );
  });

  it("names no card where none goes after a stop at a limit either, and lists both", async () => {
    const sent = await jobEnded(
      "flight-no-card-limit",
      "flight",
      [listedFares],
      undefined,
      "budget"
    );
    const text = sent?.text ?? "";
    expect(text).not.toContain("on the card");
    expect(text).toMatch(/^1\. Skyline Air · 1 stop · ₹38,706/mu);
    expect(text).toMatch(/^2\. Harbour Jet · 1 stop · ₹41,200/mu);
  });
});

describe("a browser's job with pages read and how far it got (BR8 beside K12)", () => {
  it("names the closest site on a line of its own, then how far the browser got, never a title list", async () => {
    const sent = await jobEnded(
      "flight-reached",
      "flight",
      [
        page(
          "efare",
          "https://fares.example/del-syd",
          "Delhi to Sydney flights from ₹38,706"
        ),
        {
          id: "esnap",
          kind: "page",
          source: "browser_snapshot",
          url: "https://flights.first.example/search",
          text: "Search results\nFares for Delhi to Sydney on Friday.",
        },
      ],
      { kept: [] },
      "budget"
    );
    const lines = (sent?.text ?? "").split("\n");
    expect(lines).toContain(
      "The closest page was fares.example (https://fares.example/del-syd)."
    );
    expect(lines.at(-1)).toMatch(/^My browser got as far as /u);
    expect(sent?.text).not.toMatch(
      /Pages I'd read|Delhi to Sydney flights from/u
    );
  });
});
