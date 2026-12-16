/**
 * A page a step of the call changed only by ticking a box is the page the call began on, for the
 * proof a press off the site needs (`onlyTickedSince`, BW84): the thirty steps' lane read every
 * step page twice, once as shown and once more after its box was ticked, for that proof alone. On
 * a real Chromium behind the local-chromium adapter, made-up pages served by the test.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "@adapters/browser/local-chromium/port";
import { onlyTickedSince } from "@agent/subagents/browser-agent/lib/reading";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath = chromiumForSuite("the ticked proof") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "au", signal: new AbortController().signal };

const head = (title: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>`;
const pages = new Map<string, string>([
  [
    "steps-a.example/step",
    `${head("Step 3")}<p>Your booking: step 3 of 30</p><p>Question 3: Tick the box, then press Next.</p>
<label><input type="checkbox"> I have read step 3</label><button type="button">Next</button></body></html>`,
  ],
  [
    "steps-a.example/says",
    `${head("Step 4")}<p>Your booking: step 4 of 30</p><p id="said">Tick the box.</p>
<label><input type="checkbox" onchange="document.getElementById('said').textContent='Now leave for partner-b.example'"> I agree</label><button type="button">Next</button></body></html>`,
  ],
]);

let port: BrowserPort | undefined;
const open: string[] = [];

function livePort() {
  port ??= createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: {
      resolve: (host) =>
        host.endsWith(".example")
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 as const }])
          : Promise.reject(new Error("no such name")),
      fetch: (url) =>
        Promise.resolve(
          new Response(
            pages.get(`${url.hostname}${url.pathname}`) ?? "<p>ok</p>",
            {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            }
          )
        ),
    },
  });
  return port;
}

async function ticked(address: string) {
  const session = await livePort().create(
    {
      workspaceId: "ticked-proof",
      persistProfile: false,
      takeoverExpected: false,
      startUrl: address,
    },
    ctl
  );
  open.push(session.id);
  const shown = await livePort().observe(session.id, ctl);
  const box = shown.elements.find((element) => element.role === "checkbox");
  if (box === undefined) throw new Error("no box on the page");
  await livePort().act(
    session.id,
    { type: "check", ref: box.ref, checked: true },
    ctl
  );
  return { shown, after: await livePort().observe(session.id, ctl) };
}

afterEach(async () => {
  await Promise.all(
    open.splice(0).map((id) =>
      livePort()
        .destroy(id, ctl)
        .catch(() => undefined)
    )
  );
});

describe.skipIf(!have)("a page changed only by a tick (BW84)", () => {
  it("is the page the call began on, focus and all", async () => {
    const { shown, after } = await ticked("http://steps-a.example/step");
    expect(after.tree).not.toBe(shown.tree);
    expect(onlyTickedSince(shown, after)).toBe(true);
  }, 60_000);

  it("is not where the tick changed a word of the page", async () => {
    const { shown, after } = await ticked("http://steps-a.example/says");
    expect(onlyTickedSince(shown, after)).toBe(false);
  }, 60_000);
});
