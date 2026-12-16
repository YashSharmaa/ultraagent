/**
 * The option card as HTML (wave 3d, T): one fixed template, every word escaped, and a picture only
 * as a `data:` address of bytes we fetched and drew again ourselves. Our own Chromium draws it with
 * scripts off and the network refused, and a policy in the page says the same, so nothing a seller
 * wrote can become markup, a script or a request. Where an option has no logo, a badge of its code
 * or initials stands in, coloured from its name so the same carrier is always the same colour.
 *
 * It shares the link card's look (the cards round, CD6): our own font, the same corners, type scale
 * and mark, and each row tinted with a pastel of its own, from its product's photo or its carrier's
 * mark (CD2), so a row is told apart at a glance and every word still reads at 4.5:1 or more.
 */
import type { VisualMark } from "../brand/mark";
import type { CardModel, CardRow } from "./options";
import { cardLimits } from "./limits";
import {
  brandHtml,
  cardFontStack,
  cardPolicy,
  escapeHtml,
  isCardColour,
  isCardPicture,
  noBreakCss,
  titleHtml,
} from "./look";
import { toneOfName } from "./palette";
import type { CardTone } from "./palette";

export { escapeHtml } from "./look";

/** A row's tone: the one its picture gave, else one from its name, so a carrier keeps its hue. */
function toneOfRow(row: CardRow, tones: ReadonlyMap<number, CardTone>) {
  return tones.get(row.number) ?? toneOfName(row.supplier ?? row.title);
}

/** The row's colours as properties its own rules read, each one our palette wrote. */
function rowStyle(tone: CardTone) {
  const entries = [
    ["--row-band", tone.band],
    ["--row-ink", tone.ink],
    ["--row-accent", tone.accent],
    ["--row-on-accent", tone.onAccent],
  ].filter(([, value]) => isCardColour(value ?? ""));
  return entries
    .map(([name, value]) => `${name ?? ""}:${value ?? ""}`)
    .join(";");
}

function visual(row: CardRow, picture: string | undefined, photo: boolean) {
  if (picture !== undefined && isCardPicture(picture)) {
    return `<div class="visual ${photo ? "photo" : "logo"}"><img alt="" src="${picture}"></div>`;
  }
  const label = escapeHtml(row.code);
  return `<div class="visual badge"><span${row.code.length > 2 ? ' class="small"' : ""}>${label}</span></div>`;
}

const chipClass: ReadonlyMap<string, string> = new Map([
  ["Cheapest", "cheap"],
  ["Fastest", "fast"],
  ["Best rated", "rated"],
  ["Over budget", "over"],
]);

function chips(row: CardRow) {
  const list = [
    ...(row.picked ? [`<span class="chip pick">My pick</span>`] : []),
    ...row.chips.map(
      (chip) =>
        `<span class="chip ${chipClass.get(chip) ?? "fast"}">${escapeHtml(chip)}</span>`
    ),
  ];
  return list.length === 0 ? "" : `<div class="chips">${list.join("")}</div>`;
}

function priceBlock(row: CardRow) {
  if (row.price === undefined && row.chips.length === 0 && !row.picked) {
    return `<div class="right"></div>`;
  }
  return [
    `<div class="right">`,
    row.price === undefined
      ? ""
      : `<div class="price">${escapeHtml(row.price)}</div>`,
    row.priceNote === undefined
      ? ""
      : `<div class="note">${escapeHtml(row.priceNote)}</div>`,
    chips(row),
    `</div>`,
  ].join("");
}

function flightMiddle(row: CardRow) {
  const times =
    row.departs !== undefined
      ? `${escapeHtml(row.departs)}${row.arrives === undefined ? "" : ` <span class="dash">–</span> ${escapeHtml(row.arrives)}`}${row.nextDay ? `<sup>+${String(row.nextDay)}</sup>` : ""}`
      : escapeHtml(row.title);
  const route =
    row.from !== undefined && row.to !== undefined
      ? `${escapeHtml(row.from)} → ${escapeHtml(row.to)}`
      : undefined;
  const meta = [
    row.supplier === undefined
      ? row.departs === undefined
        ? undefined
        : escapeHtml(row.title)
      : escapeHtml(row.supplier),
    row.duration === undefined ? undefined : escapeHtml(row.duration),
    row.stops === undefined
      ? undefined
      : `<span class="${row.stops === "Nonstop" ? "nonstop" : ""}">${escapeHtml(row.stops)}</span>`,
    route,
  ].filter((part): part is string => part !== undefined);
  return `<div class="middle"><div class="times">${times}</div><div class="meta">${meta.join('<span class="dot">·</span>')}</div></div>`;
}

