/**
 * "What do you know about me?", in a short list, from the record and nothing else: what they
 * said apart from what was worked out, the rules they set, what is coming up in their life, and
 * what is still being carried. What was worked out comes with what it can and cannot be used for.
 * The routes kept on sites (REC1) close it in one line by host, so nothing kept is left unnamed.
 */
import { asSaidToThem } from "../rights/memory";
import type { MemoryEntry } from "../rights/memory";
import { momentDayWords, momentsIn } from "./moments";
import type { Moment } from "./moments";

export interface KnownListCopy {
  readonly rememberSaid: string;
  readonly rememberRules: string;
  readonly rememberInferred: string;
  readonly rememberInferredLimit: string;
  readonly rememberOpen: string;
  readonly rememberMore: string;
  readonly rememberComingUp: string;
  /** An asked check-in that kept no words: "A check-in after {{day}} (you asked)". */
  readonly momentAsked: string;
  readonly momentCheckIn: string;
  readonly momentDone: string;
  /** One line naming the sites a route is kept for: "Routes I keep for sites: {{sites}}". */
  readonly rememberRecipes?: string | undefined;
}

/** A route kept on a site (REC1): its host and its flow, never a value. */
export interface KeptRecipe {
  readonly site: string;
  readonly flow: string;
}

export interface OpenItem {
  readonly title: string;
  readonly nextStep?: string | undefined;
}

/** A few of each, so that a person can read it in a thread. The full record has them all. */
const shownOfEach = 5;

function asLine(entry: MemoryEntry) {
  const said = asSaidToThem(entry.text).replace(/[.!]+$/u, "");
  return entry.until === undefined ? said : `${said} (until ${entry.until})`;
}

function openLine(item: OpenItem) {
  const next = item.nextStep?.trim();
  return next ? `${item.title}: ${next}` : item.title;
}

/** A moment as they read it: its words and its day, and a check-in where one is theirs or done. */
export function momentListLine(
  moment: Moment,
  copy: Pick<KnownListCopy, "momentAsked" | "momentCheckIn" | "momentDone">
) {
  const day = momentDayWords(moment);
  if (moment.words === undefined) {
    return copy.momentAsked.replaceAll("{{day}}", day);
  }
  const status = moment.done
    ? copy.momentDone
    : moment.asked
      ? copy.momentCheckIn
      : undefined;
  const line = `${asSaidToThem(moment.words)}, ${day}`;
  return status === undefined ? line : `${line} (${status.toLowerCase()})`;
}

/** "opentable.com (book table, change booking); zomato.com (order)", one host each. */
function recipesLine(
  recipes: readonly KeptRecipe[],
  template: string
): readonly string[] {
  const bySite = new Map<string, string[]>();
  for (const { site, flow } of recipes) {
    const flows = bySite.get(site) ?? [];
    const words = flow.replaceAll("_", " ");
    if (!flows.includes(words)) flows.push(words);
    bySite.set(site, flows);
  }
  if (bySite.size === 0) return [];
  const sites = [...bySite.entries()]
    .toSorted(([one], [other]) => one.localeCompare(other))
    .map(([site, flows]) => `${site} (${flows.join(", ")})`)
    .join("; ");
  return [template.replaceAll("{{sites}}", sites)];
}

function section(
  heading: string,
  lines: readonly string[],
  more: string,
  tail: readonly string[] = []
) {
  if (lines.length === 0) return [];
  const left = lines.length - shownOfEach;
  return [
    heading,
    ...lines.slice(0, shownOfEach).map((text) => `• ${text}`),
    ...(left > 0 ? [`• ${more.replaceAll("{{count}}", String(left))}`] : []),
    ...tail,
  ];
}

/** Empty when there is nothing to list, for the caller to say so its own way. */
export function knownList(input: {
  readonly entries: readonly MemoryEntry[];
  readonly open: readonly OpenItem[];
  readonly recipes?: readonly KeptRecipe[] | undefined;
  readonly copy: KnownListCopy;
}): readonly string[] {
  const { entries, open, copy } = input;
  const ofKind = (kind: MemoryEntry["kind"]) =>
    entries
      .filter((entry) => entry.kind === kind && entry.moment === undefined)
      .map(asLine);
  const comingUp = momentsIn(entries)
    .toSorted((one, other) => one.day.localeCompare(other.day))
    .map((moment) => momentListLine(moment, copy));
  return [
    ...section(copy.rememberSaid, ofKind("said"), copy.rememberMore),
    ...section(copy.rememberRules, ofKind("rule"), copy.rememberMore),
    ...section(copy.rememberInferred, ofKind("inferred"), copy.rememberMore, [
      copy.rememberInferredLimit,
    ]),
    ...section(copy.rememberComingUp, comingUp, copy.rememberMore),
    ...section(copy.rememberOpen, open.map(openLine), copy.rememberMore),
    ...(copy.rememberRecipes === undefined
      ? []
      : recipesLine(input.recipes ?? [], copy.rememberRecipes)),
  ];
}
