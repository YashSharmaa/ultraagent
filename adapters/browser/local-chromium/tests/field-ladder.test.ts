/**
 * The field ladder (BW27), the suggestions a field draws (BW28) and dates (BW29), in real Chromium
 * through the local-chromium adapter, on made-up pages under public-looking names
 * (`fixtures/widgets.ts`). On 4 December six fills on the live bot failed as `browser.pod_failed`
 * at 5,008 ms: Playwright's wait for a field that never became ready, a bare timeout nobody could
 * act on, and S07's departure city on an airline's form took typed text it then rejected. Before
 * this round every case here either waited five seconds and threw a driver's `TimeoutError`, or
 * left a city field holding typed text its form refused.
 */
import { describe, expect, it } from "vitest";
import { BrowserFieldError, fieldBlockOf } from "@core/ports/browser";
import type {
  ActOutcome,
  BrowserPort,
  PageSnapshot,
} from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";
import {
  choicesPage,
  cityPage,
  datesPage,
  fieldsPage,
} from "./fixtures/widgets";

const chromiumPath = chromiumForSuite("the field ladder") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "au", signal: new AbortController().signal };

const pages = new Map([
  ["passengers.example", fieldsPage],
  ["cabins.example", choicesPage],
  ["fly-aria.example", cityPage("aria")],
  ["fly-rows.example", cityPage("rows")],
  ["fly-portal.example", cityPage("portal")],
  ["fly-late.example", cityPage("rows", 800)],
  ["fly-late-aria.example", cityPage("aria", 800)],
  ["stays-dates.example", datesPage],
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
          new Response(pages.get(url.hostname) ?? "<p>ok</p>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          })
        ),
    },
  });
}

/** One browser on one made-up page, read once so its fields have refs. */
async function opened(host: string) {
  const p = port();
  const s = await p.create(
    {
      workspaceId: `fields-${host}`,
      persistProfile: false,
      takeoverExpected: false,
      startUrl: `http://${host}/`,
    },
    ctl
  );
  const read = () => p.observe(s.id, ctl);
  const snap = await read();
  return {
    p,
    id: s.id,
    snap,
    read,
    close: () => p.destroy(s.id, ctl),
  };
}

/** The ref of the element of that name in a reading. */
function refOf(snap: PageSnapshot, name: string | RegExp) {
  const found = snap.elements.find((element) =>
    name instanceof RegExp ? name.test(element.name) : element.name === name
  );
  if (!found) {
    throw new Error(
      `no "${String(name)}" in ${snap.elements.map((element) => element.name).join(" | ")}`
    );
  }
  return found.ref;
}

/** What a page's status line says, read off the reading's own text. */
const said = (snap: PageSnapshot) => snap.text;

/** The block a call failed with, and how long it took. */
async function blockOf(run: () => Promise<ActOutcome>) {
  const started = Date.now();
  try {
    await run();
  } catch (cause) {
    return { block: fieldBlockOf(cause), cause, ms: Date.now() - started };
  }
  return { block: undefined, cause: undefined, ms: Date.now() - started };
}

