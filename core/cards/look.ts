/**
 * What every card we draw shares (the cards round, CD1 and CD4): one family of type, the same
 * policy in each page, words escaped one way, pictures only as bytes we encoded, the star drawn
 * by us, and our mark in the corner (VS3). The link card, the option card and the frame round a
 * screenshot all take these from here, so they read as one set. Pure.
 */
import type { VisualMark } from "../brand/mark";

export function escapeHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * A title's words escaped, with a word joined by a hyphen kept on one line (F70): a long title broke
 * at its hyphen, "Pull-" over "up" (the cards round). A joined word longer than a line's share is
 * left to break, so it never runs past the card's edge.
 */
export function titleHtml(text: string) {
  return escapeHtml(text).replaceAll(
    /(?<![^\s(])[^\s]*[\p{L}\p{N}][-\u2010][\p{L}\p{N}][^\s]*/gu,
    (word) => (word.length <= 24 ? `<span class="nb">${word}</span>` : word)
  );
}

/** The rule `titleHtml`'s joined words need, in every card's stylesheet. */
export const noBreakCss = ".nb{white-space:nowrap}";

/** Only a PNG or JPEG we encoded, as base64, ever goes in a card. */
const pictureUri = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/u;

export function isCardPicture(uri: string) {
  return pictureUri.test(uri);
}

/** A colour our palette wrote, and nothing else, reaches a stylesheet. */
export function isCardColour(value: string) {
  return /^#[0-9a-f]{6}$/iu.test(value);
}

/**
 * The family our renderer carries into every card ("Card Sans", our shipped font, decision CD4),
 * then what a phone or a server has, so a missing glyph still draws.
 */
export const cardFontStack = `"Card Sans",-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,"Noto Sans","Helvetica Neue",Arial,"Noto Sans Devanagari","Noto Sans CJK SC",sans-serif`;

/** What every card's page allows itself: our own styles, our own pictures and our own font. */
export const cardPolicy =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";

/** A five-pointed star, drawn by us in the words' own colour, so no font has to have one. */
export const starSvg =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6l2.9 6 6.6.8-4.9 4.6 1.3 6.5L12 17.3l-5.9 3.2 1.3-6.5-4.9-4.6 6.6-.8z"/></svg>';

/** Our mark: a dot, then the line saying an AI made the card, with our name in bold. */
export function brandHtml(brand: VisualMark) {
  const at = brand.line.indexOf(brand.name);
  const words =
    at === -1
      ? escapeHtml(brand.line)
      : `${escapeHtml(brand.line.slice(0, at))}<b>${escapeHtml(brand.name)}</b>${escapeHtml(brand.line.slice(at + brand.name.length))}`;
  return `<div class="brand"><i></i><span>${words}</span></div>`;
}
