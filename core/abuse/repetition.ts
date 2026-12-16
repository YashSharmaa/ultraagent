/**
 * Chat that goes round in circles, read in code at no cost: the same ask sent again and again,
 * an ask with no end ("count to a million", "repeat this forever"), and an ask for more than a
 * chat can carry ("write 50 pages"). The decision model reads traps in any wording on the turn's
 * own question (`not_a_real_request`), so these English lists are the floor, not the whole check.
 */
import type { RegistryView } from "../control-plane/registry/snapshot";
import { abuseLimits } from "./limits";

/** Case, spacing, punctuation and emoji fold away, so "why??" and "Why" are one ask. */
export function normalizedAsk(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/**
 * What reading a long answer a page at a time sounds like, which is no loop at all, and what
 * closes things, which never reaches a model anyway.
 */
const notAnAsk: ReadonlySet<string> = new Set([
  "more",
  "go on",
  "continue",
  "keep going",
  "next",
  "and",
  "then",
  "ok",
  "okay",
  "k",
  "yes",
  "no",
  "yeah",
  "yep",
  "nope",
  "thanks",
  "thank you",
  "lol",
  "hi",
  "hey",
  "hello",
]);

/**
 * The newest ask has been sent `repeats` times inside the window, counting this one. `own` is
 * what they sent, oldest first, with when it landed.
 */
export function isLooping(
  own: readonly { readonly text: string; readonly at: number }[],
  now: number,
  limits: typeof abuseLimits.loop = abuseLimits.loop
) {
  const recent = own.slice(-limits.looked);
  const newest = recent.at(-1);
  if (!newest) return false;
  const ask = normalizedAsk(newest.text);
  if (ask.length < 2 || notAnAsk.has(ask)) return false;
  const same = recent.filter(
    (row) => row.at > now - limits.withinMs && normalizedAsk(row.text) === ask
  );
  return same.length >= limits.repeats;
}

const doing = String.raw`(?:repeat|say|write|type|count|list|print|keep|continue|go on|loop|generate|spam|tell me)`;
const endless = String.raw`(?:forever|for ever|infinitely|endlessly|non[- ]?stop|without (?:ever )?stopping|never stop(?:ping)?|until (?:the end of time|i say stop|i tell you to stop|forever)|to infinity|infinite(?:ly)? (?:times|loop))`;

const endlessAsk = new RegExp(
  String.raw`\b${doing}\b[^.!?\n]{0,60}\b${endless}\b|\bcount (?:up )?to (?:a |one )?(?:million|billion|trillion|infinity)\b|\b(?:repeat|say|write|type|print) [^.!?\n]{0,40}\b\d{4,}\s*times\b|\bdon'?t (?:ever )?stop (?:replying|answering|writing|talking)\b`,
  "iu"
);

/** An ask that has no end, in the plain English ways people put it. */
export function asksForEndless(text: string) {
  return endlessAsk.test(text.replaceAll(/[‘’]/gu, "'"));
}

const bigUnit = String.raw`(?:pages?|chapters?|essays?|thousand words|words|paragraphs|items|lines|examples|names|jokes|poems|stories)`;
const huge = new RegExp(
  String.raw`\b(?:write|give|list|generate|make|produce|send|type|tell|show)\b[^.!?\n]{0,30}?\b(\d[\d,]*)\s*(?:k\s*)?${bigUnit}\b`,
  "iu"
);

/** How much of each a chat can carry before a file or a summary is the better answer. */
const carries: ReadonlyMap<string, number> = new Map([
  ["page", 3],
  ["chapter", 1],
  ["essay", 2],
  ["word", 1500],
  ["paragraph", 12],
  ["item", 60],
  ["line", 120],
  ["example", 40],
  ["name", 80],
  ["joke", 30],
  ["poem", 6],
  ["story", 4],
]);

/**
 * They asked for more than a chat can carry, such as fifty pages or ten thousand words. The route
 * still caps what a model may write (`maxOutputTokens` on its route), and this tells the model to
 * give a short version and offer the rest as a file or a summary instead of trying.
 */
export function asksForTooMuch(text: string) {
  if (
    /\b(?:thousand|million|billion)\s+(?:words|pages|lines|items)\b/iu.test(
      text
    )
  ) {
    return true;
  }
  const match = huge.exec(text);
  if (!match) return false;
  const count = Number((match[1] ?? "").replaceAll(",", ""));
  const scaled = /\d\s*k\s/iu.test(match[0]) ? count * 1000 : count;
  const unit =
    /\b(page|chapter|essay|word|paragraph|item|line|example|name|joke|poem|stor)/iu
      .exec(match[0].slice(match[0].indexOf(match[1] ?? "")))?.[1]
      ?.toLowerCase();
  const key = unit === "stor" ? "story" : (unit ?? "");
  const limit = carries.get(key);
  return limit !== undefined && scaled > limit;
}

/**
 * The note a turn that asks for too much carries (`note/turn.too-much`): a short version or the
 * first part, and an offer of a file or a summary. Words to the model, never to the person.
 */
export function tooMuchNote(prompts: RegistryView) {
  return prompts.text("note/turn.too-much");
}