/**
 * A product's store: its own mark, as bytes we drew, or a small badge of its initials, then its
 * name (decision SC2). Only a picture we encoded goes in, as everywhere on a card.
 */
function storeMark(row: CardRow, mark: string | undefined) {
  if (mark !== undefined && isCardPicture(mark)) {
    return `<span class="mark"><img alt="" src="${mark}"></span>`;
  }
  if (row.markCode === undefined) return "";
  return `<span class="mark badge">${escapeHtml(row.markCode)}</span>`;
}

function listMiddle(row: CardRow, mark?: string) {
  const store =
    row.supplier === undefined
      ? undefined
      : `${storeMark(row, mark)}${escapeHtml(row.supplier)}`;
  const meta = [store, ...row.facts.map(escapeHtml)].filter(
    (part): part is string => part !== undefined
  );
  return `<div class="middle"><div class="title">${titleHtml(row.title)}</div>${meta.length === 0 ? "" : `<div class="meta">${meta.join('<span class="dot">·</span>')}</div>`}</div>`;
}

const cardCss = `
${noBreakCss}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#f3f3f0}
body{font-family:${cardFontStack};color:#14161c;-webkit-font-smoothing:antialiased;font-kerning:normal}
#card{width:${String(cardLimits.card.widthPx)}px;padding:30px 24px 22px;background:#f3f3f0}
header{padding:0 8px 16px}
h1{font-size:30px;line-height:1.15;font-weight:650;letter-spacing:-.02em}
.sub{margin-top:7px;font-size:17px;line-height:1.35;color:#565a64}
.row{position:relative;display:grid;grid-template-columns:30px 64px minmax(0,1fr) auto;align-items:center;column-gap:14px;padding:14px 18px 14px 18px;margin-top:10px;border-radius:22px;background:#ffffff;box-shadow:0 1px 2px rgba(17,24,39,.05),0 6px 18px -10px rgba(17,24,39,.20);overflow:hidden}
.row::before{content:"";position:absolute;left:0;top:16px;bottom:16px;width:5px;border-radius:0 5px 5px 0;background:var(--row-accent,#9ca3af)}
.row.picked{box-shadow:0 0 0 2.5px #14161c,0 10px 24px -12px rgba(17,24,39,.30)}
.num{width:30px;height:30px;border-radius:15px;background:var(--row-band,#eef0f3);color:var(--row-ink,#14161c);font-size:16px;font-weight:700;display:flex;align-items:center;justify-content:center}
.picked .num{background:#14161c;color:#ffffff}
.visual{width:64px;height:64px;border-radius:17px;background:var(--row-band,#f1f5f9);display:flex;align-items:center;justify-content:center;overflow:hidden}
.visual.logo{background:#ffffff;box-shadow:inset 0 0 0 1px rgba(17,24,39,.08)}
.visual img{max-width:44px;max-height:44px;object-fit:contain}
.visual.photo img{max-width:64px;max-height:64px;width:64px;height:64px;object-fit:cover}
.visual.badge{background:var(--row-accent,#475569)}
.visual.badge span{color:var(--row-on-accent,#ffffff);font-size:18px;font-weight:700;letter-spacing:.02em}
.visual.badge span.small{font-size:15px}
.middle{min-width:0}
.times{font-size:23px;line-height:1.2;font-weight:650;letter-spacing:-.015em;white-space:nowrap}
.times .dash{color:#8b909b;font-weight:500}
.times sup{font-size:13px;font-weight:650;color:#9a3412;margin-left:2px;vertical-align:9px}
.title{font-size:19px;line-height:1.28;font-weight:620;letter-spacing:-.01em;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.meta{margin-top:5px;font-size:15px;line-height:1.35;color:#565a64;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.meta .dot{margin:0 7px;color:#b4b8c0}
.meta .nonstop{color:#166534;font-weight:620}
.right{text-align:right;min-width:96px}
.price{font-size:22px;line-height:1.2;font-weight:700;letter-spacing:-.01em;white-space:nowrap}
.note{margin-top:3px;font-size:13px;color:#565a64;white-space:nowrap}
.chips{margin-top:7px;display:flex;gap:5px;justify-content:flex-end;flex-wrap:wrap}
.chip{font-size:12.5px;font-weight:700;line-height:1;padding:6px 10px;border-radius:999px;white-space:nowrap}
.chip.cheap{background:#e2f5e8;color:#14532d}
.chip.fast{background:#e5edff;color:#1e3a8a}
.chip.pick{background:#14161c;color:#ffffff}
.chip.rated{background:#fcefcb;color:#713f12}
.chip.over{background:#f9e2e0;color:#7f1d1d}
.checked{margin-top:10px;display:flex}
.chip.ok{background:#e2f5e8;color:#14532d}
.meta .mark{display:inline-flex;align-items:center;justify-content:center;width:19px;height:19px;border-radius:6px;margin-right:7px;vertical-align:-4px;overflow:hidden;background:#ffffff;box-shadow:inset 0 0 0 1px rgba(17,24,39,.10)}
.meta .mark img{max-width:17px;max-height:17px;object-fit:contain}
.meta .mark.badge{box-shadow:none;background:var(--row-accent,#475569);color:var(--row-on-accent,#ffffff);font-size:9px;font-weight:700;letter-spacing:.02em}
footer{padding:16px 8px 0}
.pickline{font-size:16px;line-height:1.4;font-weight:620;color:#14161c}
.fine{margin-top:6px;font-size:13.5px;line-height:1.4;color:#5f6370}
.brand{display:flex;align-items:center;justify-content:flex-end;gap:7px;margin-top:14px;font-size:13px;line-height:1;color:#5f6370;letter-spacing:.005em}
.brand b{font-weight:700;color:#14161c}
.brand i{width:7px;height:7px;border-radius:4px;background:#14161c;display:inline-block}
`;

