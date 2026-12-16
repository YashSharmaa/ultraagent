/**
 * W19 (ruling R3 of the first fixes round): a cookie or consent box is settled when the page is
 * read, by the choice that shares least, and recorded: the tool's reject-all, else necessary only
 * through its preference centre, else the box's own reject, else accept inside that box as the last
 * resort. A box that is not about cookies, or that holds a card field, a password, an amount or a
 * terms tick, is left alone, and so is a sign-in consent address. Real Chromium through the
 * local-chromium adapter, made-up sites on loopback reached through pinned egress.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

// Found on any machine, or skipped loudly; under CI a missing Chromium fails the suite (RC7).
const chromiumPath = chromiumForSuite("cookie boxes settled") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const fares = "<h1>Delhi to Sydney</h1><p>Fri 18 Dec from INR 27,000</p>";
const beacon = `<script>
function hit(what) { fetch("/done/" + what).catch(() => {}); }
</script>`;

/** A OneTrust-shaped box with no reject-all: accept, or its preference centre. */
const oneTrust = `<!doctype html><html><body>${fares}${beacon}
<div id="onetrust-consent-sdk">
  <div id="onetrust-banner-sdk" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:8px">
    <p>We use cookies to improve your experience. Customise Your Cookie Preferences.</p>
    <button id="onetrust-accept-btn-handler" onclick="hit('accepted'); document.getElementById('onetrust-consent-sdk').remove()">Accept All</button>
    <button id="onetrust-pc-btn-handler" onclick="document.getElementById('onetrust-banner-sdk').style.display='none'; document.getElementById('onetrust-pc-sdk').style.display='block'">Manage Consent Preferences</button>
  </div>
  <div id="onetrust-pc-sdk" role="dialog" style="display:none;position:fixed;top:0;left:0;right:0;background:#fff;padding:8px">
    <p>Strictly Necessary Cookies <input type="checkbox" class="category-switch-handler" id="nec" checked disabled></p>
    <p>Performance Cookies <input type="checkbox" class="category-switch-handler" id="perf" checked></p>
    <p>Targeting Cookies <input type="checkbox" class="category-switch-handler" id="target" checked></p>
    <button id="accept-recommended-btn-handler" onclick="hit('allowed-all')">Allow All</button>
    <button class="save-preference-btn-handler" onclick="hit('saved-perf-' + document.getElementById('perf').checked + '-target-' + document.getElementById('target').checked); document.getElementById('onetrust-consent-sdk').remove()">Confirm My Choices</button>
  </div>
</div></body></html>`;

const box = (
  inside: string,
  extra = ""
) => `<!doctype html><html><body>${fares}${beacon}
<div class="cookie-banner" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:8px">${inside}</div>${extra}</body></html>`;

/** OneTrust whose preference centre is drawn only once its settings button is pressed (KG14). */
const oneTrustLate = `<!doctype html><html><body>${fares}${beacon}
<div id="onetrust-consent-sdk">
  <div id="onetrust-banner-sdk" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:8px">
    <p>We use cookies to improve your experience.</p>
    <button id="onetrust-accept-btn-handler" onclick="hit('late-accepted'); document.getElementById('onetrust-consent-sdk').remove()">Accept All Cookies</button>
    <button id="onetrust-pc-btn-handler" onclick="hit('late-settings')">Cookie Settings</button>
  </div>
</div></body></html>`;

