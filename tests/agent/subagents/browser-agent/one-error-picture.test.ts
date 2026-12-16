/**
 * One error picture per site per job (W21). The acceptance run's flight job sent three pictures of
 * the same flight search error page: the refusal picture in its first browser run, then a "where it
 * stopped" picture of that page in the same run and another in its second run. Through the real
 * page reading (`presentPage`) and the real `capture_browser_image`, two browser runs of one job:
 * what the site showed is kept once, a stopped picture of a site's error page already kept does not
 * go, and a stopped picture on another site still goes. Since SXS2-P3b-3 (amending RR1) what a site
 * showed is kept with the job for its result, and never sent as it happens. Pages made up in the
 * same shape.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newRun } from "@core/browser/steps";
import type { PageSnapshot } from "@core/ports/browser";
import type { RunState } from "@agent/subagents/browser-agent/lib/session";
import { toolContextFor } from "@tests/helpers/tool-context";

/** Evidence as the job keeps it, across its browser runs. */
interface Kept {
  readonly id?: string | undefined;
  readonly kind: string;
  readonly source: string;
  readonly url?: string | undefined;
  readonly text: string;
}

/** What the reading and the picture tool did, case by case. */
interface Seen {
  readonly runs: Map<string, RunState>;
  readonly evidence: Kept[];
  readonly pictures: string[];
  /** Pictures kept with the job for its result, never sent as they are taken (SXS2-P3b-3). */
  readonly kept: string[];
  page: PageSnapshot | undefined;
}

const seen = vi.hoisted((): Seen => ({
  runs: new Map(),
  evidence: [],
  pictures: [],
  kept: [],
  page: undefined,
}));

vi.mock("@agent/subagents/browser-agent/lib/session", () => {
  const runOf = (id: string): RunState => {
    const found = seen.runs.get(id);
    if (found) return found;
    const fresh: RunState = {
      ...newRun(0),
      shared: {},
      confirms: {},
      memory: [],
    };
    seen.runs.set(id, fresh);
    return fresh;
  };
  return {
    runOf,
    updateRun: (id: string, change: (run: RunState) => RunState) => {
      seen.runs.set(id, change(runOf(id)));
    },
    browserWork: <T>(work: () => Promise<T>) => work(),
    ownedBrowser: () =>
      Promise.resolve({
        port: {
          observe: () => Promise.resolve(seen.page),
          capture: () => Promise.resolve(new Uint8Array([1])),
        },
        ctl: { market: "in", signal: new AbortController().signal },
      }),
  };
});
vi.mock("@agent/subagents/browser-agent/lib/sites", () => ({
  inTheirMarketFor: (address: string) => Promise.resolve(address),
  holdSite: () => Promise.resolve(),
}));
vi.mock("@agent/subagents/browser-agent/lib/proof", () => ({
  sendPicture: (
    _auth: ReturnType<typeof toolContextFor>["session"]["auth"],
    picture: { readonly caption: string }
  ) => {
    seen.pictures.push(picture.caption);
  },
  keepPictureForResult: (
    _context: ReturnType<typeof toolContextFor>,
    picture: { readonly caption: string }
  ) => {
    seen.kept.push(picture.caption);
    return Promise.resolve();
  },
}));
// The real registry on its deployed seeds: the tool's note is worded as production words it.
vi.mock("@agent/lib/registry/turn", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    turnPrompts: (turn: { readonly market: string }) =>
      seedRegistry.forTurn(undefined, { market: turn.market }),
  };
});
vi.mock("@agent/lib/messaging/taint", () => ({
  notePageRead: () => Promise.resolve(),
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (_context: ReturnType<typeof toolContextFor>, item: Kept) => {
    seen.evidence.push(item);
    return Promise.resolve(item.id ?? "ev");
  },
}));
// One job: its evidence is what its runs kept, read back as the job's own.
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({ taskId: "job-1", market: "in", attempt: 1 }),
}));
vi.mock("@db/services/tasks", () => ({
  readTask: () => Promise.resolve(undefined),
  evidenceOfTask: () => Promise.resolve([...seen.evidence]),
}));

