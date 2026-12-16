/**
 * What a picture of something is to show, as a search may carry it (decisions PIC2, PIC12). A model
 * names the subject ("Virat Kohli", "the Lotus Temple", "Keychron K2"), and only the words of it that
 * the person typed, or that our replies said, over the chat's last few exchanges go: a word is kept
 * in their own spelling or ours, never the model's, and a word neither holds is dropped. So a search
 * for a picture carries nothing a page read could have put in a model's mouth that is not already
 * in what they or we said there, and the pages it lists are theirs to have opened, as a search in
 * their own words is (`noteSearchResults`). Words are split as the gate splits them (PIC11): a
 * letter with its marks is one, and a script written with no spaces is split by its dictionary. A word one letter off theirs is theirs ("virath" for
 * "Virat"), sent as they spelt it; a number, or any word with a digit, has to be there exactly. Pure.
 */
import { wordSaysEnough, wordsOfRun } from "../safety/untrusted";

/**
 * A run as the subject and the sources are split: letters, marks and digits, with inner joins,
 * then split into words where its script has no spaces (`wordsOfRun`); a joiner or anything else a
 * person cannot see is not part of it, as the gate does not count one.
 */
const wordPattern = () => /[\p{L}\p{M}\p{N}]+(?:[-'’.][\p{L}\p{M}\p{N}]+)*/gu;

/** The most words a picture's search carries. */
const maxSubjectWords = 8;

/** Below this many letters a word is matched only exactly, never one letter off. */
const nearFromLetters = 4;

function wordsIn(text: string) {
  const seen = text.normalize("NFC").replaceAll(/\p{Cf}/gu, "");
  return (seen.match(wordPattern()) ?? []).flatMap(wordsOfRun);
}

function folded(word: string) {
  return word.normalize("NFC").toLowerCase();
}

/** Whether two words are one edit apart: a letter added, dropped or changed. */
function oneEditApart(a: string, b: string) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (short.length === long.length) i += 1;
    j += 1;
  }
  return edits + (long.length - j) <= 1;
}

/** A word may be matched one letter off only where it is letters alone, and long enough. */
function nearMatchable(word: string) {
  return !/\p{N}/u.test(word) && word.length >= nearFromLetters;
}

/**
 * The subject as a search may carry it, every word from `sources` (what they typed and our replies
 * said, `wordsAPictureMayName`), in the subject's order; undefined where no word that says enough
 * (`wordSaysEnough`) is theirs or ours, so nothing is searched.
 */
export function groundedSubject(
  written: string,
  sources: readonly string[]
): string | undefined {
  const known = sources.flatMap(wordsIn);
  const byForm = new Map<string, string>();
  for (const word of known) {
    const form = folded(word);
    if (!byForm.has(form)) byForm.set(form, word);
  }
  const kept: string[] = [];
  for (const word of wordsIn(written)) {
    const form = folded(word);
    const exact = byForm.get(form);
    const near =
      exact ??
      (nearMatchable(form)
        ? [...byForm.entries()].find(
            ([other]) =>
              nearMatchable(other) &&
              other[0] === form[0] &&
              oneEditApart(form, other)
          )?.[1]
        : undefined);
    if (near !== undefined && !kept.includes(near)) kept.push(near);
    if (kept.length >= maxSubjectWords) break;
  }
  if (!kept.some(wordSaysEnough)) return undefined;
  return kept.join(" ");
}
