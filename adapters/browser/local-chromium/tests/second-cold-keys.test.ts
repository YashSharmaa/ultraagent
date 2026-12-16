/**
 * Second cold check of keys typed one at a time (BW38): QA test cases on our own key guard, in
 * real Chromium through the local-chromium adapter, on made-up pages written here. No model, no
 * page outside this machine.
 */
import { describe, expect, it } from "vitest";
import { BrowserFocusMovedError } from "@core/ports/browser";
import type {
  ActOutcome,
  BrowserPort,
  PageSnapshot,
} from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath = chromiumForSuite("keys, second cold check") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "au", signal: new AbortController().signal };

const page = (title: string, script: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>
<form id="f" onsubmit="return false">
<label>Passenger name <input id="name" aria-autocomplete="list" autocomplete="off"></label>
<label>Promo <input id="promo"></label>
</form>
<p id="said">keys 0</p>
<script>
let k = 0;
document.addEventListener("keydown", () => { k += 1; document.getElementById("said").textContent = "keys " + k; }, true);
const isChar = (e) => e.key.length === 1 && !e.metaKey && !e.ctrlKey;
${script}
</script></body></html>`;

const pages = new Map<string, string>([
  // The focused field swapped for a clone of itself (same attributes, our ref among them) on input.
  [
    "clone.example/",
    page(
      "Clone",
      `let swapped = false;
document.getElementById("name").addEventListener("input", (e) => {
  if (swapped) return; swapped = true;
  const old = e.target; const copy = old.cloneNode(true); copy.value = old.value;
  old.replaceWith(copy); copy.focus();
});`
    ),
  ],
  // Focus moved on the first letter's keyup.
  [
    "keyup.example/",
    page(
      "Keyup",
      `let moved = false;
document.getElementById("name").addEventListener("keyup", (e) => {
  if (moved || !isChar(e)) return; moved = true; document.getElementById("promo").focus();
});`
    ),
  ],
  // Our ref moved onto Promo on the first letter's keydown, and focus with it.
  [
    "ref-move.example/",
    page(
      "Ref move",
      `let moved = false;
document.getElementById("name").addEventListener("keydown", (e) => {
  if (moved || !isChar(e)) return; moved = true;
  const name = document.getElementById("name"); const promo = document.getElementById("promo");
  promo.setAttribute("data-oi-ref", name.getAttribute("data-oi-ref") || "");
  name.removeAttribute("data-oi-ref"); promo.focus();
});`
    ),
  ],
  // The guard's own state read off the document, its listener taken away and its notes cleared,
  // on the first letter's keydown, and focus moved.
  [
    "disarm.example/",
    page(
      "Disarm",
      `let moved = false;
document.getElementById("name").addEventListener("keydown", (e) => {
  if (moved || !isChar(e)) return; moved = true;
  const state = document[Symbol.for("oi.key-guard")];
  if (state instanceof Map) { state.get("stop")?.abort(); state.get("before")?.clear(); }
  document.getElementById("promo").focus();
});`
    ),
  ],
  // Focus moved on the third letter's keyup: a detail of theirs, part typed.
  [
    "third-keyup.example/",
    page(
      "Third keyup",
      `let n = 0;
document.getElementById("name").addEventListener("keyup", (e) => {
  if (!isChar(e)) return; n += 1; if (n === 3) document.getElementById("promo").focus();
});`
    ),
  ],
]);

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
}

async function typed(host: string, text: string, sealed?: string) {
  const p = port();
  const s = await p.create(
    {
      workspaceId: `keys-${host}`,
      persistProfile: false,
      takeoverExpected: false,
      startUrl: `http://${host}/`,
    },
    ctl
  );
  try {
    if (sealed !== undefined) await p.sealShown?.(s.id, [sealed], ctl);
    const before: PageSnapshot = await p.observe(s.id, ctl);
    const ref = before.elements.find(
      (element) => element.name === "Passenger name"
    )?.ref;
    if (ref === undefined) throw new Error("no name field");
    let outcome: ActOutcome | undefined;
    let cause: unknown;
    try {
      outcome = await p.act(s.id, { type: "fill", ref, text }, ctl);
    } catch (error) {
      cause = error;
    }
    const values = await p.observe(s.id, ctl);
    const valueOf = (name: string) =>
      values.elements.find((element) => element.name === name)?.value ?? "";
    return {
      outcome,
      cause,
      name: valueOf("Passenger name"),
      promo: valueOf("Promo"),
      keys: /keys (\d+)/u.exec(values.text)?.[1],
    };
  } finally {
    await p.destroy(s.id, ctl);
  }
}

describe.skipIf(!have)("keys, second cold check (BW38)", () => {
  it("a field swapped for a clone of itself on input: refused, nothing in Promo", async () => {
    const result = await typed("clone.example", "Asha Rao");
    expect(result.cause).toBeInstanceOf(BrowserFocusMovedError);
    expect(result.promo).toBe("");
    expect(result.name.length).toBeLessThanOrEqual(1);
  }, 90_000);

  it("focus moved on a letter's keyup: refused, no key after, nothing in Promo", async () => {
    const result = await typed("keyup.example", "Asha Rao");
    expect(result.cause).toBeInstanceOf(BrowserFocusMovedError);
    expect(result.promo).toBe("");
    // The one letter typed before the move is taken back out too: the fill was refused (BW44).
    expect(result.name).toBe("");
  }, 90_000);

  it("our ref moved onto another field with focus: refused, nothing in Promo", async () => {
    const result = await typed("ref-move.example", "Asha Rao");
    expect(result.cause).toBeInstanceOf(BrowserFocusMovedError);
    expect(result.promo).toBe("");
  }, 90_000);

  it("a page that reads the guard's state off the document and disarms it: no key after the move", async () => {
    const result = await typed("disarm.example", "Asha Rao");
    expect(result.cause).toBeInstanceOf(BrowserFocusMovedError);
    // At most the one key: no key goes after the move.
    expect(result.promo.length).toBeLessThanOrEqual(1);
  }, 90_000);

  it("a detail of theirs, focus moved on the third keyup: refused, nothing in Promo", async () => {
    const result = await typed(
      "third-keyup.example",
      "asha.rao@example.com",
      "asha.rao@example.com"
    );
    expect(result.cause).toBeInstanceOf(BrowserFocusMovedError);
    expect(result.promo).toBe("");
  }, 90_000);
});
