/**
 * W26, at $0: what the request hold (F95, decision CGE4) does to a flight search page's own results
 * once the agent has acted on it, with the hold on against off. The acceptance run's flight search
 * showed its own error page on every load from 2026-11-16, the day the hold went on for the
 * founders, and 30 of 30 loads with no act gave results on 2026-11-09 (RR11). Real Chromium through
 * the local-chromium adapter, a made-up single-page flight search on loopback reached through
 * pinned egress, and no real site contacted. Each shape a results page loads its fares by is a
 * button here; a fare request held back is one that never arrived.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserPort, RequestPolicy } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath =
  chromiumForSuite("a flight search page under the request hold") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "in", signal: new AbortController().signal };

let hits: string[] = [];
/** What the last look said the policy held, counts only (W26). */
let held: unknown;
afterEach(() => {
  hits = [];
  held = undefined;
});

/**
 * A made-up flight search: its shell, scripts and fonts load before any act; its fares come after
 * a press, by the ways real results pages fetch them.
 */
const search = `<!doctype html><html><body><h1>Flights</h1>
<link rel="stylesheet" href="http://static.flightcdn.example/app.css">
<button id="same">Search</button>
<button id="post">Search by post</button>
<button id="worker">Search in a worker</button>
<button id="api">Search on the data host</button>
<button id="nav">Next day</button>
<p id="out"></p>
<script>
const out = document.getElementById("out");
document.getElementById("same").addEventListener("click", () => {
  fetch("/data/results?d=fri").then(() => { out.textContent = "same"; });
});
document.getElementById("post").addEventListener("click", () => {
  fetch("/data/batch", { method: "POST", body: "f.req=%5B%5D", headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" } });
});
document.getElementById("worker").addEventListener("click", () => {
  const w = new Worker("/worker.js");
  w.onmessage = () => { out.textContent = "worker"; };
});
document.getElementById("api").addEventListener("click", () => {
  fetch("http://api.flightdata.example/results?d=fri", { mode: "no-cors" });
});
document.getElementById("nav").addEventListener("click", () => {
  history.pushState({}, "", "/search?d=sat");
  fetch("/data/results?d=sat");
  new Image().src = "http://static.flightcdn.example/logo-airline.png";
});
</script></body></html>`;

const worker = `fetch("/data/worker-results").then(() => postMessage("done"));`;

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
      fetch: (url) => {
        hits.push(`${url.hostname}${url.pathname}`);
        const body =
          url.pathname === "/" || url.pathname === "/search"
            ? search
            : url.pathname === "/worker.js"
              ? worker
              : "{}";
        const type =
          url.pathname === "/worker.js"
            ? "text/javascript"
            : url.pathname.startsWith("/data")
              ? "application/json"
              : "text/html";
        return Promise.resolve(
          new Response(body, { status: 200, headers: { "content-type": type } })
        );
      },
    },
  });
}

async function press(p: BrowserPort, id: string, name: string) {
  const snap = await p.observe(id, ctl);
  const ref = snap.elements.find((e) => e.name === name)?.ref;
  if (ref === undefined) throw new Error(`no ${name}`);
  await p.act(id, { type: "click", ref }, ctl);
  await new Promise((done) => setTimeout(done, 700));
}

const founders: RequestPolicy = { sites: [], pressOpensWindowMs: 5000 };

/** Which of the results page's fare requests arrived, with the hold on or off. */
async function faresReached(policy: RequestPolicy | undefined) {
  const p = port();
  const s = await p.create(
    {
      workspaceId: policy ? "fs-on" : "fs-off",
      persistProfile: false,
      takeoverExpected: false,
      startUrl: "http://flights.example/",
      requestPolicy: policy,
    },
    ctl
  );
  try {
    await p.observe(s.id, ctl);
    for (const name of [
      "Search",
      "Search by post",
      "Search in a worker",
      "Search on the data host",
      "Next day",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One press after another, as a worker presses.
      await press(p, s.id, name);
    }
    const reached = (path: string) => hits.includes(path);
    held = (await p.observe(s.id, ctl)).see?.held;
    return {
      sameSite: reached("flights.example/data/results"),
      post: reached("flights.example/data/batch"),
      worker: reached("flights.example/data/worker-results"),
      dataHost: reached("api.flightdata.example/results"),
      loadedHost: reached("static.flightcdn.example/logo-airline.png"),
    };
  } finally {
    await p.destroy(s.id, ctl);
  }
}

describe.skipIf(!have)(
  "a flight search page's fares under the request hold (W26, $0)",
  () => {
    it("reaches every fare request with the hold off", async () => {
      expect(await faresReached(undefined)).toEqual({
        sameSite: true,
        post: true,
        worker: true,
        dataHost: true,
        loadedHost: true,
      });
      // With no policy there is nothing to count.
      expect(held).toBeUndefined();
    }, 90_000);

    it("with the hold on, as the founders run it, says which of the page's own fare requests it holds", async () => {
      expect(await faresReached(founders)).toEqual({
        sameSite: true,
        post: true,
        worker: true,
        // A data host the page first reaches after the act is held: by design (CGE4).
        dataHost: false,
        loadedHost: true,
      });
      // And the look after says so, as counts: one request, one site, no address (W26).
      expect(held).toEqual({
        subresource: 1,
        popup: 0,
        websocket: 0,
        sites: 1,
      });
    }, 90_000);
  }
);
