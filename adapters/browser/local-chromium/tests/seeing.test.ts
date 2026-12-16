/**
 * Seeing the page (wave 3c K), in real Chromium through this adapter, on the made-up pages in
 * `tests/helpers/seeing-sites.ts`: what only the platform's facts show, secret values kept out of
 * every channel, the see chain and its trace, and the scroller layouts A to N.
 */
import type { Server } from "node:http";
import { chromium } from "playwright-core";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { BrowserPort, PageSnapshot } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import {
  newSiteState,
  siteEgress,
  startSite,
} from "@tests/helpers/browser-sites";
import type { SiteState } from "@tests/helpers/browser-sites";
import { chromiumForSuite } from "@tests/helpers/chromium";
import { gatherFacts, newEnricher } from "../cdp-enrich";
import { createLocalChromiumPort } from "../port";

// Each case opens a page in real Chromium and acts on it: past the 5 s default with four files at
// once on four cores, as CI's shards run (the Linux run of BG-3, decision EV16).
vi.setConfig({ testTimeout: 30_000 });

const chromiumPath = chromiumForSuite("seeing the page") ?? "";
const haveChromium = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

let state: SiteState = newSiteState();
let site: { server: Server; port: number };
let port: BrowserPort;

beforeAll(async () => {
  site = await startSite(() => state);
  port = createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: siteEgress(site.port),
  });
});

afterAll(() => {
  site.server.close();
});

beforeEach(() => {
  state = newSiteState();
});

async function open(path: string) {
  const session = await port.create(
    {
      workspaceId: "seeing",
      persistProfile: false,
      takeoverExpected: false,
      startUrl: `http://book.example${path}`,
    },
    ctl
  );
  return session.id;
}

async function withPage<T>(path: string, run: (id: string) => Promise<T>) {
  const id = await open(path);
  try {
    return await run(id);
  } finally {
    await port.destroy(id, ctl);
  }
}

/** The ref on the tree line that holds these words. */
function refOn(tree: string, words: RegExp) {
  const line = tree.split("\n").find((candidate) => words.test(candidate));
  const ref = line ? /\[((?:f\d+:)?e\d+)\]/u.exec(line)?.[1] : undefined;
  if (!ref) throw new Error(`no ref on a line like ${String(words)}:\n${tree}`);
  return ref;
}

/** Everything a reading carries, as one string, for "is this value anywhere in it". */
const everything = (snapshot: PageSnapshot) => JSON.stringify(snapshot);

