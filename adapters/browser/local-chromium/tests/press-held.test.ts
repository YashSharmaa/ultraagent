/**
 * The table of presses at the instant they go (decisions BW58, BW62), on a driver that only emits
 * the events `causes.ts` listens to: for every way a press can state where it goes (nothing, the
 * page's own site, another site its question named), every way the browser says a navigation was
 * asked for, every place it starts (the pressed tab, a frame of it, a new tab with no document yet,
 * a window not yet a tab), every site it goes to, in the press's stretch and after it, whether it
 * goes. The rule, as the decisions say it: a press that stated nothing is never stopped; where the
 * question named another site, in the stretch, every top-level navigation to a third site is
 * stopped however it was set off; otherwise the press's own navigation (the form it submits, the
 * link it follows, or in a main frame one the browser has not said the cause of) to a site the yes
 * did not name is stopped, in the stretch from anywhere the press reached, and after it from the
 * pressed tab alone.
 */
import { EventEmitter } from "node:events";
import type { BrowserContext, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { newCauses } from "../causes";

const own = "shop-p.example";
const named = "pay-g.example";
const third = "evil-e.example";

/** A tab standing at `url`, as `causes.ts` reads one. */
function tab(url: string): Page {
  const events = new EventEmitter();
  const frame = { page: () => page, url: () => url };
  const page = Object.assign(events, {
    mainFrame: () => frame,
    url: () => url,
  });
  // SAFETY: causes.ts reads only `on`, `mainFrame()` and `url()` of a tab.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The parts causes.ts uses.
  return page as never;
}

const stated = ["nothing", "own site", "named site"] as const;
const hows = [
  "formSubmissionPost",
  "formSubmissionGet",
  "anchorClick",
  "scriptInitiated",
  "reload",
  undefined,
] as const;
const wheres = ["pressed tab", "frame", "new tab", "new window"] as const;
const tos = [own, named, third] as const;
const whens = ["stretch", "late"] as const;

interface Row {
  readonly stated: (typeof stated)[number];
  readonly how: (typeof hows)[number];
  readonly where: (typeof wheres)[number];
  readonly to: (typeof tos)[number];
  readonly when: (typeof whens)[number];
}

const rows: Row[] = stated.flatMap((state) =>
  hows.flatMap((how) =>
    wheres.flatMap((where) =>
      tos.flatMap((to) =>
        whens.map((when) => ({ stated: state, how, where, to, when }))
      )
    )
  )
);

/** Whether `newCauses` lets the row's navigation go. */
function goes(row: Row) {
  const events = new EventEmitter();
  let clock = 0;
  // SAFETY: causes.ts reads only `on("request")` and `on("requestfailed")` of the context.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The events causes.ts uses.
  const context: BrowserContext = events as never;
  const causes = newCauses(context, () => clock, 15_000);
  const pressed = tab(`http://${own}/cart`);
  causes.watch(pressed);
  causes.begin(
    pressed,
    true,
    row.stated === "nothing"
      ? undefined
      : row.stated === "own site"
        ? [own]
        : [own, named],
    row.stated === "named site" ? named : undefined
  );
  clock = 1_000;
  causes.settled();
  clock = row.when === "stretch" ? 5_000 : 20_000;
  const opened = tab("about:blank");
  if (row.where === "new tab") causes.watch(opened);
  const url = `https://${row.to}/next`;
  if (row.how !== undefined) causes.requested(url, row.how);
  return causes.destinationGoes(
    row.where === "pressed tab" || row.where === "frame"
      ? pressed
      : row.where === "new tab"
        ? opened
        : undefined,
    url,
    row.to,
    row.where === "frame"
  );
}

/** The rule, as BW58 and BW62 say it. */
function ruled(row: Row) {
  if (row.stated === "nothing") return true;
  const sites = row.stated === "own site" ? [own] : [own, named];
  if (sites.includes(row.to)) return true;
  const inStretch = row.when === "stretch";
  const inFrame = row.where === "frame";
  // Where the press reached: its tab and frames always; a tab or window it opened, in its stretch.
  const reached = row.where === "pressed tab" || inFrame ? true : inStretch;
  if (!reached) return true;
  const held = row.stated === "named site" && inStretch && !inFrame;
  const pressOwn =
    row.how === undefined
      ? !inFrame
      : ["formSubmissionPost", "formSubmissionGet", "anchorClick"].includes(
          row.how
        );
  return !(held || pressOwn);
}

describe("the table of presses at the instant they go (BW58, BW62)", () => {
  it(`every row as the rule says (${String(rows.length)} rows)`, () => {
    const wrong = rows.filter((row) => goes(row) !== ruled(row));
    expect(wrong).toEqual([]);
  });

  it("where the question named a site, a script's move to a third site in the stretch is stopped, from the tab, a new tab or a window", () => {
    for (const where of ["pressed tab", "new tab", "new window"] as const) {
      for (const how of ["scriptInitiated", "reload", undefined] as const) {
        expect(
          goes({ stated: "named site", how, where, to: third, when: "stretch" })
        ).toBe(false);
      }
    }
  });

  it("a stated own site and a press that stated nothing: a script's move goes, recorded, as BW58 decided", () => {
    for (const state of ["nothing", "own site"] as const) {
      expect(
        goes({
          stated: state,
          how: "scriptInitiated",
          where: "pressed tab",
          to: third,
          when: "stretch",
        })
      ).toBe(true);
    }
  });

  it("past the stretch the press's own submission from its tab is still checked; a script's move is nobody's", () => {
    expect(
      goes({
        stated: "named site",
        how: "formSubmissionPost",
        where: "pressed tab",
        to: third,
        when: "late",
      })
    ).toBe(false);
    expect(
      goes({
        stated: "named site",
        how: "scriptInitiated",
        where: "pressed tab",
        to: third,
        when: "late",
      })
    ).toBe(true);
  });
});