/**
 * The whole card. `pictures` holds each row's logo or photo by its number, as a `data:` address
 * we made; anything else in it is left out and the row gets its badge. `marks` holds a product
 * row's store mark the same way. `brand` is our own mark in the corner (decision VS3), its words
 * from `core/brand/mark.ts` and so from the product's name in config alone. `tones` holds each
 * row's pastel (CD6), from its picture; a row without one takes a tone from its name.
 */
export function optionsCardHtml(
  model: CardModel,
  pictures: ReadonlyMap<number, string> = new Map(),
  marks: ReadonlyMap<number, string> = new Map(),
  brand?: VisualMark,
  tones: ReadonlyMap<number, CardTone> = new Map()
): string {
  const photo =
    model.kind === "product" || model.kind === "stay" || model.kind === "place";
  const rows = model.rows.map((row) =>
    [
      `<div class="row${row.picked ? " picked" : ""}" style="${rowStyle(toneOfRow(row, tones))}">`,
      `<div class="num">${String(row.number)}</div>`,
      visual(row, pictures.get(row.number), photo),
      model.kind === "flight"
        ? flightMiddle(row)
        : listMiddle(row, marks.get(row.number)),
      priceBlock(row),
      `</div>`,
    ].join("")
  );
  const footer = [
    ...(model.pickLine
      ? [`<div class="pickline">${escapeHtml(model.pickLine)}</div>`]
      : []),
    ...(model.footer.length > 0
      ? [`<div class="fine">${model.footer.map(escapeHtml).join(" · ")}</div>`]
      : []),
    ...(brand === undefined ? [] : [brandHtml(brand)]),
  ];
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${cardPolicy}">`,
    `<style>${cardCss}</style></head><body>`,
    '<div id="card">',
    `<header><h1>${escapeHtml(model.heading)}</h1>${model.subheading === undefined ? "" : `<div class="sub">${escapeHtml(model.subheading)}</div>`}${model.checked === undefined ? "" : `<div class="checked"><span class="chip ok">${escapeHtml(model.checked)}</span></div>`}</header>`,
    ...rows,
    footer.length === 0 ? "" : `<footer>${footer.join("")}</footer>`,
    "</div></body></html>",
  ].join("");
}
