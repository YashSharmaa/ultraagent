/**
 * One plan's cards as one picture (decision SXS2-P3b-8). Where one reply holds, a job's answer is one
 * message, its card carrying its words (CBK3); a plan's parts each drew a card of their own, and
 * the plan's answer went as one message per card and then the words (the acceptance run's 19 under
 * the step's first build: three). This page stacks the parts' last cards, in the plan's order, as
 * they were drawn, on the cards' own ground, each scaled down alike where together they would be
 * taller than one card may be, so the plan's answer is one picture with its words, every card's list
 * and every card's buttons. Only pictures we drew ourselves go in, as `data:` addresses, under the
 * card's own policy. Pure.
 */
import { cardLimits } from "./limits";
import { cardPolicy, isCardPicture } from "./look";

/** A part's card as drawn: its picture, and its size in pixels. */
export interface PlanCardPicture {
  readonly uri: string;
  readonly width: number;
  readonly height: number;
}

/** The name a plan's one picture is kept under, read as a card of options (`options.`). */
export const planCardName = "options.plan.png";

/**
 * Which part of a plan a kept card of options is (SXS2-P3b-1), by its file's name:
 * `options.<part>.png` for a plan's part, `plan` for the plan's one picture of them all
 * (SXS2-P3b-8), and "" for every other card.
 */
export function cardPartOfName(name: string) {
  return /^options\.([0-9a-f]{8}|plan)\./u.exec(name)?.[1] ?? "";
}

/** The space between two parts' cards, in CSS pixels. */
const gapPx = 12;

/**
 * The page that draws the parts' cards as one, or nothing where one is no picture of ours or there
 * are not two to stack. Each card fills the card's width, as it was drawn, unless together they
 * pass the tallest a card may be: then every one is narrowed alike, centred, so none is cut.
 */
export function planCardHtml(
  pictures: readonly PlanCardPicture[]
): string | undefined {
  if (
    pictures.length < 2 ||
    pictures.some(
      ({ uri, width, height }) =>
        !isCardPicture(uri) || width <= 0 || height <= 0
    )
  ) {
    return undefined;
  }
  const width = cardLimits.card.widthPx;
  const tallest = cardLimits.card.maxHeightPx;
  const natural = pictures.map(
    (picture) => (picture.height * width) / picture.width
  );
  const gaps = gapPx * (pictures.length - 1);
  const room = tallest - gaps;
  const total = natural.reduce((sum, height) => sum + height, 0);
  const scale = total <= room ? 1 : room / total;
  const images = pictures
    .map(
      (picture, at) =>
        `<img alt="" src="${picture.uri}" style="width:${String(Math.floor(width * scale))}px;height:${String(Math.floor((natural[at] ?? 0) * scale))}px">`
    )
    .join("");
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${cardPolicy}">`,
    `<style>html,body{margin:0;padding:0;background:#f3f3f0}#card{width:${String(width)}px;display:flex;flex-direction:column;align-items:center;gap:${String(gapPx)}px;background:#f3f3f0}#card img{display:block}</style>`,
    `</head><body><div id="card">${images}</div></body></html>`,
  ].join("");
}
