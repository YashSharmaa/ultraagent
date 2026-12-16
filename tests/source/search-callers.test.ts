/**
 * Every caller of the search port, and how what it found is read before any model of ours sees it
 * (decision WSS1). Read off the source: a file of the product that calls a search port's `search`,
 * or names the port at all, is listed here with the screen call it must make, or with why none of
 * its results reaches a model. It reads the source as text (WSS4, as corrected): a new file that
 * calls `search.search(` or names `SearchPort` fails here unless listed, but one that takes the port
 * under another name and calls it does not (an open issue).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { treeFiles } from "./tree-files";

/** The product's own code: what runs on a server, never a test, an eval or a script. */
const product = treeFiles(
  "agent",
  "core",
  "compose",
  "db",
  "app",
  "web",
  "shared"
)
  .filter((file) => /\.tsx?$/u.test(file))
  .filter(
    (file) => !/(?:^|\/)tests?\//u.test(file) && !/\.test\.tsx?$/u.test(file)
  );

/** A call of a search port's `search`: `stack.search.search(`, `input.stack.search.search(`. */
const searchCall = /\bsearch\.search\(/u;
/** The port named: its type, or its module. */
const portNamed = /\bSearchPort\b/u;

/**
 * Each caller, and what in its source shows how its results are read. `screen`: the call that puts
 * each result through the content screen before a model is handed it. `why`: none of its words
 * reaches a model, and the pattern that shows it.
 */
const callers = new Map<
  string,
  { readonly shows: RegExp; readonly how: string }
>([
  // The worker's and the chat model's own search: each result read alone, held ones out.
  [
    "agent/tools/web_search.ts",
    { shows: /\bscreenedSearch\(/u, how: "screen" },
  ],
  // A picture of something (PIC2): each result read alone before any page of it is opened.
  [
    "agent/lib/cards/subject-photo.ts",
    { shows: /\bscreenedSearch\(/u, how: "screen" },
  ],
  // The chat turn's lookup, answered from its results with tools off.
  [
    "agent/lib/messaging/lookup.ts",
    { shows: /\bscreenedSearchFor\(/u, how: "screen" },
  ],
  // An errand's public reading (SCV-PV20): each result through the screen, a held one dropped.
  [
    "agent/lib/monitors/provisional.ts",
    { shows: /\bpassedBackgroundRead\(/u, how: "screen" },
  ],
  // A meeting brief's one news headline: through the screen before it is written into the brief.
  [
    "agent/lib/proactive/prep.ts",
    { shows: /\bpassedBackgroundRead\(/u, how: "screen" },
  ],
  // A read done ahead: kept in the research cache for the person's own search, which screens it.
  [
    "agent/lib/speculation/run.ts",
    {
      shows:
        /await stack\.search\.search\(read\.query, ctl\(\)\);\n\s+return;/u,
      how: "discarded",
    },
  ],
  // The weather line for a routine or a brief: read in code by `readWeather`, figures only.
  [
    "agent/lib/automations/read.ts",
    { shows: /Read in code by `readWeather`/u, how: "code only" },
  ],
  // Memory search: our own store of the person's memories, a different port that shares the name.
  [
    "agent/lib/memory/search.ts",
    { shows: /\bsearch\.search\(input\.key,/u, how: "not web search" },
  ],
]);

/** Files that name the port to build, gate or type it, and call no search themselves. */
const portItself = new Set([
  "core/ports/search.ts",
  "core/ports/catalog.ts",
  "compose/stack.ts",
  "compose/gated-ports/search.ts",
]);

describe("every search result is screened before a model reads it (WSS1)", () => {
  const sources = product.map((file) => ({
    file,
    source: readFileSync(file, "utf8"),
  }));

  it("every caller of the search port is listed with how its results are read", () => {
    const calling = sources
      .filter(({ source }) => searchCall.test(source))
      .map(({ file }) => file);
    expect(calling.filter((file) => !callers.has(file))).toEqual([]);
    // A file that takes the port as a value can call it under any name: it is listed too.
    const naming = sources
      .filter(({ source }) => portNamed.test(source))
      .map(({ file }) => file)
      .filter((file) => !callers.has(file) && !portItself.has(file));
    expect(naming).toEqual([]);
  });

  it("each listed caller still makes the call that screens its results, or still keeps them from models", () => {
    const changed = [...callers]
      .filter(([file, { shows }]) => {
        const source = readFileSync(file, "utf8");
        return !searchCall.test(source) || !shows.test(source);
      })
      .map(([file]) => file);
    expect(changed).toEqual([]);
  });
});
