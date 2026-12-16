/**
 * What a model holds on a person's own turn when rare tools are deferred (decision CSP2), for the
 * people-routing eval: the framework's catalog tools (`eve__search`, `eve__tool`), their words,
 * the listing the model is told, and the search's ranking, so a deferred tool is found the way a
 * real turn finds it. The words and the ranking follow eve 1.0.0-rc.8's own catalog
 * (`dist/src/execution/catalog`, Apache-2.0), written again here since eve exports neither. Then
 * which tool a run picked, and the confusion table. Pure.
 */
import { z } from "zod";

export const searchToolName = "eve__search";
export const callToolName = "eve__tool";

/** `eve__search`'s description, for a catalog with deferred tools and no connections or skills. */
export const searchDescription = [
  "Search your own catalog for tools, agents, skills, and connected services that aren't in your tool list. Use it when nothing in your tool list fits the request; it doesn't search the web.",
  `A result with \`tool\` has the exact name, description, and TypeScript signature: call it with ${callToolName}({ name, input }).`,
  "`searched` counts the entries the query covered, and `remaining` counts the matches past `limit`: when `remaining` is 0, nothing else the query covered matched. Connections under `unavailable` weren't searched.",
  'When you already know a name or connection, from the catalog listing, an earlier result, or an error, search it directly: the exact name, or "<connection>__", which is faster and returns only that connection\'s tools.',
].join(" ");

export const callDescription = `Call a tool that isn't in your tool list by its exact name from ${searchToolName}, with \`input\` matching its signature.`;

/** The listing the framework appends once, for deferred tools and nothing else. */
export const catalogListing = `You have more tools than are loaded here. Before saying you have no tool for a task, look for one with ${searchToolName}, which searches your own catalog, not the web. Call them with ${callToolName}({ name, input }).`;

/** One deferred tool, as the search reads it. */
export interface CatalogEntry {
  readonly name: string;
  readonly description: string;
  /** Its input's JSON Schema: property names and their descriptions count toward a match. */
  readonly inputSchema?:
    | {
        readonly properties?:
          | Readonly<Record<string, { readonly description?: string }>>
          | undefined;
      }
    | undefined;
}

const fillerWords: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "for",
  "in",
  "is",
  "me",
  "my",
  "of",
  "or",
  "please",
  "the",
  "to",
  "with",
]);

function tokens(text: string) {
  return text
    .replaceAll(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word !== "");
}

function proseWords(text: string) {
  return tokens(text).filter((word) => word.length > 1);
}

function sameStart(words: readonly string[], query: readonly string[]) {
  return (
    query.length <= words.length &&
    query.every((word, index) => words[index] === word)
  );
}

function startsWithWords(words: readonly string[], query: readonly string[]) {
  return (
    query.length <= words.length &&
    query.every((word, index) =>
      index === query.length - 1
        ? (words[index] ?? "").startsWith(word)
        : words[index] === word
    )
  );
}

function matches(word: string, term: string) {
  return word.startsWith(term) || (word.length >= 3 && term.startsWith(word));
}

/** Where an entry ranks for a query, lower first, and its keyword score within that tier. */
function rankOf(entry: CatalogEntry, query: readonly string[]) {
  const nameWords = tokens(entry.name);
  const cut = entry.name.lastIndexOf("__");
  const ownWords = tokens(cut < 0 ? entry.name : entry.name.slice(cut + 2));
  const tier =
    nameWords.length === query.length && sameStart(nameWords, query)
      ? 0
      : ownWords.length === query.length && sameStart(ownWords, query)
        ? 1
        : startsWithWords(nameWords, query) || startsWithWords(ownWords, query)
          ? 3
          : 4;
  const properties = Object.entries(entry.inputSchema?.properties ?? {});
  const fields: readonly (readonly [readonly string[], number])[] = [
    [nameWords, 6],
    [properties.flatMap(([name]) => tokens(name)), 3],
    [proseWords(entry.description), 2],
    [
      properties.flatMap(([, property]) =>
        proseWords(property.description ?? "")
      ),
      1,
    ],
  ];
  const meaningful = query.filter(
    (word) => word.length > 1 && !fillerWords.has(word)
  );
  const terms = meaningful.length > 0 ? meaningful : query;
  let score = 0;
  for (const term of terms) {
    for (const [words, weight] of fields) {
      if (words.some((word) => matches(word, term))) score += weight;
    }
  }
  return { tier, score };
}

