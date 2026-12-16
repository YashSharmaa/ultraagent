/**
 * Acting and verifying (wave 3c L), in real Chromium through this adapter, on the made-up pages in
 * `tests/helpers/acting-sites.ts`: the hear channel deciding what the page alone cannot, a cause on
 * every verdict, and the press ladder, which climbs only when nothing was sent.
 */
import type { Server } from "node:http";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { verify } from "@core/browser/steps";
import { judge } from "@core/browser/verify";
import type { Verdict } from "@core/browser/verify";
import type {
  ActOutcome,
  BrowserPort,
  ElementTarget,
} from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import {
  newSiteState,
  siteEgress,
  startSite,
} from "@tests/helpers/browser-sites";
import type { SiteState } from "@tests/helpers/browser-sites";
import { chromiumForSuite } from "@tests/helpers/chromium";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";

// Each case presses on a page in real Chromium and waits out what the page does after (a timer that
// navigates, a slow answer): 1.2 s to 3 s alone, and 4 s under a load of 17, against the 5 s default
// it lost in full checks (known-issues, the load rows). The cases that wait longest state 20 s of
// their own already, and this gives the rest the same (decision DTS6).
vi.setConfig({ testTimeout: 20_000 });

const chromiumPath = chromiumForSuite("acting and verifying") ?? "";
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

/** The ref on the tree line that holds these words. */
function refOn(tree: string, words: RegExp) {
  const line = tree.split("\n").find((candidate) => words.test(candidate));
  const ref = line ? /\[((?:f\d+:)?e\d+)\]/u.exec(line)?.[1] : undefined;
  if (!ref) throw new Error(`no ref on a line like ${String(words)}:\n${tree}`);
  return ref;
}

const writesTo = (path: string) =>
  state.reached.filter((line) => line === `POST book.example${path}`).length;

/** Open a page, press what holds these words once, read it again and judge it as the worker does. */
async function press(
  path: string,
  words: RegExp
): Promise<{
  outcome: ActOutcome;
  verdict: Verdict;
  pageAlone: string;
  afterUrl: string;
  ms: number;
  target: ElementTarget | null;
}> {
  const session = await port.create(
    {
      workspaceId: "acting",
      persistProfile: false,
      takeoverExpected: false,
      startUrl: `http://book.example${path}`,
    },
    ctl
  );
  try {
    const before = await port.observe(session.id, ctl);
    const ref = refOn(before.tree ?? "", words);
    const target = await port.target(session.id, { ref }, ctl);
    const started = performance.now();
    const outcome = await port.act(session.id, { type: "click", ref }, ctl);
    const ms = performance.now() - started;
    const after = await port.observe(session.id, ctl);
    const facts = {
      before,
      after,
      afterText: after.text,
      navigated: outcome.navigated,
      targetStillThere: after.elements.some(
        (element) => element.ref === ref && element.disabled !== true
      ),
    };
    return {
      outcome,
      ms,
      target,
      afterUrl: after.url,
      pageAlone: verify(facts),
      verdict: judge({
        ...facts,
        heard: outcome.heard,
        rungs: outcome.rungs,
        actedHost: "book.example",
        blocked: target?.enabled === false ? "disabled" : undefined,
        stillLoading: after.stillLoading,
      }),
    };
  } finally {
    await port.destroy(session.id, ctl);
  }
}

