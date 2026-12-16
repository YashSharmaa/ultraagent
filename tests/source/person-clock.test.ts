/**
 * Every formatter that writes a day or a time in UTC, in production code, listed by file with why
 * it may (OS-5). The replay's page cards read "Checked Nov 20" on the 21st in India because two of
 * them formatted an instant in UTC for a person to read. What may stay in UTC:
 * - `date-only`: a calendar date such as "2026-11-21", read at noon or midnight UTC on purpose, so
 *   the day it names never moves;
 * - `zone-unknown`: said for someone whose zone nobody knows, and saying so;
 * - `fallback`: the person's own zone first, UTC only when no clock knows that zone;
 * - `wire`: a vendor's parameter, not words anyone reads;
 * - `operator`: our own status board, which says it is UTC;
 * - `known-issue`: an instant a person reads in UTC, found here and owned elsewhere (named in the
 *   round's known issues), which this list holds until it is fixed.
 * A new one fails until it is added here with its reason, and the pages' own files may hold none.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { treeFiles } from "./tree-files";

const production = [
  "agent",
  "app",
  "web",
  "core",
  "adapters",
  "compose",
  "db",
  "shared",
  "config",
];

type Why =
  | "date-only"
  | "zone-unknown"
  | "fallback"
  | "wire"
  | "operator"
  | "known-issue";

const listed = new Map<string, readonly [number, Why]>(
  Object.entries({
    "agent/lib/circles/time.ts": [2, "wire"],
    "agent/lib/work/schedule.ts": [1, "wire"],
    "core/travel-partners/bridge.ts": [1, "wire"],
    "adapters/calendar/outlook-calendar/port.ts": [1, "wire"],
    "core/calls/report.ts": [1, "date-only"],
    "core/commerce/after-sale/follow-ups.ts": [1, "date-only"],
    "core/monitors/words.ts": [1, "date-only"],
    "core/memory/moments.ts": [1, "date-only"],
    // The day a reminder is offered for (SXS2-5): a calendar day already on their clock
    // (`remindBefore`), read at midnight UTC so the day it names never moves (SXS3-1).
    "agent/lib/profile-memory.ts": [1, "date-only"],
    // The names of the weekdays and months a frame may not say (OH9): fixed dates, no one's clock.
    "core/turn/line-in-their-language.ts": [1, "date-only"],
    // The same names, so the reply's names check never reads a month or a day as a name (QW5).
    "core/judge/chat.ts": [1, "date-only"],
    "core/bookings/reading.ts": [1, "date-only"],
    "core/cards/options.ts": [1, "date-only"],
    "core/errands/note.ts": [1, "date-only"],
    "core/money/model.ts": [2, "date-only"],
    "core/money/invoice-sheet.ts": [1, "date-only"],
    "core/actions/card.ts": [1, "date-only"],
    "core/groceries/slots.ts": [1, "date-only"],
    "core/proactive/brief.ts": [1, "date-only"],
    "core/automations/words.ts": [1, "date-only"],
    "core/trips/expenses.ts": [1, "date-only"],
    "app/trust/_components/policy.tsx": [1, "date-only"],
    "core/turn/timezone/clock.ts": [1, "zone-unknown"],
    "core/living/board.ts": [1, "fallback"],
    "core/compute/workspace.ts": [1, "fallback"],
    "core/pages/render.ts": [1, "fallback"],
    "app/status/_board/page.ts": [2, "operator"],
  } satisfies Record<string, readonly [number, Why]>)
);

const utc = /timeZone:\s*(?:"UTC"|'UTC')/gu;

function found() {
  const counts = new Map<string, number>();
  for (const file of treeFiles(...production)) {
    if (
      !/\.(?:ts|tsx)$/u.test(file) ||
      /(?:^|\/)tests?\/|\.test\.tsx?$/u.test(file)
    )
      continue;
    const count = readFileSync(file, "utf8").match(utc)?.length ?? 0;
    if (count > 0) counts.set(file, count);
  }
  return counts;
}

describe("a day or a time a person reads, on their clock (OS-5)", () => {
  const counts = found();

  it("writes nothing in UTC that is not listed with its reason", () => {
    const unlisted = [...counts.entries()].filter(
      ([file, count]) => listed.get(file)?.[0] !== count
    );
    expect(unlisted).toEqual([]);
  });

  it("lists nothing that no longer writes in UTC, so the list only shrinks", () => {
    const gone = [...listed.keys()].filter((file) => !counts.has(file));
    expect(gone).toEqual([]);
  });

  it("keeps a page's card and pictures off UTC: only the fallback for a zone no clock knows", () => {
    expect(counts.get("agent/lib/pages/picture.ts")).toBeUndefined();
    expect(listed.get("core/pages/render.ts")).toEqual([1, "fallback"]);
    expect(readFileSync("core/pages/render.ts", "utf8")).toContain(
      'timeZone: zone ?? "UTC"'
    );
  });

  it("keeps every page it builds on its conversation's clock: each call that builds one passes a zone", () => {
    // A page drawn before it is sent (make_page) cannot be put right at the send, and the page
    // behind Open is drawn from what was kept, so the zone goes in where the page is built.
    const calls: string[] = [];
    const missing: string[] = [];
    for (const file of treeFiles("agent", "core", "app", "web")) {
      if (
        !/\.(?:ts|tsx)$/u.test(file) ||
        /(?:^|\/)tests?\/|\.test\.tsx?$/u.test(file)
      )
        continue;
      const text = readFileSync(file, "utf8");
      for (const call of text.matchAll(
        /\b(?:assemblePage|buildPage)\(\s*[^\s)]/gu
      )) {
        if (/function\s+$/u.test(text.slice(0, call.index))) continue;
        // The call's own arguments: up to the matching close.
        let depth = 0;
        let end = call.index;
        for (; end < text.length; end += 1) {
          if (text[end] === "(") depth += 1;
          if (text[end] === ")" && --depth === 0) break;
        }
        const args = text.slice(call.index, end);
        calls.push(file);
        if (!/\bzone[,:]/u.test(args)) missing.push(file);
      }
    }
    expect(calls.length).toBeGreaterThanOrEqual(5);
    expect(missing).toEqual([]);
  });
});