const { presentPage } =
  await import("@agent/subagents/browser-agent/lib/reading");
const { default: captureBrowserImage } =
  await import("@agent/subagents/browser-agent/tools/capture_browser_image");

const context = toolContextFor({ parentSessionId: "root-1" });
const capture = { capture: () => Promise.resolve(new Uint8Array([1])) };

function reading(url: string, title: string, text: string): PageSnapshot {
  return {
    url,
    title,
    text,
    elements: [{ ref: "e1", role: "button", name: "Reload" }],
    signals: {
      captcha: false,
      twoFactor: false,
      login: false,
      blocked: false,
      legalNotice: false,
      canvas: false,
    },
    fingerprint: `${url}|${text}`,
  };
}

const oops = (day: string) =>
  reading(
    `https://www.flightsearch.example/travel/flights/search?d=${day}`,
    "Flights - Find Cheap Flight Options",
    `Explore\nFlights\nOne way\n${day}\nOops, something went wrong.\nReload`
  );

const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 10);
  });

async function stoppedPicture(session: string, page: PageSnapshot) {
  seen.page = page;
  return captureBrowserImage.execute(
    { session_id: session, milestone: "stopped" },
    context
  );
}

beforeEach(() => {
  seen.runs.clear();
  seen.evidence.length = 0;
  seen.pictures.length = 0;
  seen.kept.length = 0;
});

describe("one error picture per site per job (W21)", () => {
  it("keeps the flight search's error page once across a job's two browser runs, and sends it never", async () => {
    // Run 1: the error page, its one reload, the error again: the refusal picture is kept.
    await presentPage(context, "b1", oops("Fri 20 Nov"), false, capture);
    await presentPage(context, "b1", oops("Fri 4 Dec"), false, capture);
    await settle();
    expect(seen.kept).toHaveLength(1);
    expect(seen.pictures).toEqual([]);
    // The worker then asks for a picture of where it stopped: the same error page, so none.
    const again = await stoppedPicture("b1", oops("Fri 18 Dec"));
    expect(again).not.toHaveProperty("caption");
    // Run 2 of the same job, a browser of its own: the error page, its one reload, the error
    // again, then a stopped picture of a reading this run has not shown. Only the job's own
    // refusal evidence knows the site's error page already went.
    await presentPage(context, "b2", oops("Fri 20 Nov"), false, capture);
    await presentPage(context, "b2", oops("Fri 27 Nov"), false, capture);
    await settle();
    const stopped = await stoppedPicture("b2", oops("Fri 11 Dec"));
    expect(stopped).not.toHaveProperty("caption");
    expect(stopped).toEqual({
      sent: "A picture of what flightsearch.example showed instead of the page is already kept with this job, so none was taken again: it goes to them only if this job finds nothing.",
    });
    await settle();
    expect(seen.kept).toEqual([
      "What flightsearch.example showed my browser instead of the page.",
    ]);
    expect(seen.pictures).toEqual([]);
  });

  it("still keeps the refusal picture of a second site, and sends a stopped picture of an ordinary page", async () => {
    await presentPage(context, "b1", oops("Fri 20 Nov"), false, capture);
    await presentPage(context, "b1", oops("Fri 4 Dec"), false, capture);
    await settle();
    const fares = reading(
      "https://www.airline.example/in/en/route/delhi-sydney",
      "Delhi to Sydney flights",
      "Delhi to Sydney\nFri 18 Dec from INR 27,000\nSelect"
    );
    // Their yes to take this fare to the step before payment is on the job's record: a booking
    // flow, where a picture of where it stopped goes while it works (PCM5).
    seen.evidence.push(theirYesToTheFare);
    const sent = await stoppedPicture("b2", fares);
    await settle();
    expect(sent).toHaveProperty("caption");
    expect(seen.kept).toHaveLength(1);
    expect(seen.pictures).toHaveLength(1);
    expect(seen.pictures[0]).toContain("airline.example");
  });
});