describe.skipIf(!haveChromium)("seeing the page", () => {
  it("reads time slots that only a script's click listener makes usable, and presses one", async () => {
    await withPage("/see/listeners", async (id) => {
      const page = await port.observe(id, ctl);
      const tree = page.tree ?? "";
      for (const time of ["6:30 pm", "7:30 pm", "8:30 pm"]) {
        const element = page.elements.find((found) => found.name === time);
        expect(element?.via).toBe("listener");
      }
      // The list's delegating wrapper is not read as one big control.
      expect(
        page.elements.some((found) => /Copper Pot.*Juniper/u.test(found.name))
      ).toBe(false);
      expect(page.see?.channel).toBe("dom");
      expect(page.see?.enriched?.clickables).toBe(3);
      await port.act(id, { type: "click", ref: refOn(tree, /7:30 pm/u) }, ctl);
      expect(state.reached.at(-1)).toContain("slot=1930");
    });
  });

  it("reads the dates inside a closed shadow root, and the resolver finds where to press one", async () => {
    await withPage("/see/closed", async (id) => {
      const page = await port.observe(id, ctl);
      const tree = page.tree ?? "";
      expect(tree).toContain("|SHADOW| <date-strip>");
      expect(tree).toMatch(/November/u);
      const date = page.elements.find((found) => found.name === "13 November");
      expect(date?.via).toBe("shadow");
      expect(date?.role).toBe("button");
      expect(page.see?.enriched?.closedShadowRoots).toBe(1);
    });
    // The ladder's coordinate rung (wave 3c L) presses it by its box: the resolver on its own.
    const browser = await chromium.launch({ executablePath: chromiumPath });
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.route("**/*", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<date-strip></date-strip><p id="out"></p><script>customElements.define("date-strip", class extends HTMLElement { constructor() { super(); const root = this.attachShadow({ mode: "closed" }); root.innerHTML = '<button data-oi-ref="e7">13 November</button>'; root.querySelector("button").addEventListener("click", () => { document.getElementById("out").textContent = "pressed"; }); } });</script>`,
        })
      );
      await page.goto("http://book.example/");
      const point = await newEnricher(() => context).pointOfRef(page, "e7");
      expect(point).toBeDefined();
      await page.mouse.click(point?.x ?? 0, point?.y ?? 0);
      expect(await page.textContent("#out")).toBe("pressed");
    } finally {
      await browser.close();
    }
  });

  it("reads a control that is a button only through ElementInternals, by its accessibility role", async () => {
    await withPage("/see/internals", async (id) => {
      const page = await port.observe(id, ctl);
      const reserve = page.elements.find((found) => found.name === "Reserve");
      expect(reserve?.via).toBe("ax");
      expect(reserve?.role).toBe("button");
      // Every attribute value the page can write is quoted (SCV-PV2).
      expect(page.tree ?? "").toMatch(/<reserve-button role="button">Reserve/u);
      await port.act(
        id,
        { type: "click", ref: refOn(page.tree ?? "", /Reserve/u) },
        ctl
      );
      expect(state.reached.at(-1)).toContain("place=Saffron");
    });
  });

  // One of the two places the boundary's off path differs from v0.33.7 (SCV-PV11): the tree
  // writes role=, type=, kind= and expanded= quoted, a page's own quote made a single one, so no
  // page ends a mark early. v0.33.7 wrote them bare, `expanded=a"b>c` closing the mark at its `>`.
  it("writes every attribute value a page can write quoted, so none ends a mark early (SCV-PV2, SCV-PV11)", async () => {
    await withPage("/see/quoted", async (id) => {
      const tree = (await port.observe(id, ctl)).tree ?? "";
      expect(tree).toMatch(/<div role="button">Reserve/u);
      expect(tree).toMatch(/<button expanded="a'b>c">More fares/u);
      expect(tree).toMatch(/<input type="te'xt>" kind="x'y>z"/u);
      expect(tree).not.toMatch(/(?:role|type|kind|expanded)=[^"\s]/u);
    });
  });

  it("names an icon button by the accessibility tree when its markup gives no name we read", async () => {
    await withPage("/see/icon", async (id) => {
      const page = await port.observe(id, ctl);
      expect(
        page.elements.some((found) => found.name === "Remove tickets")
      ).toBe(true);
      expect(page.see?.enriched?.axNames).toBeGreaterThanOrEqual(1);
    });
  });

  it("keeps every live secret and personal value out of the reading, on the DOM and the ax channel", async () => {
    const values = ["Fake-Pass-7731", "4111 1111 1111 1111", "804512", "2468"];
    await withPage("/see/secrets", async (id) => {
      for (const from of ["dom", "ax"] as const) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One channel, then the other.
        const page = await port.observe(id, ctl, { from });
        const all = everything(page);
        for (const value of values) expect(all).not.toContain(value);
        for (const name of ["Password", "Card number", "Code", "PIN"]) {
          const field = page.elements.find((found) =>
            found.name.startsWith(name)
          );
          expect({ from, name, secret: field?.secret }).toEqual({
            from,
            name,
            secret: true,
          });
        }
        expect(page.see?.channel).toBe(from);
      }
    });
  });

  it("strips live values from the facts before anything reads them", async () => {
    const browser = await chromium.launch({ executablePath: chromiumPath });
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.setContent(
        `<input type="password" id="p"><input autocomplete="cc-number" id="c" value="4000 0000 0000 0002"><input autocomplete="one-time-code" id="o"><textarea id="t"></textarea><div id="d">Book</div><script>document.getElementById("p").value = "Fake-Pass-7731"; document.getElementById("o").value = "804512"; document.getElementById("t").value = "Fake-Note-5590"; document.getElementById("d").addEventListener("click", () => {});</script>`
      );
      const session = await context.newCDPSession(page);
      const facts = await gatherFacts(session, true);
      const seen = JSON.stringify(facts);
      for (const value of [
        "Fake-Pass-7731",
        "4000 0000 0000 0002",
        "804512",
        "Fake-Note-5590",
      ]) {
        expect(seen).not.toContain(value);
      }
      expect(facts.clickable.length).toBe(1);
    } finally {
      await browser.close();
    }
  });

  it("goes to the accessibility tree when the DOM reading of a page has nothing to use, and says so in the trace", async () => {
    await withPage("/see/hero", async (id) => {
      const page = await port.observe(id, ctl);
      expect(page.see?.channel).toBe("ax");
      expect(page.see?.fallbacks).toEqual([
        { channel: "dom", reason: "empty" },
      ]);
      expect(page.tree ?? "").toMatch(/Find a table/u);
      await port.act(
        id,
        { type: "click", ref: refOn(page.tree ?? "", /Find a table/u) },
        ctl
      );
      expect(state.reached.at(-1)).toContain("party=2");
      // The trace holds channel names, reasons and counts, and none of the page's words.
      expect(JSON.stringify(page.see)).not.toMatch(/table|party|Book/iu);
    });
  });

  it("asks for a picture when the DOM and the accessibility tree both read a drawn page as nothing", async () => {
    await withPage("/see/drawn", async (id) => {
      const page = await port.observe(id, ctl);
      expect(page.see?.channel).toBe("screenshot");
      expect(page.see?.fallbacks.map((fallback) => fallback.channel)).toEqual([
        "dom",
        "ax",
      ]);
      expect(page.signals.canvas).toBe(true);
    });
  });

  it("stays on the DOM channel for every booking fixture, enriched and as small as before", async () => {
    const paths = [
      "/",
      "/results",
      "/header",
      "/widget",
      "/shadow",
      "/banner",
      "/covered",
      "/city",
      "/party",
      "/modal",
      "/dialog",
      "/lazy",
      "/steps?n=3",
      "/pay",
      "/inject",
      "/overlays",
    ];
    for (const path of paths) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One page at a time.
      await withPage(path, async (id) => {
        const page = await port.observe(id, ctl);
        expect({
          path,
          channel: page.see?.channel,
          enriched: page.see?.enriched !== undefined,
        }).toEqual({ path, channel: "dom", enriched: true });
      });
    }
  }, 60_000);
});

/** Which hotels a reading shows, by number. */
function hotels(tree: string) {
  return [...tree.matchAll(/Book Hotel (\d+)/gu)].map((match) =>
    Number(match[1])
  );
}

describe.skipIf(!haveChromium)("the scroller layouts A to N", () => {
  // A to F, J and N: a page scroll with no ref moves what really scrolls, and the head and tail
  // say how much is left from that scroller.
  for (const layout of ["a", "b", "c", "d", "f", "j"]) {
    it(`layout ${layout.toUpperCase()}: says more is below, scrolls the real scroller with no ref, and reads further`, async () => {
      await withPage(`/scroll/${layout}`, async (id) => {
        const first = await port.observe(id, ctl);
        expect(first.tree ?? "").toMatch(/pages below/u);
        const before = Math.max(...hotels(first.tree ?? ""));
        const scrolled = await port.act(id, { type: "scroll", pages: 3 }, ctl);
        expect(scrolled.moved).toBe(true);
        const after = await port.observe(id, ctl);
        expect(Math.max(...hotels(after.tree ?? ""))).toBeGreaterThan(before);
        expect(after.tree ?? "").toMatch(/pages above/u);
      });
    });
  }

  it("layout E: the window scrolls through a wrapper that holds still", async () => {
    await withPage("/scroll/e", async (id) => {
      await port.observe(id, ctl);
      const scrolled = await port.act(id, { type: "scroll", pages: 2 }, ctl);
      expect(scrolled.moved).toBe(true);
      expect((await port.observe(id, ctl)).tree ?? "").toMatch(/pages above/u);
    });
  });

  for (const layout of ["g", "h", "i"]) {
    it(`layout ${layout.toUpperCase()}: reads rows on screen whatever holds them`, async () => {
      await withPage(`/scroll/${layout}`, async (id) => {
        const page = await port.observe(id, ctl);
        const seen = hotels(page.tree ?? "");
        expect(seen.length).toBeGreaterThan(10);
        expect(Math.min(...seen)).toBeGreaterThan(100);
      });
    });
  }

  it("layout K: scrolls a list inside a modal by its ref, and nothing else", async () => {
    await withPage("/scroll/k", async (id) => {
      const page = await port.observe(id, ctl);
      const list = refOn(page.tree ?? "", /\|scroll\|.*<div>/u);
      const scrolled = await port.act(
        id,
        { type: "scroll", ref: list, pages: 2 },
        ctl
      );
      expect(scrolled.moved).toBe(true);
      const after = await port.observe(id, ctl);
      expect(after.tree ?? "").toMatch(/\[Start of page\]/u);
      expect(after.tree ?? "").toMatch(/19:[0-9]{2}/u);
    });
  });

  it("layout L: a ref inside a body that scrolls itself scrolls the body", async () => {
    await withPage("/scroll/l", async (id) => {
      const page = await port.observe(id, ctl);
      expect(page.tree ?? "").toMatch(/\|scroll\| \[e\d+\]<body>/u);
      const row = refOn(page.tree ?? "", /Book Hotel 3\b/u);
      const scrolled = await port.act(
        id,
        { type: "scroll", ref: row, pages: 2 },
        ctl
      );
      expect(scrolled.moved).toBe(true);
    });
  });

  it("layout M: a ref inside a frame scrolls the frame's own scroller", async () => {
    await withPage("/scroll/m", async (id) => {
      const page = await port.observe(id, ctl);
      const row = refOn(page.tree ?? "", /f\d+:e\d+\].*Book Hotel 2\b/u);
      const scrolled = await port.act(
        id,
        { type: "scroll", ref: row, pages: 2 },
        ctl
      );
      expect(scrolled.moved).toBe(true);
      const after = await port.observe(id, ctl);
      expect(Math.max(...hotels(after.tree ?? ""))).toBeGreaterThan(20);
    });
  });

  it("layout N: the window scrolls, not the fixed panel under the middle", async () => {
    await withPage("/scroll/n", async (id) => {
      await port.observe(id, ctl);
      const scrolled = await port.act(id, { type: "scroll", pages: 2 }, ctl);
      expect(scrolled.moved).toBe(true);
      const after = await port.observe(id, ctl);
      expect(after.tree ?? "").toMatch(/pages above/u);
      // The panel's first line is still where it was.
      expect(after.tree ?? "").toMatch(/Chat line 0\b/u);
    });
  });
});
