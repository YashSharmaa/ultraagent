/**
 * A card row past the reading's window is checked against the live page (BA-CARD-RECHECK; the
 * browser-agent review's improvement 7; decisions PJ), through the worker's own `report_options`
 * and a real Chromium behind `local-chromium`.
 *
 * A listing of 40 rows, each about 400 characters, under a 2,500-character header. A reading keeps
 * the title and the first 6,000 characters of the page's text whatever the scroll, so it holds the
 * first eight rows. The model scrolled and reports rows 12 to 17, copied exactly: main dropped all
 * six as "the page does not show that name", and they are kept now, 6 of 6, each from its own row
 * on the live page. A row whose name is shown only where a person cannot see it is still dropped,
 * and so is one the live page does not show at all. Made-up stays and prices.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import type * as EveContext from "eve/context";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import type { EvidenceItem } from "@core/orchestration/report";
import type { AccessScope } from "@shared/identity/access-scope";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";
import { chromiumForSuite } from "@tests/helpers/chromium";
import { siteEgress } from "@tests/helpers/browser-sites";
import { toolContextFor } from "@tests/helpers/tool-context";

vi.mock("eve/context", async (original) => ({
  ...(await original<typeof EveContext>()),
  defineState: <T>(_name: string, initial: () => T) => {
    let value = initial();
    return {
      get: () => value,
      update: (change: (current: T) => T) => {
        value = change(value);
      },
    };
  },
}));

interface World {
  port: BrowserPort | undefined;
  /** The job's own record: what its readings wrote, in order. */
  readonly evidence: EvidenceItem[];
}
const world = vi.hoisted((): World => ({ port: undefined, evidence: [] }));

vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      stack: {
        browser: world.port,
        authorize: () => Promise.resolve({ outcome: "allow", reasons: [] }),
      },
      ctl: () => ({ market: "us", signal: new AbortController().signal }),
      routing: { market: "us" },
    }),
}));
vi.mock("@agent/subagents/browser-agent/lib/access", () => ({
  requireWorkerScope: () =>
    Promise.resolve({ userId: "user-1", workspaceId: "workspace-1" }),
}));
vi.mock("@agent/subagents/browser-agent/lib/owned-browser", () => ({
  requireOwnedBrowserSession: (_scope: AccessScope, sessionId: string) =>
    Promise.resolve({ sessionId, createdAt: "2026-11-13T00:00:00Z" }),
}));
vi.mock("@db/services/tasks", () => ({
  evidenceOfTask: () => Promise.resolve([...world.evidence]),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    _context: { readonly callId?: string },
    item: Omit<EvidenceItem, "id"> & { readonly id?: string }
  ) => {
    const id = item.id ?? `ev-${String(world.evidence.length + 1)}`;
    world.evidence.push({ ...item, id });
    return Promise.resolve(id);
  },
}));
// The card is drawn and sent by code elsewhere; what is kept is what is under test here.
vi.mock("@agent/lib/cards/options", () => ({
  drawOffersCard: () =>
    Promise.resolve({ bytes: new Uint8Array(), caption: "", links: [] }),
}));
vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sayStatus: () => undefined,
  sendPicture: () => undefined,
}));

const { default: reportOptions } =
  await import("@agent/subagents/browser-agent/tools/report_options");
const { startRun } = await import("@agent/subagents/browser-agent/lib/session");

const chromiumPath = chromiumForSuite("a card row checked again") ?? "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

/** A job's worker: its browser child reads and reports as this task. */
const auth = {
  current: {
    authenticator: "task-worker",
    principalId: "better-auth:user-1",
    principalType: "user" as const,
    attributes: {
      taskId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab",
      rootId: "3f2a9c1e-77aa-4c1b-9d2e-0123456789ab",
      attempt: "1",
      market: "us",
      channel: "telegram",
      subjectHash: "h",
      traceId: "0".repeat(32),
      grantedTools: "run_browser,finish_task",
      kind: "browser",
    },
  },
  initiator: null,
};

/** The made-up stays, one a row, with their prices. */
const stays = Array.from({ length: 40 }, (_unused, index) => ({
  name: `Harbour Stay ${String(index + 1).padStart(2, "0")}`,
  price: `$${String(120 + index)}`,
}));

/**
 * About 400 characters a row, as a listing draws one: its name, a link to its own page, beside its
 * price in the row's head, then what the listing says about it and a button to choose it.
 */
const rowOf = (
  stay: { readonly name: string; readonly price: string },
  hidden = false
) =>
  `<div class="row"><div class="head"><a href="/stay/${encodeURIComponent(stay.name)}"${hidden ? ' style="display:none"' : ""}>${stay.name}</a>${hidden ? "<span>A stay by the water</span>" : ""} <span class="price">${stay.price} a night</span></div><p>${"Quiet rooms, a garden, breakfast from seven and a walk to the harbour front. ".repeat(4)}Free cancellation up to two days before you arrive.</p><button>Select</button></div>`;