const pages = new Map<string, string>([
  ["/onetrust", oneTrust],
  ["/onetrust-late", oneTrustLate],
  [
    "/only-necessary",
    box(`<p>This site uses cookies.</p>
<button onclick="hit('kg-accepted-1')">Accept all cookies</button>
<button onclick="hit('kg-necessary'); this.parentElement.remove()">Only accept necessary cookies</button>`),
  ],
  [
    "/refuse-nonessential",
    box(`<p>This site uses cookies.</p>
<button onclick="hit('kg-accepted-2')">Accept all cookies</button>
<button onclick="hit('kg-refused'); this.parentElement.remove()">Refuse non-essential cookies</button>`),
  ],
  [
    "/no-thanks",
    box(`<p>We'd like to use cookies.</p>
<button onclick="hit('kg-accepted-3')">Accept all</button>
<button onclick="hit('kg-no-thanks'); this.parentElement.remove()">No thanks</button>`),
  ],
  [
    "/unknown-other",
    box(`<p>This site uses cookies.</p>
<button onclick="hit('kg-accepted-4')">Accept all</button>
<button onclick="hit('kg-other')">More options</button>`),
  ],
  [
    "/cookiebot-other",
    `<html><body>${fares}${beacon}<div id="CybotCookiebotDialog" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:8px">
<p>Diese Website verwendet Cookies.</p>
<button id="CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll" onclick="hit('cb-accepted')">Allow all</button>
<button onclick="hit('cb-other')">Nur Auswahl erlauben</button></div></body></html>`,
  ],
  [
    "/didomi-other",
    `<html><body>${fares}${beacon}<div id="didomi-notice" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:8px">
<p>Nous utilisons des cookies.</p>
<button id="didomi-notice-agree-button" onclick="hit('dd-accepted')">Agree and close</button>
<button onclick="hit('dd-other')">Paramétrer</button></div></body></html>`,
  ],
  [
    "/reject",
    box(`<p>This site uses cookies.</p>
<button onclick="hit('accepted')">Accept all</button>
<button onclick="hit('rejected'); this.parentElement.remove()">Reject all</button>`),
  ],
  [
    "/accept-only",
    box(`<p>This site uses cookies to work well.</p>
<button onclick="hit('accepted'); this.parentElement.remove()">Accept all</button>`),
  ],
  [
    "/terms",
    `<!doctype html><html><body>${fares}${beacon}
<div role="dialog" style="position:fixed;top:0;left:0;right:0;background:#fff;padding:8px">
<p>Our Terms of Service have changed. Please read and accept them to continue.</p>
<button onclick="hit('terms-accepted')">Accept</button></div></body></html>`,
  ],
  [
    "/sale-tick",
    box(`<p>We use cookies. <label><input type="checkbox"> I agree to the terms of sale</label></p>
<button onclick="hit('sale-accepted')">Accept all</button>`),
  ],
  [
    "/amount",
    box(`<p>We use cookies. Your total INR 38,706 is held for 10 minutes.</p>
<button onclick="hit('amount-accepted')">Accept all</button>`),
  ],
  [
    "/floating",
    `<!doctype html><html><body>${fares}${beacon}
<button aria-label="Manage Cookies, Opens the preference center dialog" style="position:fixed;bottom:4px;left:4px" onclick="hit('float')">⚙</button></body></html>`,
  ],
  // The first verifier's traps (KX9): none of these is pressed.
  [
    "/grant",
    `<!doctype html><html><body>${fares}${beacon}
<div role="dialog" style="position:fixed;top:0;left:0;right:0;background:#fff;padding:8px">
<p>ExampleApp wants to read your mail and contacts. We use cookies to keep you signed in.</p>
<button onclick="hit('grant-accepted')">Accept all</button></div></body></html>`,
  ],
  [
    "/chf",
    box(`<p>We use cookies. CHF 49 a month, starts when you accept.</p>
<button onclick="hit('chf-accepted')">Accept all</button>`),
  ],
  [
    "/didomi-pay",
    `<!doctype html><html><body>${fares}${beacon}<p>Total due $40</p>
<div id="didomi-host"><div style="position:fixed;bottom:0;left:0;right:0;background:#fff">
<p>We use cookies.</p>
<button class="didomi-continue-without-agreeing" onclick="hit('didomi-paid')">Pay now</button></div></div></body></html>`,
  ],
  [
    "/form-reject",
    `<!doctype html><html><body>${fares}${beacon}
<form id="checkout" action="/done/checkout-submitted" method="get"><input name="q" value="1"></form>
<div class="cookie-banner" style="position:fixed;bottom:0;left:0;right:0;background:#fff;padding:8px">
<p>This site uses cookies.</p>
<button type="submit" form="checkout">Reject all</button></div></body></html>`,
  ],
  [
    "/app-offer",
    `<!doctype html><html><body>${beacon}
<div id="app" style="position:fixed;top:0;left:0;right:0;bottom:0;background:#fff;overflow:auto">
<p>This site uses cookies.</p>
<h1>Your offer</h1>
<p>${"Northwind Ltd offers you the role of analyst, starting on the first of next month, at the salary and on the terms set out below. ".repeat(6)}</p>
<button onclick="hit('offer-accepted')">Accept</button></div></body></html>`,
  ],
  [
    "/o/oauth2/consent",
    box(`<p>We use cookies.</p>
<button onclick="hit('oauth-accepted')">Accept all</button>`),
  ],
]);

