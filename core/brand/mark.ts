/**
 * Our name on every visual we make (decision VS3): an option card, the plain card of before, a
 * hosted page, a file with a footer and a picture a model drew. Every one of them takes its words
 * from here, and here takes the name from `product.name` in `config/control-plane.ts` alone, so a
 * rename reaches all of them at once and no visual spells the name itself. Where an AI made the
 * thing, the mark says so as well. A market whose law asks for a label of its own keeps it word
 * for word, with our name beside it. Pure.
 */
import { ownEntry } from "../control-plane/decide";
import type { ControlPlane } from "../control-plane/types";

type BrandPlane = Pick<ControlPlane, "product" | "copy" | "markets">;

/** The product's name, as config names it. */
export function brandName(plane: Pick<ControlPlane, "product">) {
  return plane.product.name;
}

function filled(plane: Pick<ControlPlane, "product">, text: string) {
  return text.replaceAll("{{name}}", plane.product.name);
}

/** A line that names us: its own words where they do, with our name after them where not. */
function withName(plane: Pick<ControlPlane, "product">, line: string) {
  const name = brandName(plane);
  return line.includes(name) ? line : `${line} · ${name}`;
}

/**
 * The line a file, a hosted page or a card carries: the market's own label where its law asks
 * for one, else ours ("Made by <name>, an AI agent"), always with our name in it.
 */
export function madeByLine(plane: BrandPlane, market?: string) {
  const own =
    market === undefined
      ? undefined
      : ownEntry(plane.markets, market)?.notices.outputLabel;
  return withName(plane, filled(plane, own ?? plane.copy.files.footer));
}

/** The words under a picture a model drew: made with AI, and by us. */
export function aiImageLine(plane: Pick<ControlPlane, "product" | "copy">) {
  return withName(plane, filled(plane, plane.copy.files.generatedImage));
}

/** What a drawn visual carries in its corner: our name, and that an AI made it. */
export interface VisualMark {
  readonly name: string;
  readonly line: string;
}

export function visualMark(plane: BrandPlane, market?: string): VisualMark {
  return { name: brandName(plane), line: madeByLine(plane, market) };
}