/** Their yes to take a fare to the step before payment, as the job's record keeps it (RR4). */
const theirYesToTheFare: Kept = {
  id: "offer-pass",
  kind: "tool_result",
  source: "offer_pass",
  text: `Their yes: ${JSON.stringify({ kind: "flight", number: 1, title: "Delhi to Sydney, Fri 18 Dec", site: "airline.example", price: "INR 27,000" })}`,
};

// PCM5, a hotel ask: "Which of these should I book? ... Pick one." Its browser asked a picture of
// where it stopped, one hotel's date picker, and it went between "On it" and the answer as "Where
// it stopped on kaihotels.example. Nothing is confirmed yet.".
describe("no picture of where it stopped while a job in no booking flow works (PCM5)", () => {
  it("keeps the page's reading for the job, sends nothing, and says nothing went", async () => {
    const picker = reading(
      "https://www.hotel.example/en-in/hotels/lumiera-goa",
      "Lumiera Resort & Spa, Goa",
      "Lumiera Resort & Spa, Goa\nSelect dates\nCheck-in\nCheck-out\nJanuary 2027"
    );
    const said = await stoppedPicture("b3", picker);
    await settle();
    expect(seen.pictures).toEqual([]);
    expect(seen.kept).toEqual([]);
    expect(JSON.stringify(said)).toContain("No picture goes to them");
    expect(JSON.stringify(said)).not.toContain("Nothing is confirmed");
    expect(
      seen.evidence.some(
        (item) =>
          item.kind === "page" && !/picture of this page went/u.test(item.text)
      )
    ).toBe(true);
  });
});

// Cold check of PCM5: a hotel's or a store's own page with an empty newsletter box reads as a
// booking's details step by its fields alone (`stageOfPage`), which opened the gate again.
describe("no picture while working of a page whose only booking look is an email box (PCM5)", () => {
  it("holds the picture where the run did nothing of a booking there", async () => {
    const page: PageSnapshot = {
      ...reading(
        "https://www.resort.example/en-in/stays/lagoon-goa",
        "Lagoon Resort, Goa",
        "Lagoon Resort, Goa\nSelect dates\nCheck-in\nCheck-out\nJanuary 2027\nStay in touch"
      ),
      elements: [
        { ref: "e1", role: "button", name: "Select dates" },
        { ref: "e2", role: "textbox", name: "Email address" },
        { ref: "e3", role: "button", name: "Subscribe" },
      ],
    };
    const said = await stoppedPicture("b4", page);
    await settle();
    expect(seen.pictures).toEqual([]);
    expect(seen.kept).toEqual([]);
    expect(JSON.stringify(said)).not.toContain("Nothing is confirmed");
  });

  it("sends it where the run typed their details into that form: a booking's details step", async () => {
    const page: PageSnapshot = {
      ...reading(
        "https://www.resort.example/en-in/book/guest",
        "Guest details",
        "Guest details\nFirst name\nEmail address"
      ),
      elements: [
        { ref: "e1", role: "textbox", name: "First name" },
        { ref: "e2", role: "textbox", name: "Email address" },
      ],
    };
    const run: RunState = {
      ...newRun(0),
      shared: { "resort.example": ["name", "email"] },
      confirms: {},
      memory: [],
    };
    seen.runs.set("b5", run);
    const sent = await stoppedPicture("b5", page);
    await settle();
    expect(sent).toHaveProperty("caption");
  });
});

// Cold verifier v1: the blocked branch of the once-a-job picture was untested (decision SX23).
describe("one block picture per site per job (W21)", () => {
  it("keeps a site's block page once across a job's two browser runs, and sends it never", async () => {
    const blocked = (day: string): PageSnapshot => {
      const page = reading(
        `https://www.flightsearch.example/travel/flights/search?d=${day}`,
        "Access Denied",
        `Access Denied\nYou don't have permission to access this page. Reference ${day}`
      );
      return { ...page, signals: { ...page.signals, blocked: true } };
    };
    await presentPage(context, "b1", blocked("a1"), false, capture);
    await settle();
    expect(seen.kept).toHaveLength(1);
    await presentPage(context, "b2", blocked("a2"), false, capture);
    await settle();
    expect(seen.kept).toHaveLength(1);
    expect(seen.pictures).toEqual([]);
  });
});