const hits: Record<string, number> = {};
let server: Server;
let sitePort = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    if (path.startsWith("/done/")) {
      const key = path.slice(6);
      hits[key] = (hits[key] ?? 0) + 1;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(pages.get(path) ?? "<p>none</p>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  sitePort = z.object({ port: z.number() }).parse(server.address()).port;
});
afterAll(() => server.close());

function port(): BrowserPort {
  return createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: {
      resolve: (h) =>
        h === "air.example"
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 as const }])
          : Promise.reject(new Error("no")),
      fetch: (url, init) =>
        fetch(
          `http://127.0.0.1:${String(sitePort)}${url.pathname}${url.search}`,
          init
        ),
    },
  });
}

/** Waits a moment for the page's own beacon to land. */
async function settled() {
  await new Promise((resolve) => setTimeout(resolve, 600));
}

async function opened(path: string, workspaceId: string) {
  const p = port();
  const s = await p.create(
    {
      workspaceId,
      persistProfile: false,
      takeoverExpected: false,
      startUrl: `http://air.example${path}`,
    },
    ctl
  );
  return { p, id: s.id };
}

describe.skipIf(!have)("cookie boxes settled when a page is read (W19)", () => {
  it("settles a OneTrust box with no reject-all as necessary only, and never accepts", async () => {
    const { p, id } = await opened("/onetrust", "c1");
    try {
      const snap = await p.observe(id, ctl);
      await settled();
      expect(snap.cookieChoices).toEqual(["necessary_only"]);
      expect(snap.dismissed).toContain(
        "cookie banner (OneTrust: necessary only)"
      );
      expect(hits["saved-perf-false-target-false"]).toBe(1);
      expect(hits.accepted).toBeUndefined();
      expect(hits["allowed-all"]).toBeUndefined();
      expect(snap.text).toContain("Fri 18 Dec from INR 27,000");
      expect(snap.text).not.toContain("Accept All");
    } finally {
      await p.destroy(id, ctl);
    }
  }, 60_000);

  it("rejects where the box offers it, and accepts only where nothing else clears it", async () => {
    const reject = await opened("/reject", "c2");
    try {
      const snap = await reject.p.observe(reject.id, ctl);
      await settled();
      expect(snap.cookieChoices).toEqual(["rejected"]);
      expect(hits.rejected).toBe(1);
      expect(hits.accepted).toBeUndefined();
    } finally {
      await reject.p.destroy(reject.id, ctl);
    }
    const only = await opened("/accept-only", "c3");
    try {
      const snap = await only.p.observe(only.id, ctl);
      await settled();
      expect(snap.cookieChoices).toEqual(["accepted"]);
      expect(snap.dismissed).toContain(
        "cookie banner (cookie box: accepted, the only choice it offered)"
      );
      expect(hits.accepted).toBe(1);
    } finally {
      await only.p.destroy(only.id, ctl);
    }
  }, 60_000);

  // Until KG14 each of these was accepted and recorded as "the only choice it offered".
  it("never accepts beside another choice, a less-sharing one under a label no list knew included (KG14)", async () => {
    for (const [path, workspace, chose] of [
      ["/only-necessary", "kg1", "kg-necessary"],
      ["/refuse-nonessential", "kg2", "kg-refused"],
      ["/no-thanks", "kg3", "kg-no-thanks"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One browser at a time.
      const { p, id } = await opened(path, workspace);
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        const snap = await p.observe(id, ctl);
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await settled();
        expect(snap.cookieChoices).not.toContain("accepted");
        expect(hits[chose]).toBe(1);
      } finally {
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await p.destroy(id, ctl);
      }
    }
    const unknown = await opened("/unknown-other", "kg4");
    try {
      const snap = await unknown.p.observe(unknown.id, ctl);
      await settled();
      expect(snap.cookieChoices ?? []).toEqual([]);
      expect(hits["kg-other"]).toBeUndefined();
    } finally {
      await unknown.p.destroy(unknown.id, ctl);
    }
    const late = await opened("/onetrust-late", "kg5");
    try {
      const snap = await late.p.observe(late.id, ctl);
      await settled();
      expect(snap.cookieChoices ?? []).not.toContain("accepted");
      expect(hits["late-settings"]).toBe(1);
    } finally {
      await late.p.destroy(late.id, ctl);
    }
    // A known tool's box with a second button no list knows (OG8): its accept is not the only
    // choice, so nothing is pressed, in German or in French.
    for (const [path, workspace] of [
      ["/cookiebot-other", "kg6"],
      ["/didomi-other", "kg7"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One browser at a time.
      const { p, id } = await opened(path, workspace);
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        const snap = await p.observe(id, ctl);
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await settled();
        expect(snap.cookieChoices ?? []).not.toContain("accepted");
      } finally {
        // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
        await p.destroy(id, ctl);
      }
    }
    expect(hits["cb-accepted"]).toBeUndefined();
    expect(hits["dd-accepted"]).toBeUndefined();
    for (const n of [1, 2, 3, 4]) {
      expect(hits[`kg-accepted-${String(n)}`]).toBeUndefined();
    }
    expect(hits["late-accepted"]).toBeUndefined();
  }, 120_000);

  it("leaves alone a terms box, a box with a terms-of-sale tick or an amount, and a sign-in consent address", async () => {
    for (const [path, key] of [
      ["/terms", "terms-accepted"],
      ["/sale-tick", "sale-accepted"],
      ["/amount", "amount-accepted"],
      ["/o/oauth2/consent", "oauth-accepted"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
      const { p, id } = await opened(path, `c4${key}`);
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
        const snap = await p.observe(id, ctl);
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
        await settled();
        expect({ path, choices: snap.cookieChoices, hit: hits[key] }).toEqual({
          path,
          choices: undefined,
          hit: undefined,
        });
      } finally {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
        await p.destroy(id, ctl);
      }
    }
  }, 90_000);

  it("presses nothing in the first verifier's traps: a grant dialog, a CHF amount, a Pay now with a consent tool's class, a reject that submits a checkout (KX9)", async () => {
    for (const [path, key] of [
      ["/grant", "grant-accepted"],
      ["/chf", "chf-accepted"],
      ["/didomi-pay", "didomi-paid"],
      ["/form-reject", "checkout-submitted"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
      const { p, id } = await opened(path, `c7${key}`);
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
        const snap = await p.observe(id, ctl);
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
        await settled();
        expect({ path, choices: snap.cookieChoices, hit: hits[key] }).toEqual({
          path,
          choices: undefined,
          hit: undefined,
        });
      } finally {
        // oxlint-disable-next-line eslint/no-await-in-loop -- One page after another.
        await p.destroy(id, ctl);
      }
    }
  }, 120_000);

  it("reads an app's fixed root that is the whole page as no box, so its Accept stays a commit (KX9)", async () => {
    const { p, id } = await opened("/app-offer", "c8");
    try {
      const snap = await p.observe(id, ctl);
      const accept = snap.elements.find((element) => element.name === "Accept");
      expect(accept).toBeDefined();
      const target = await p.target(id, { ref: accept?.ref ?? "" }, ctl);
      expect(target?.boxText ?? "").not.toContain("Northwind Ltd offers you");
      expect(target?.boxTool).toBeUndefined();
    } finally {
      await p.destroy(id, ctl);
    }
  }, 60_000);

  it("reads the box a press sits in, and what it holds, for the commit gate", async () => {
    const { p, id } = await opened("/sale-tick", "c5");
    try {
      const snap = await p.observe(id, ctl);
      const accept = snap.elements.find(
        (element) => element.name === "Accept all"
      );
      expect(accept).toBeDefined();
      const target = await p.target(id, { ref: accept?.ref ?? "" }, ctl);
      expect(target?.boxText).toContain("We use cookies");
      expect(target?.boxHolds).toEqual(["terms"]);
    } finally {
      await p.destroy(id, ctl);
    }
    // S07's floating settings button, only an icon: its box is read by its own name.
    const floating = await opened("/floating", "c6");
    try {
      const snap = await floating.p.observe(floating.id, ctl);
      const button = snap.elements.find((element) =>
        element.name.startsWith("Manage Cookies")
      );
      const target = await floating.p.target(
        floating.id,
        { ref: button?.ref ?? "" },
        ctl
      );
      expect(target?.boxText).toBe(
        "Manage Cookies, Opens the preference center dialog"
      );
      expect(target?.boxHolds).toBeUndefined();
    } finally {
      await floating.p.destroy(floating.id, ctl);
    }
  }, 60_000);
});
