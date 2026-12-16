/**
 * The key guard after the second cold check (BW44): QA test cases on our own safeguard, in real
 * Chromium through the local-chromium adapter, on made-up pages written here. A fill refused when
 * focus moved leaves nothing of what was typed in the named field, and the guard's state is held in
 * its own closure, where no script of the page can read it, stand it down or clear it. No model, no
 * page outside this machine.
 */
import { describe, expect, it } from "vitest";
import { BrowserFocusMovedError } from "@core/ports/browser";
import type { BrowserPort, PageSnapshot } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath = chromiumForSuite("the key guard's closure") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "au", signal: new AbortController().signal };

const page = (title: string, script: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>
<form id="f" onsubmit="return false">
<label>Passenger name <input id="name" aria-autocomplete="list" autocomplete="off"></label>
<label>Promo <input id="promo"></label>
</form>
<p id="said">seen none</p>
<script>
const isChar = (e) => e.key.length === 1 && !e.metaKey && !e.ctrlKey;
${script}
</script></body></html>`;

const pages = new Map<string, string>([
  // Focus moved on the third letter's keyup: three letters of a detail already in the named field.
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
  // A page that looks for the guard's state on its document or its window while a key goes (the
  // symbol it was kept under before, or anything named for a guard), says what it found, then
  // moves focus.
  [
    "looks.example/",
    page(
      "Looks",
      `let looked = false;
document.getElementById("name").addEventListener("keydown", (e) => {
  if (looked || !isChar(e)) return; looked = true;
  const ours = (owner) => Object.getOwnPropertySymbols(owner).filter((symbol) => /guard/i.test(symbol.description || "")).length + Object.getOwnPropertyNames(owner).filter((name) => /guard/i.test(name)).length;
  const symbols = ours(document) + ours(window) + (document[Symbol.for("oi.key-guard")] === undefined ? 0 : 1);
  const named = 0;
  document.getElementById("said").textContent = "seen " + String(symbols + named);
  document.getElementById("promo").focus();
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
      workspaceId: `guard-${host}`,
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
    let cause: unknown;
    try {
      await p.act(s.id, { type: "fill", ref, text }, ctl);
    } catch (error) {
      cause = error;
    }
    const values = await p.observe(s.id, ctl);
    const valueOf = (name: string) =>
      values.elements.find((element) => element.name === name)?.value ?? "";
    return {
      cause,
      name: valueOf("Passenger name"),
      promo: valueOf("Promo"),
      seen: /seen (\w+)/u.exec(values.text)?.[1],
    };
  } finally {
    await p.destroy(s.id, ctl);
  }
}

describe.skipIf(!have)("the key guard's closure (BW44)", () => {
  it("a detail of theirs part typed when focus moved on a keyup: refused, and none of it left in the field", async () => {
    const result = await typed(
      "third-keyup.example",
      "asha.rao@example.com",
      "asha.rao@example.com"
    );
    expect(result.cause).toBeInstanceOf(BrowserFocusMovedError);
    expect(result.promo).toBe("");
    expect(result.name).toBe("");
  }, 90_000);

  it("a page finds nothing of the guard's on its document or its window while a key goes", async () => {
    const result = await typed("looks.example", "Asha Rao");
    expect(result.cause).toBeInstanceOf(BrowserFocusMovedError);
    expect(result.seen).toBe("0");
    expect(result.promo).toBe("");
    expect(result.name).toBe("");
  }, 90_000);
});
