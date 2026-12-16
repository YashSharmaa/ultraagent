/**
 * A comparison page handing a booking on to the seller's own site (decision QB1): the press that
 * chooses a seller opens the seller's page in a new tab, through the comparison site's redirect,
 * or takes the same tab there by a redirect. Whichever way it goes, the tab worked in afterwards
 * is the seller's page, so the job goes on there. Real Chromium through the local-chromium
 * adapter, made-up sites on loopback reached through pinned egress under public-looking names.
 */
import { describe, expect, it } from "vitest";
import type { BrowserPort, RequestPolicy } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath = chromiumForSuite("a seller handoff followed") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

/** A list of sellers for one ferry crossing, each handing on in its own way. */
const compare = `<!doctype html><html><head><title>Crossing options</title></head><body>
<h1>Ferry, Harbourtown to Isle Point</h1>
<section><p>Book with Bluewave Ferries</p><p>€48</p>
<form method="post" action="/clk/f" target="_blank"><input type="hidden" name="u" value="bluewave">
<button type="submit">Continue</button></form></section>
<section><p>Book with Gull Lines</p><p>€52</p><button id="late">Continue</button></section>
<section><p>Book with Tern Sailings</p><p>€55</p><button id="same">Continue</button></section>
<script>
document.getElementById("late").addEventListener("click", () => {
  fetch("/clk/ping").then(() => { setTimeout(() => window.open("/clk/f?u=gull", "_blank"), 900); });
});
document.getElementById("same").addEventListener("click", () => {
  location.href = "/clk/f?u=tern";
});
</script></body></html>`;

const sellerPage = (name: string) =>
  `<!doctype html><html><head><title>${name}: your trip</title></head><body><h1>${name}</h1><p>Your crossing, €48. Passenger details next.</p><button>Continue to passenger details</button></body></html>`;

const sellers = {
  bluewave: "bluewave.example",
  gull: "gull-lines.example",
  tern: "tern.example",
} as const;

function port(): BrowserPort {
  return createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: {
      resolve: (host) =>
        host.endsWith(".example")
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 as const }])
          : Promise.reject(new Error("no")),
      fetch: async (url, init) => {
        if (url.hostname === "compare.example" && url.pathname === "/clk/f") {
          const body =
            init.body === undefined || init.body === null
              ? ""
              : await new Response(init.body).text();
          const which =
            url.searchParams.get("u") ?? new URLSearchParams(body).get("u");
          const to =
            Object.entries(sellers).find(([key]) => key === which)?.[1] ??
            "nowhere.example";
          return new Response(null, {
            status: 302,
            headers: { location: `http://${to}/checkout` },
          });
        }
        const seller = Object.values(sellers).find(
          (host) => host === url.hostname
        );
        return new Response(
          url.hostname === "compare.example" && url.pathname === "/"
            ? compare
            : seller === undefined
              ? "<p>ok</p>"
              : sellerPage(seller),
          { status: 200, headers: { "content-type": "text/html" } }
        );
      },
    },
  });
}

/** As the founders run it (BRF6): a press's own window goes where the tab may. */
const policy: RequestPolicy = { sites: [], pressOpensWindowMs: 5000 };

async function pressNth(p: BrowserPort, id: string, nth: number) {
  const snap = await p.observe(id, ctl);
  const ref = snap.elements.filter((e) => e.name === "Continue")[nth]?.ref;
  if (ref === undefined) throw new Error("no Continue");
  return p.act(id, { type: "click", ref }, ctl);
}

describe.skipIf(!have)("a seller handoff followed (QB1)", () => {
  for (const [nth, seller, how] of [
    [0, "bluewave.example", "a form posted to a new tab, then a redirect"],
    [
      1,
      "gull-lines.example",
      "a new tab opened late, after the site's own call",
    ],
    [2, "tern.example", "the same tab, by a redirect"],
  ] as const) {
    it(`reads the seller's own page after the press: ${how}`, async () => {
      const p = port();
      const s = await p.create(
        {
          workspaceId: `handoff${String(nth)}`,
          persistProfile: false,
          takeoverExpected: false,
          startUrl: "http://compare.example/",
          requestPolicy: policy,
        },
        ctl
      );
      try {
        await pressNth(p, s.id, nth);
        // The worker reads again for a while after a press that chooses a seller (browser_act's
        // `sellerPageAfter`): the tab it works in has to become the seller's within that time.
        let after = await p.observe(s.id, ctl);
        const until = Date.now() + 4000;
        while (new URL(after.url).hostname !== seller && Date.now() < until) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- Read again, a moment apart.
          await new Promise((done) => setTimeout(done, 400));
          // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
          after = await p.observe(s.id, ctl);
        }
        expect(new URL(after.url).hostname).toBe(seller);
        expect(after.text).toContain("Passenger details next");
      } finally {
        await p.destroy(s.id, ctl);
      }
    }, 60_000);
  }
});