describe.skipIf(!haveChromium)("the hear channel", () => {
  it("confirms a save the site took with a 200 though the page did not change, pressed once", async () => {
    const { outcome, verdict, pageAlone } = await press(
      "/act/quiet",
      /Save changes/u
    );
    // The page alone calls it refuted, which is how it gets pressed a second time.
    expect(pageAlone).toBe("refuted");
    expect(verdict).toMatchObject({
      verification: "confirmed",
      proof: "hear",
      status: 200,
    });
    expect(outcome.rungs).toEqual([{ rung: "dom", outcome: "delivered" }]);
    expect(writesTo("/act/save")).toBe(1);
    // What crosses the port is method, host, kind and status: no path, no query, no body.
    const heard = JSON.stringify(outcome.heard);
    expect(heard).not.toContain("/act/save");
    expect(heard).not.toContain("Juniper");
  });

  it("refutes a save the site refused, as the page's state, and counts it once", async () => {
    const { verdict } = await press("/act/refuse", /Save changes/u);
    expect(verdict).toMatchObject({
      verification: "refuted",
      cause: "state",
      status: 422,
    });
    expect(writesTo("/act/refuse")).toBe(1);
  });

  it("waits for a slow answer and confirms it, and calls one past the cap a race", async () => {
    const slow = await press("/act/slow", /Save changes/u);
    expect(slow.verdict).toMatchObject({
      verification: "confirmed",
      proof: "hear",
    });
    expect(slow.ms).toBeLessThan(3000);
    const slower = await press("/act/slower", /Save changes/u);
    expect(slower.verdict).toMatchObject({
      verification: "inconclusive",
      cause: "race",
    });
  }, 20_000);

  it("takes no beacon and no other site's post for a save", async () => {
    const { verdict, outcome } = await press("/act/beacon", /Save changes/u);
    expect(outcome.heard?.requests.some(({ kind }) => kind === "other")).toBe(
      true
    );
    expect(verdict.verification).toBe("refuted");
    expect(verdict.cause).toBe("missed");
  });

  it("counts the page's errors after a press, and never carries their words", async () => {
    const { verdict, outcome } = await press("/act/errors", /Save changes/u);
    expect(outcome.heard?.consoleErrors).toBe(1);
    expect(outcome.heard?.pageErrors).toBe(1);
    expect(verdict).toMatchObject({
      verification: "refuted",
      cause: "missed",
      pageErrors: 2,
    });
    expect(JSON.stringify(outcome)).not.toContain("asha@example.com");
  });

  // Two presses on real Chromium, one waiting out the page's own timer, as this file's other
  // multi-press cases do: past the 5 s default with four files at once on four cores (the Linux
  // run of BG-3, decision EV16), so it has their 20 s.
  it("catches a navigation a timer starts after the press, and a form post that redirects", async () => {
    const late = await press("/act/late", /Continue/u);
    expect(late.outcome.navigated).toBe(true);
    expect(late.afterUrl).toContain("via=late");
    expect(late.verdict).toMatchObject({ verification: "confirmed" });
    const form = await press("/act/form", /Save place/u);
    expect(form.outcome.navigated).toBe(true);
    // The new page decides once it changed, and the site's answer goes with it (VA1).
    expect(form.verdict).toMatchObject({
      verification: "confirmed",
      proof: "page",
      status: 303,
    });
    expect(writesTo("/act/save-form")).toBe(1);
  }, 20_000);
});

describe.skipIf(!haveChromium)("the press ladder", () => {
  it("presses inside a closed shadow root by trusted input, after the selector cannot reach it", async () => {
    const { outcome, afterUrl, verdict, target } = await press(
      "/act/closed",
      /Save settings/u
    );
    // Read on the node itself, so the gate sees what it really is.
    expect(target).toMatchObject({ role: "button", name: "Save settings" });
    expect(outcome.rungs).toEqual([
      { rung: "dom", outcome: "unreachable" },
      { rung: "input", outcome: "delivered" },
    ]);
    expect(afterUrl).toContain("via=closed");
    expect(verdict.verification).toBe("confirmed");
  });

  it("presses a button whose middle is covered at a free point on it, with one click", async () => {
    const { outcome, afterUrl } = await press(
      "/act/edge",
      /Continue to your table/u
    );
    expect(outcome.rungs).toEqual([
      { rung: "dom", outcome: "covered" },
      { rung: "point", outcome: "delivered" },
    ]);
    expect(afterUrl).toContain("via=edge");
  });

  it("presses a button that never holds still by trusted input at its middle", async () => {
    const { outcome, afterUrl } = await press("/act/moving", /Continue/u);
    expect(outcome.rungs).toEqual([
      { rung: "dom", outcome: "not-ready" },
      { rung: "input", outcome: "delivered" },
    ]);
    expect(afterUrl).toContain("via=moving");
  }, 20_000);

  it("presses a checkbox hidden under its own label through the label, when the selector's checks never pass", async () => {
    const { outcome, afterUrl } = await press(
      "/act/hidden-box",
      /birthday cake/u
    );
    expect(outcome.rungs).toEqual([
      { rung: "dom", outcome: "not-ready" },
      { rung: "input", outcome: "delivered" },
    ]);
    expect(afterUrl).toContain("via=hidden-box");
  }, 20_000);

  it("never presses a switched-off control round its back", async () => {
    const { outcome, verdict } = await press("/act/disabled", /Pay now/u);
    expect(outcome.rungs).toEqual([{ rung: "dom", outcome: "not-ready" }]);
    expect(verdict).toMatchObject({ verification: "refuted", cause: "state" });
    expect(state.reached.some((line) => line.includes("via=disabled"))).toBe(
      false
    );
  }, 20_000);
});
