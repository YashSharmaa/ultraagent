/**
 * Which of a page's small named pictures is an option's logo (wave 3d, T). The page drew a
 * carrier's mark beside its name; we match that name to the option's supplier here, in code, so
 * the address we fetch is always one the page itself named and never one a model wrote.
 */
import type { PageLogo } from "../ports/page-media";

/** Letters and digits only, lower case. */
function plain(text: string) {
  return text
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Words a logo's name adds around the name itself. */
const fillerWords: ReadonlySet<string> = new Set([
  "logo",
  "logos",
  "icon",
  "image",
  "img",
  "airline",
  "airlines",
  "airways",
  "official",
  "brand",
  "the",
]);

function core(text: string) {
  return plain(text)
    .split(" ")
    .filter((word) => word !== "" && !fillerWords.has(word))
    .join(" ");
}

function escapedPattern(text: string) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Whether a row's words name this supplier as the row's own, and not as the start of a longer
 * name: "Air India" is not the row of "Air India Express", because a capitalised word runs on.
 */
function rowIsTheirs(supplier: string, row: string) {
  const words = supplier.trim().split(/\s+/u).map(escapedPattern).join("\\s+");
  const found = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])(.{0,3})`,
    "iu"
  ).exec(row);
  if (!found) return false;
  const after = found[1] ?? "";
  return !/^[ \t]+\p{Lu}/u.test(after);
}

/** The page's logo for this supplier, if one is plainly its. */
export function logoFor(
  supplier: string | undefined,
  logos: readonly PageLogo[]
): string | undefined {
  if (supplier === undefined) return undefined;
  const wanted = core(supplier);
  if (wanted.length < 2) return undefined;
  let partial: string | undefined;
  let inRow: string | undefined;
  for (const logo of logos) {
    if (logo.inRow) {
      if (inRow === undefined && rowIsTheirs(supplier, logo.name)) {
        inRow = logo.src;
      }
      continue;
    }
    const name = core(logo.name);
    if (name === "") continue;
    if (name === wanted) return logo.src;
    // "IndiGo" against "IndiGo 6E", or "Air India" against "Air India Express" the other way.
    const shorter = name.length < wanted.length ? name : wanted;
    const longer = name.length < wanted.length ? wanted : name;
    if (
      partial === undefined &&
      shorter.length >= 3 &&
      new RegExp(`(?:^| )${escapedPattern(shorter)}(?: |$)`, "u").test(longer)
    ) {
      partial = logo.src;
    }
  }
  return partial ?? inRow;
}
