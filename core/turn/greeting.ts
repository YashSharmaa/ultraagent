/**
 * Greeting someone by the first name their channel shows (decision OB1), as a new assistant would:
 * "Hi Dhruv, I'm <name>, an AI agent, not a person." The name is theirs to choose, so it is a label
 * and never an order, and it goes into our fixed words only when it reads as a name: the first word
 * of it, letters alone (any script), with an apostrophe or a hyphen inside, at most 24 of them.
 * Anything else (digits, a link, an emoji, a sentence) greets them without one. Pure.
 */

const aName = /^\p{L}[\p{L}\p{M}]*(?:['’-]\p{L}[\p{L}\p{M}]*)*$/u;
const longest = 24;

export function greetingName(shown: string | undefined) {
  if (shown === undefined) return undefined;
  const first = shown.normalize("NFKC").trim().split(/\s+/u)[0] ?? "";
  if (first.length === 0 || first.length > longest || !aName.test(first)) {
    return undefined;
  }
  return first;
}

/** The first bubble, with their name where it reads as one and the plain line where it does not. */
export function greetingText(
  words: { readonly named: string; readonly plain: string },
  shown: string | undefined
) {
  const name = greetingName(shown);
  return name === undefined
    ? words.plain
    : words.named.replaceAll("{{person}}", name);
}
