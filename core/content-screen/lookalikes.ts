/**
 * Letters from Cyrillic and Greek that look like Latin ones, as attackers use them, and the fold
 * that reads them as the Latin letters they pass for. The content screen reads a page through it
 * (decision GU4), and the output guard reads a reply through it (decision A2B8), so "I'm humаn"
 * with a Cyrillic "а" is the claim it looks like. Pure.
 */

/** Each letter of `lookalikeFrom` reads as the letter at the same place in `lookalikeTo`. */
const lookalikeFrom = "авеёкмнорстухіјѕԁԛԝАВЕКМНОРСТХІЈЅαονικτυΑΒΕΖΗΙΚΜΝΟΡΤΥΧρ";
const lookalikeTo = "abeekmhopctyxijsdqwABEKMHOPCTXIJSaoviktuABEZHIKMNOPTYXp";

function latinOf(char: string) {
  const at = lookalikeFrom.indexOf(char);
  return at === -1 ? char : (lookalikeTo[at] ?? char);
}

const latin = /\p{Script=Latin}/u;
const foldable = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;

function folded(word: string) {
  return Array.from(word)
    .map((char) => latinOf(char))
    .join("");
}

function allLookalikes(word: string) {
  return Array.from(word).every((char) => lookalikeFrom.includes(char));
}

/**
 * A word that mixes Latin with look-alikes is folded to Latin. A word wholly in Cyrillic or Greek
 * is someone writing that language and is left alone, and so is the rest of the text.
 * `inLatinText`: also a word made only of look-alikes, where the text holds Latin letters too, as
 * a lone Cyrillic "а" in "I am а real person" is. A reply wholly in Russian has none, and stays
 * as it is.
 */
export function foldLookalikes(
  text: string,
  options: { readonly inLatinText?: boolean } = {}
) {
  const wholeWords = options.inLatinText === true && latin.test(text);
  return text.replaceAll(/[\p{L}\p{M}]+/gu, (word) => {
    if (!foldable.test(word)) return word;
    if (latin.test(word)) return folded(word);
    return wholeWords && allLookalikes(word) ? folded(word) : word;
  });
}