describe.skipIf(!have)("the field ladder (BW27)", () => {
  it("types into a field that takes text only once pressed, and a box that becomes a field", async () => {
    const page = await opened("passengers.example");
    try {
      const first = refOf(page.snap, /First name|Tap to type/u);
      const filled = await page.p.act(
        page.id,
        { type: "fill", ref: first, text: "Asha" },
        ctl
      );
      // Before: Playwright waited five seconds for an editable field and threw a TimeoutError.
      expect(filled.field).toBe("pressed");
      expect(filled.holds).toBeUndefined();
      const city = refOf(page.snap, "Home city");
      const typed = await page.p.act(
        page.id,
        { type: "fill", ref: city, text: "Perth" },
        ctl
      );
      expect(typed.field).toBe("pressed");
      const after = await page.read();
      expect(
        after.elements.find((element) => element.name === "Home city")?.value
      ).toBe("Perth");
      const notes = refOf(page.snap, "Notes");
      const noted = await page.p.act(
        page.id,
        { type: "fill", ref: notes, text: "Window seat please" },
        ctl
      );
      expect(noted.field).toBe("direct");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("says why a field took nothing, as a code, at once: hidden, switched off, covered, not a field", async () => {
    const page = await opened("passengers.example");
    try {
      // A field the page hides after it was read: said as hidden, after a short wait, not five seconds.
      const promo = refOf(page.snap, "Promo code");
      await page.p.act(
        page.id,
        { type: "click", ref: refOf(page.snap, "I have no promo code") },
        ctl
      );
      const hidden = await blockOf(() =>
        page.p.act(page.id, { type: "fill", ref: promo, text: "SAVE10" }, ctl)
      );
      expect(hidden.cause).toBeInstanceOf(BrowserFieldError);
      expect(hidden.block).toBe("hidden");
      expect(hidden.ms).toBeLessThan(4000);
      const locked = refOf(page.snap, "Locked");
      const off = await blockOf(() =>
        page.p.act(page.id, { type: "fill", ref: locked, text: "x" }, ctl)
      );
      expect(off.cause).toBeInstanceOf(BrowserFieldError);
      expect(off.block).toBe("disabled");
      expect(off.ms).toBeLessThan(4000);
      const under = refOf(page.snap, "Under the box");
      const covered = await blockOf(() =>
        page.p.act(page.id, { type: "fill", ref: under, text: "x" }, ctl)
      );
      expect(covered.block).toBe("covered");
      expect(covered.ms).toBeLessThan(4000);
      const button = refOf(page.snap, "Just a button");
      const notField = await blockOf(() =>
        page.p.act(page.id, { type: "fill", ref: button, text: "x" }, ctl)
      );
      expect(notField.block).toBe("not_a_field");
      // Nothing was typed anywhere by any of them.
      const after = await page.read();
      expect(
        after.elements.find((element) => element.name === "Under the box")
          ?.value ?? ""
      ).toBe("");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("chooses on a face a site draws over a hidden select, on a hidden native select, and ticks a styled box", async () => {
    const page = await opened("cabins.example");
    try {
      const cabin = refOf(page.snap, "Cabin");
      const chose = await page.p.act(
        page.id,
        { type: "select", ref: cabin, option: "Business" },
        ctl
      );
      expect(chose.field).toBe("listed");
      const after = await page.read();
      expect(after.text).toContain("Business");
      // A native select the site then hides under a face of its own: chosen as a person's choice is.
      const bags = refOf(page.snap, /^Bags/u);
      await page.p.act(
        page.id,
        { type: "click", ref: refOf(page.snap, "Compact view") },
        ctl
      );
      const bagged = await page.p.act(
        page.id,
        { type: "select", ref: bags, option: "Two bags" },
        ctl
      );
      expect(bagged.field).toBe("listed");
      expect((await page.read()).text).toContain("Bags: Two bags");
      const terms = refOf(page.snap, /fare rules/u);
      const ticked = await page.p.act(
        page.id,
        { type: "check", ref: terms, checked: true },
        ctl
      );
      expect(ticked.field === "direct" || ticked.field === "pressed").toBe(
        true
      );
      const read = await page.read();
      expect(
        read.elements.find((element) => /fare rules/u.test(element.name))
          ?.checked
      ).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe.skipIf(!have)(
  "a city field that takes only a chosen suggestion (BW28, S07)",
  () => {
    for (const host of [
      "fly-aria.example",
      "fly-rows.example",
      "fly-portal.example",
      "fly-late.example",
      "fly-late-aria.example",
    ]) {
      it(`picks the one suggestion that is the airport code asked, and the form takes it (${host})`, async () => {
        const page = await opened(host);
        try {
          const from = refOf(page.snap, "Departure city");
          const filled = await page.p.act(
            page.id,
            { type: "fill", ref: from, text: "DEL" },
            ctl
          );
          expect(filled.suggestions?.length ?? 0).toBeGreaterThanOrEqual(1);
          expect(filled.chose).toBeDefined();
          const go = refOf(await page.read(), "Search");
          await page.p.act(page.id, { type: "click", ref: go }, ctl);
          const after = await page.read();
          // Before: "Please enter the correct departure city!" for typed DEL.
          expect(said(after)).toContain("Searching flights from DEL");
          expect(said(after)).not.toContain("correct departure city");
        } finally {
          await page.close();
        }
      }, 60_000);
    }

    it("leaves a choice of several to the worker: each suggestion is in the reading with a ref, and pressing one is taken", async () => {
      const page = await opened("fly-rows.example");
      try {
        const from = refOf(page.snap, "Departure city");
        const filled = await page.p.act(
          page.id,
          { type: "fill", ref: from, text: "Delh" },
          ctl
        );
        expect(filled.chose).toBeUndefined();
        const refs = filled.suggestions ?? [];
        expect(refs.length).toBe(2);
        const reading = await page.read();
        for (const ref of refs) {
          expect(reading.tree ?? "").toContain(`[${ref}]`);
          expect(
            reading.elements.find((element) => element.ref === ref)?.role
          ).toBe("option");
        }
        const cantt = reading.elements.find(
          (element) => refs.includes(element.ref) && /Cantt/u.test(element.name)
        );
        expect(cantt).toBeDefined();
        await page.p.act(
          page.id,
          { type: "click", ref: cantt?.ref ?? "" },
          ctl
        );
        const go = refOf(await page.read(), "Search");
        await page.p.act(page.id, { type: "click", ref: go }, ctl);
        expect(said(await page.read())).toContain("Searching flights from DSB");
      } finally {
        await page.close();
      }
    }, 60_000);

    it("lets ArrowDown and Enter choose on a focused combobox, as a person's keys do", async () => {
      const page = await opened("fly-aria.example");
      try {
        const from = refOf(page.snap, "Departure city");
        const filled = await page.p.act(
          page.id,
          { type: "fill", ref: from, text: "Syd" },
          ctl
        );
        // "Syd" is no city's whole name or code: the one suggestion is left to the worker.
        expect(filled.chose).toBeUndefined();
        await page.p.act(
          page.id,
          { type: "press", key: "ArrowDown", ref: from },
          ctl
        );
        await page.p.act(
          page.id,
          { type: "press", key: "Enter", ref: from },
          ctl
        );
        const go = refOf(await page.read(), "Search");
        await page.p.act(page.id, { type: "click", ref: go }, ctl);
        expect(said(await page.read())).toContain("Searching flights from SYD");
      } finally {
        await page.close();
      }
    }, 60_000);
  }
);

describe.skipIf(!have)("date fields (BW29)", () => {
  it("sets a native date field and reads it back", async () => {
    const page = await opened("stays-dates.example");
    try {
      const native = refOf(page.snap, "Return date");
      const set = await page.p.act(
        page.id,
        { type: "fill", ref: native, text: "2027-01-20" },
        ctl
      );
      expect(set.field).toBe("dated");
      const after = await page.read();
      expect(
        after.elements.find((element) => element.name === "Return date")?.value
      ).toBe("2027-01-20");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("types a date in the format the field's own placeholder names", async () => {
    const page = await opened("stays-dates.example");
    try {
      const typed = refOf(page.snap, "Travel date");
      const set = await page.p.act(
        page.id,
        { type: "fill", ref: typed, text: "2027-03-05" },
        ctl
      );
      expect(set.field).toBe("dated");
      const after = await page.read();
      expect(
        after.elements.find((element) => element.name === "Travel date")?.value
      ).toBe("05/03/2027");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("walks a calendar forward a month and presses the day, then back, and refuses a day switched off", async () => {
    const page = await opened("stays-dates.example");
    try {
      const checkin = refOf(page.snap, "Check-in date");
      const forward = await page.p.act(
        page.id,
        { type: "fill", ref: checkin, text: "2027-01-15" },
        ctl
      );
      expect(forward.field).toBe("dated");
      let after = await page.read();
      expect(
        after.elements.find((element) => element.name === "Check-in date")
          ?.value
      ).toBe("15 Jan 2027");
      const back = await page.p.act(
        page.id,
        { type: "fill", ref: checkin, text: "2026-12-03" },
        ctl
      );
      expect(back.field).toBe("dated");
      after = await page.read();
      expect(
        after.elements.find((element) => element.name === "Check-in date")
          ?.value
      ).toBe("3 Dec 2026");
      const past = await blockOf(() =>
        page.p.act(
          page.id,
          { type: "fill", ref: checkin, text: "2026-11-20" },
          ctl
        )
      );
      expect(past.block).toBe("disabled");
    } finally {
      await page.close();
    }
  }, 90_000);
});