/** What `eve__search` gives back: the best matches first, at most `limit`. */
export function searchCatalog(
  entries: readonly CatalogEntry[],
  query: string,
  limit = 10
) {
  const words = tokens(query);
  if (words.length === 0) return { results: [], searched: entries.length };
  const ranked = entries
    .map((entry) => ({ entry, ...rankOf(entry, words) }))
    .filter((each) => each.score > 0)
    .toSorted(
      (left, right) =>
        left.tier - right.tier ||
        right.score - left.score ||
        (left.entry.name < right.entry.name ? -1 : 1)
    );
  return {
    results: ranked.slice(0, limit).map(({ entry }) => ({
      tool: entry.name,
      description: entry.description,
      signature: JSON.stringify(entry.inputSchema ?? {}),
    })),
    searched: entries.length,
    remaining: Math.max(0, ranked.length - limit),
  };
}

/** What `eve__tool` was asked to call. */
const calledName = z.looseObject({ name: z.string() });

/** One step's tool call, as a run saw it. */
export interface SeenCall {
  readonly toolName: string;
  readonly input: unknown;
}

/**
 * Which tool a run picked: the first call that is not a search, read through `eve__tool` to the
 * tool it names; "none" where the model answered in words, or only searched.
 */
export function pickOf(calls: readonly SeenCall[]) {
  for (const call of calls) {
    if (call.toolName === searchToolName) continue;
    if (call.toolName === callToolName) {
      const named = calledName.safeParse(call.input);
      return named.success ? named.data.name : "eve__tool(?)";
    }
    return call.toolName;
  }
  return "none";
}

/** One case's outcome. */
export interface Picked {
  readonly id: string;
  readonly family: "people" | "lookalike";
  readonly want: readonly string[];
  readonly got: string;
  /** The searches it made on the way, by their words. */
  readonly searched: readonly string[];
}

export function isRight(picked: Picked) {
  return picked.want.includes(picked.got);
}

/** The confusion table: each wanted tool against what was picked, with the misses named. */
export function confusionTable(picked: readonly Picked[]) {
  const rows = new Map<string, Map<string, number>>();
  for (const one of picked) {
    const want = one.want[0] ?? "?";
    const row = rows.get(want) ?? new Map<string, number>();
    const got = isRight(one) ? want : one.got;
    row.set(got, (row.get(got) ?? 0) + 1);
    rows.set(want, row);
  }
  const right = picked.filter(isRight).length;
  const lines = [
    "| Wanted | Picked (count) |",
    "| ------ | -------------- |",
    ...[...rows].map(
      ([want, row]) =>
        `| ${want} | ${[...row]
          .map(
            ([got, count]) => `${got === want ? "right" : got} ${String(count)}`
          )
          .join(", ")} |`
    ),
  ];
  const misses = picked
    .filter((one) => !isRight(one))
    .map(
      (one) =>
        `- ${one.id}: wanted ${one.want.join(" or ")}, picked ${one.got}${one.searched.length > 0 ? ` (searched ${one.searched.map((query) => `"${query}"`).join(", ")})` : ""}`
    );
  return {
    right,
    total: picked.length,
    markdown: [
      `Right first picks: ${String(right)} of ${String(picked.length)}.`,
      "",
      ...lines,
      "",
      ...(misses.length > 0 ? ["Misses:", ...misses] : ["No misses."]),
    ].join("\n"),
  };
}