/** About 2,500 characters before the first row: a header, its links and its words. */
const header = `<header><h1>Stays by the harbour</h1><nav>${Array.from(
  { length: 60 },
  (_unused, index) =>
    `<a href="/area/${String(index)}">Area ${String(index)} by the sea</a>`
).join(
  " "
)}</nav><p>${"Every stay here is listed with its own nightly price and what it offers. ".repeat(18)}</p></header>`;

/** Row 41 shows its price but names itself only where a person cannot see it. */
const hiddenStay = { name: "Lantern Stay 41", price: "$199" };

const listing = `<!doctype html><html><head><meta charset="utf-8"><title>Stays</title></head><body>${header}<main>${stays
  .map((stay) => rowOf(stay))
  .join("")}${rowOf(hiddenStay, true)}</main></body></html>`;

let server: Server;
let serverPort = 0;
let port: BrowserPort;
const open: string[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    if ((request.url ?? "").endsWith("/listing")) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(listing);
      return;
    }
    response.writeHead(404, { "content-type": "text/html" });
    response.end("<html><body>Nothing here.</body></html>");
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  serverPort = z.object({ port: z.number() }).parse(server.address()).port;
  port = createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: () => Date.now(),
    pinnedEgress: siteEgress(serverPort),
  });
  world.port = port;
});

afterAll(() => {
  server.close();
});

beforeEach(() => {
  world.evidence.length = 0;
});

afterEach(async () => {
  await Promise.all(
    open.splice(0).map((id) => port.destroy(id, ctl).catch(() => undefined))
  );
});

/** The listing open in the browser, and its reading on the job's record as a snapshot keeps it. */
async function listingRead() {
  const session = await port.create(
    {
      workspaceId: "workspace-1",
      persistProfile: false,
      takeoverExpected: false,
      startUrl: "http://book.example/listing",
    },
    ctl
  );
  open.push(session.id);
  startRun(session.id, "book.example");
  const reading = await port.observe(session.id, ctl);
  world.evidence.push({
    id: "ereading",
    kind: "page",
    source: "browser_snapshot",
    url: reading.url,
    text: `${reading.title}\n${reading.text}`,
  });
  return { sessionId: session.id, reading };
}

const keptSchema = z.looseObject({
  kept: z.number(),
  dropped: z
    .array(z.object({ number: z.number(), why: z.string() }))
    .optional(),
});

async function report(
  sessionId: string,
  options: readonly { readonly name: string; readonly price: string }[]
) {
  const context = {
    ...toolContextFor({ auth, callId: `call-${String(Math.random())}` }),
    abortSignal: new AbortController().signal,
  };
  return keptSchema.parse(
    await reportOptions.execute(
      {
        session_id: sessionId,
        kind: "stay",
        heading: "Stays by the harbour",
        options: options.map((option) => ({
          evidence_id: "ereading",
          title: option.name,
          price_shown: option.price,
          currency: "USD",
        })),
      },
      context
    )
  );
}

describe.skipIf(chromiumPath === "")(
  "a card row past the reading's window (BA-CARD-RECHECK)",
  { timeout: 30_000 },
  () => {
    it("keeps rows 12 to 17 of a 40-row listing, 6 of 6, from the live page", async () => {
      const { sessionId, reading } = await listingRead();
      // The listing's shape as read: a header of about 2,500 characters and rows of about 400.
      const first = reading.text.indexOf(stays[0]?.name ?? "");
      const second = reading.text.indexOf(stays[1]?.name ?? "");
      console.log(
        `card-recheck: header ${String(first)}, row ${String(second - first)}, reading ${String(reading.text.length)}`
      );
      expect(Math.abs(first - 2500)).toBeLessThanOrEqual(150);
      expect(Math.abs(second - first - 400)).toBeLessThanOrEqual(30);
      // The reading's window: its first rows are in it, and rows 12 to 17 are not.
      expect(reading.text).toContain(stays[0]?.name);
      for (const stay of stays.slice(11, 17)) {
        expect(reading.text).not.toContain(stay.name);
      }
      const reported = await report(sessionId, stays.slice(11, 17));
      expect(reported.kept).toBe(6);
      expect(reported.dropped ?? []).toEqual([]);
      // Each from a reading of its own row at that address, never wider than its box.
      const rows = world.evidence.filter(
        ({ source, kind }) => source === "report_options" && kind === "page"
      );
      expect(rows).toHaveLength(6);
      for (const row of rows) {
        expect(row.url).toBe(reading.url);
        expect(row.text.length).toBeLessThanOrEqual(400);
      }
    });

    it("still drops a row whose name is shown only where nobody can see it, and one the page lacks", async () => {
      const { sessionId } = await listingRead();
      const reported = await report(sessionId, [
        hiddenStay,
        { name: "Marigold Stay 99", price: "$150" },
      ]);
      expect(reported.kept).toBe(0);
      expect(reported.dropped?.map(({ number }) => number)).toEqual([1, 2]);
    });

    it("leaves a row the reading held as it was, with no row read again", async () => {
      const { sessionId } = await listingRead();
      const reported = await report(sessionId, stays.slice(0, 2));
      expect(reported.kept).toBe(2);
      expect(
        world.evidence.filter(
          ({ source, kind }) => source === "report_options" && kind === "page"
        )
      ).toEqual([]);
    });
  }
);
