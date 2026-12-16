/**
 * The phone page for the live view (plan 3.8): one inline HTML, CSS and JS document, nothing
 * loaded from anywhere else, its words from config copy. On Telegram it speaks to the app through
 * the raw `postEvent` bridge, not telegram.org's script. Served for the inert GET of a link and for
 * a reload of an open view; it reads nothing and spends nothing until its own button or, inside
 * Telegram's app, its signed `initData`, is posted back to the same origin.
 *
 * Written from the plan's description, not ported: Steel's canvas drawing (P12) and Kernel's
 * phone keyboard code (P14) were read for what they handle, and none of their code is here. See
 * decision BWC1 for what this simpler page leaves out (autocorrect diffing, the Android 229 fix).
 */
import type { ControlPlane } from "@core/control-plane/types";
import { fillName } from "@core/turn/entry";
import { viewerScript } from "./script";
import { viewerStyle } from "./style";

export interface ViewerWords {
  readonly title: string;
  readonly open: string;
  readonly chip: string;
  readonly done: string;
  readonly stop: string;
  readonly mine: string;
  readonly back: string;
  readonly moreTime: string;
  readonly through: string;
  readonly keep: string;
  readonly openSite: string;
  readonly gone: string;
  readonly moveHere: string;
  readonly otherDevice: string;
  readonly relink: string;
  readonly ended: string;
  readonly reconnecting: string;
  readonly watching: string;
  readonly watchChip: string;
  readonly takeOver: string;
  readonly taken: string;
  readonly noTakeOver: string;
  readonly paused: string;
  readonly chooseFile: string;
}

/**
 * The page's words from config copy, with `{{name}}` filled from `product.name` (decision VS3), so
 * the chip, the buttons and the words the page's script shows carry today's name after a rename.
 */
export function viewerWords(
  plane: Pick<ControlPlane, "product" | "copy">
): ViewerWords {
  const words = plane.copy.liveView.page;
  const named = (text: string) => fillName(plane, text);
  return {
    title: named(words.title),
    open: named(words.open),
    chip: named(words.chip),
    done: named(words.done),
    stop: named(words.stop),
    mine: named(words.mine),
    back: named(words.back),
    moreTime: named(words.moreTime),
    through: named(words.through),
    keep: named(words.keep),
    openSite: named(words.openSite),
    gone: named(words.gone),
    moveHere: named(words.moveHere),
    otherDevice: named(words.otherDevice),
    relink: named(words.relink),
    ended: named(words.ended),
    reconnecting: named(words.reconnecting),
    watching: named(words.watching),
    watchChip: named(words.watchChip),
    takeOver: named(words.takeOver),
    taken: named(words.taken),
    noTakeOver: named(words.noTakeOver),
    paused: named(words.paused),
    chooseFile: named(words.chooseFile),
  };
}

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** JSON that is safe inside a script element. */
function scriptJson(value: ViewerWords) {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function viewerPage(input: {
  readonly words: ViewerWords;
  readonly nonce: string;
}) {
  const { words, nonce } = input;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<title>${escaped(words.title)}</title>
<style nonce="${nonce}">${viewerStyle}</style>
</head>
<body>
<header id="bar"><span id="lock" aria-hidden="true">&#128274;</span><span id="host"></span><span id="chip">${escaped(words.chip)}</span><svg id="ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" class="track"/><circle id="ringleft" cx="18" cy="18" r="15" class="left"/></svg></header>
<main id="stage"><canvas id="screen" aria-label="${escaped(words.title)}"></canvas><input id="proxy" autocomplete="off" autocapitalize="off" spellcheck="false" aria-hidden="true"></main>
<section id="gate"><h1>${escaped(words.title)}</h1><button id="openbtn" class="primary">${escaped(words.open)}</button><p id="gatemsg" role="status"></p><button id="relinkbtn" class="secondary" hidden>${escaped(words.relink)}</button></section>
<div id="notice" role="status" hidden></div>
<div id="net" role="status" aria-live="polite" hidden></div>
<footer id="actions" hidden><button id="takebtn" class="primary" hidden>${escaped(words.takeOver)}</button><button id="filebtn" class="primary" hidden>${escaped(words.chooseFile)}</button><input id="filepick" type="file" hidden><button id="done" class="primary">${escaped(words.done)}</button><button id="stop" class="secondary">${escaped(words.stop)}</button><button id="more" class="secondary" aria-haspopup="menu">&hellip;</button>
<div id="menu" role="menu" hidden><button data-act="mine">${escaped(words.mine)}</button><button data-act="back">${escaped(words.back)}</button><button data-act="more_time">${escaped(words.moreTime)}</button><a id="sitelink" rel="noreferrer noopener" target="_blank">${escaped(words.openSite)}</a><label id="keeprow" hidden><input type="checkbox" id="keep"> ${escaped(words.keep)}</label></div></footer>
<script nonce="${nonce}">window.__live=${scriptJson(words)};</script>
<script nonce="${nonce}">${viewerScript}</script>
</body>
</html>`;
}
