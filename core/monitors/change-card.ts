/**
 * A page watch's before-and-after card (decision XH4; WS-28): the site, what the changed line said
 * before, struck through, and what it says now, under our mark. It goes with the alert, so they see
 * the change without opening the page. Only words a judge already cleaned (`shownWords`: no link,
 * address or long number) reach it, every one escaped, in our own font, drawn by our own Chromium
 * with scripts off and nothing fetched (CT3), as every card of ours is. Pure.
 */
import type { VisualMark } from "../brand/mark";
import {
  brandHtml,
  cardFontStack,
  cardPolicy,
  escapeHtml,
} from "../cards/look";
import type { MonitorHit } from "./check";
import type { MonitorTarget } from "./model";
import { siteOf } from "./words";

/** CSS pixels, drawn at twice this. Its height follows its words, up to `maxHeight`. */
export const changeCardSize = { width: 560, maxHeight: 900, scale: 2 } as const;

/** What the card shows, all of it already cleaned. */
export interface ChangeCardWords {
  /** The site, as the alert names it ("pricing.example"). */
  readonly site: string;
  /** The line as it was; undefined for a line that is new. */
  readonly before?: string | undefined;
  /** The line as it is; undefined for a line that is gone. */
  readonly after?: string | undefined;
  /** The card's own labels, from the copy: "Before", "Now", "New", "Gone". */
  readonly labels: {
    readonly before: string;
    readonly now: string;
  };
}

function changeCardCss() {
  return `*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#fbfaf7}
body{font-family:${cardFontStack};color:#1d1c1a;-webkit-font-smoothing:antialiased}
#card{position:relative;width:${String(changeCardSize.width)}px;background:#fbfaf7;padding:26px 28px 22px}
#card::before{content:"";position:absolute;left:0;top:0;bottom:0;width:8px;background:#2a5bd7}
.site{font-size:16px;font-weight:600;color:#6b675f;letter-spacing:.01em}
.row{margin-top:16px;border-radius:14px;padding:14px 16px}
.row b{display:block;font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
.row p{margin-top:6px;font-size:22px;line-height:1.3;font-weight:560;overflow-wrap:anywhere}
.was{background:#fbeceb;color:#8a2f25}
.was p{text-decoration:line-through;text-decoration-thickness:2px}
.now{background:#e8f4ec;color:#1d5b34}
.foot{margin-top:20px;border-top:1px solid #e6e2da;padding-top:12px}
.brand{display:flex;align-items:center;gap:8px;font-size:14px;line-height:1;color:#6b675f}
.brand b{font-weight:700;color:#1d1c1a}
.brand i{width:9px;height:9px;border-radius:5px;background:#2a5bd7;display:inline-block}
`;
}

/** One side of the change, or nothing where it has no words. */
function changeRow(
  kind: "was" | "now",
  label: string,
  text: string | undefined
) {
  return text === undefined || text === ""
    ? ""
    : `<div class="row ${kind}"><b>${escapeHtml(label)}</b><p>${escapeHtml(text)}</p></div>`;
}

/** The card as HTML for our own Chromium to draw at `changeCardSize`. */
export function changeCardHtml(words: ChangeCardWords, brand: VisualMark) {
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${cardPolicy}">`,
    `<style>${changeCardCss()}</style></head><body>`,
    '<div id="card" class="change-card">',
    `<p class="site">${escapeHtml(words.site)}</p>`,
    changeRow("was", words.labels.before, words.before),
    changeRow("now", words.labels.now, words.after),
    `<div class="foot">${brandHtml(brand)}</div>`,
    "</div></body></html>",
  ].join("");
}

/** The card's words, for its caption and for a reader that cannot see the picture (N26). */
export function changeCardText(words: ChangeCardWords) {
  return [
    words.site,
    words.before === undefined || words.before === ""
      ? undefined
      : `${words.labels.before}: ${words.before}`,
    words.after === undefined || words.after === ""
      ? undefined
      : `${words.labels.now}: ${words.after}`,
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}

/**
 * The card a page watch's alert goes with: a change that held, with words on one side or both.
 * None for a phrase showing up or going, which its alert's words say whole.
 */
export function changeCardOf(hit: MonitorHit, target: MonitorTarget) {
  if (hit.kind !== "page" || hit.how !== "changed" || target.kind !== "page")
    return undefined;
  if (hit.before === undefined && hit.after === undefined) return undefined;
  return { site: siteOf(target.url), before: hit.before, after: hit.after };
}
