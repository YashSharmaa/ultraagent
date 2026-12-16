/**
 * Whether the words the product itself sends a model hold a word nobody has reviewed as product
 * vocabulary (OH8, OH15): a person's name above all. After "forget X", whatever our own words say
 * still goes out on every request and into every framework step row, so a name in a tool's example,
 * an instruction or a typed question is on the wire after its namesake asked us to forget it (the
 * memory lane's Meera, OH2; the founders' own first names, OH7).
 *
 * This is no list of names, which could only ever know the names somebody thought of, and no rule
 * about capitals, which a name in lower case, at a sentence's start or after "Dr." passed (the
 * second cold check). Every word is read, whatever its case, wherever it stands (in quotes, in code,
 * in an address, in a code name's parts), and fails unless `model-vocabulary.txt` lists it: the
 * words our product says, each a line a reviewer reads. A word that is a name and must stay there
 * (a city in the time-zone list, a voice's label, a licence's notice) is listed with the places it
 * may stand, and fails anywhere else. A phone number fails unless it is listed the same way. Read:
 * every string of production code in `agent`, `core`, `config`, `compose` and `adapters`, as the
 * compiler reads it (a comment never reaches a model), and every text file under `agent` (each
 * instruction and skill file, and the scripts a skill hands the code agent, comments and all);
 * and, in `tests/control-plane/tool-chokepoints.test.ts`, every string of every tool's schema and
 * every route's instructions as a turn's request carries them. Stated limits: a name that is also
 * one of our ordinary words ("will", "grace", "rose") passes as that word, and the data files under
 * `config` (the regimes) are not read, since no model is given them.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { z } from "zod";

export interface Unaccounted {
  readonly word: string;
  readonly where: string;
  readonly kind: "word" | "number";
}

/** A run of letters, with the marks that go on them. */
const letterRuns = /[\p{L}\p{M}]+/gu;
const latinOnly = /^[\p{Script=Latin}\p{M}]+$/u;
/** Where the words of a code name meet: "noteForgotten", "HTMLPage". */
const wordJoins = /(?<=[\p{Ll}\p{M}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u;

/** A phone number in international form: "+" and 8 to 15 digits. */
const internationalNumber =
  /(?<![\p{Nd}\p{L}])\+\p{Nd}(?:[ ().-]{0,2}\p{Nd}){7,14}(?!\p{Nd})/gu;
/** Digits in groups, as a national phone number is written: 9 to 15 of them. */
const groupedDigits =
  /(?<![\p{Nd}\p{L}+.:/-])\p{Nd}{2,}(?:[ -]\p{Nd}{2,})*(?!\p{Nd}|[.:]\p{Nd})/gu;

/**
 * A digest written in hex, 32 characters or more with no letter or digit beside it (an image's id,
 * a file's hash): data, whose letters are no words and whose digits no number. Without this a
 * rebuilt image's new id failed the list on letters such as "bdf" (OH21).
 */
const hexDigest = /(?<![\p{L}\p{Nd}])[0-9a-f]{32,}(?![\p{L}\p{Nd}])/giu;
const withoutDigests = (text: string) => text.replaceAll(hexDigest, " ");

/**
 * The words of a text, each in lower case: a word in Latin letters split where a code name's parts
 * meet, a single letter left out; a word in any other script as it stands. A hex digest is left out.
 */
function wordsIn(text: string): string[] {
  const words: string[] = [];
  for (const [run] of withoutDigests(text).matchAll(letterRuns)) {
    if (!latinOnly.test(run)) {
      words.push(run.toLowerCase());
      continue;
    }
    for (const piece of run.split(wordJoins)) {
      const word = piece.toLowerCase();
      if (word.replaceAll(/\p{M}/gu, "").length > 1) words.push(word);
    }
  }
  return words;
}

/** The numbers of a text that could be someone's phone number, as their digits ("+" kept). */
function numbersIn(given: string): string[] {
  const text = withoutDigests(given);
  const international = [...text.matchAll(internationalNumber)].map(
    ([number]) => `+${number.replaceAll(/\D/gu, "")}`
  );
  const grouped = [
    ...text.replaceAll(internationalNumber, " ").matchAll(groupedDigits),
  ]
    .map(([number]) => number.replaceAll(/\D/gu, ""))
    .filter((digits) => digits.length >= 9 && digits.length <= 15);
  return [...international, ...grouped];
}

/** The reviewed list, by word: the places it may stand, or none for anywhere. */
export type Vocabulary = ReadonlyMap<string, readonly string[]>;

const vocabularyFile = "tests/helpers/model-vocabulary.txt";

/**
 * `model-vocabulary.txt`: one word a line, as `wordsIn` or `numbersIn` gives it, then the places it
 * may stand if not anywhere. A place is a file, or a prefix of where a word on the wire was read
 * (it ends in ":" or "/"). A line starting "#" is a note.
 */
function readVocabulary(
  text = readFileSync(vocabularyFile, "utf8")
): Vocabulary {
  const vocabulary = new Map<string, readonly string[]>();
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    const [word = "", ...places] = line.trim().split(/\s+/u);
    if (vocabulary.has(word)) {
      throw new Error(`${vocabularyFile}: "${word}" is listed twice`);
    }
    vocabulary.set(word, places);
  }
  return vocabulary;
}

function standsAt(place: string, where: string) {
  return (
    where === place ||
    ((place.endsWith(":") || place.endsWith("/")) && where.startsWith(place))
  );
}

function accounted(vocabulary: Vocabulary, word: string, where: string) {
  const places = vocabulary.get(word);
  if (places === undefined) return false;
  return places.length === 0 || places.some((place) => standsAt(place, where));
}

/** Every word and number in `texts` (where each was read, and what it says) the list does not hold there. */
export function unaccountedWords(
  texts: readonly (readonly [string, string])[],
  vocabulary: Vocabulary = readVocabulary()
): Unaccounted[] {
  const found = new Map<string, Unaccounted>();
  for (const [where, text] of texts) {
    for (const [kind, words] of [
      ["word", wordsIn(text)],
      ["number", numbersIn(text)],
    ] as const) {
      for (const word of words) {
        const key = `${word}\n${where}`;
        if (!found.has(key) && !accounted(vocabulary, word, where)) {
          found.set(key, { word, where, kind });
        }
      }
    }
  }
  return [...found.values()];
}

/**
 * Lines of the list that `texts` no longer bear out, so a word taken out of the product goes from
 * the list too and is not left allowed: a word for anywhere that none of them says, and a word's
 * place among `places` (as `ownPlace` picks them) that no longer says it.
 */
export function unusedLines(
  texts: readonly (readonly [string, string])[],
  ownPlace: (place: string) => boolean,
  vocabulary: Vocabulary = readVocabulary()
) {
  const said = new Map<string, Set<string>>();
  for (const [where, text] of texts) {
    for (const word of [...wordsIn(text), ...numbersIn(text)]) {
      const at = said.get(word) ?? new Set<string>();
      at.add(where);
      said.set(word, at);
    }
  }
  const unused: string[] = [];
  for (const [word, places] of vocabulary) {
    const at = said.get(word);
    if (places.length === 0) {
      if (at === undefined && ownPlace("")) unused.push(word);
      continue;
    }
    for (const place of places.filter(ownPlace)) {
      if (![...(at ?? [])].some((where) => standsAt(place, where))) {
        unused.push(`${word} ${place}`);
      }
    }
  }
  return unused;
}

/** Production files under these folders: no test, fixture or cache. */
function productionFiles(
  roots: readonly string[],
  suffixes: readonly string[]
) {
  return roots.flatMap((root) =>
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((path) => {
        const parts = path.split("/");
        return (
          suffixes.some((suffix) => path.endsWith(suffix)) &&
          !path.endsWith(".test.ts") &&
          !parts.includes("tests") &&
          !parts.includes("node_modules") &&
          !parts.includes("__pycache__")
        );
      })
      .map((path) => join(root, path))
      .toSorted()
  );
}

/**
 * Data written as a string: 200 characters or more with no space in them (a font, a picture or a
 * key in base64), which holds no word a model could read as one.
 */
const encodedData = /^\S{200,}$/u;

/**
 * Every string of a source file as the compiler reads it, but the modules it imports and data
 * written as a string.
 */
export function stringsOfSource(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      !encodedData.test(node.text)
    ) {
      found.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/**
 * Every string of production code under `roots`, a file's strings as one text, by file: whatever a
 * model is told is built from these (a typed question's prompt through any helper, a property of
 * any name, a note a tool's result carries), and so is whatever a person reads, which a model
 * reads back in the conversation.
 */
export function codeStrings(
  roots: readonly string[]
): (readonly [string, string])[] {
  return productionFiles(roots, [".ts"]).map(
    (file) =>
      [
        file,
        stringsOfSource(file, readFileSync(file, "utf8")).join("\n"),
      ] as const
  );
}

/** Every text file under `agent` a model of ours reads: instructions, skills and their scripts. */
export function agentTextFiles(): (readonly [string, string])[] {
  return productionFiles(["agent"], [".md", ".py", ".html"]).map(
    (file) => [file, readFileSync(file, "utf8")] as const
  );
}

/** Every string a JSON text holds, its keys included, however deep. */
export function stringsOfJson(json: string): string[] {
  return [...json.matchAll(/"(?:[^"\\]|\\.)*"/gu)].map(([quoted]) =>
    z.string().parse(JSON.parse(quoted))
  );
}
