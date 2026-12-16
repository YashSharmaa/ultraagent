/**
 * A stored page as HTML (wave 4, A; decisions HP1 to HP9). One fixed template: every word escaped,
 * every picture a `data:` address of bytes we drew, every link out opened with nothing sent about
 * this page, and the one script the page's policy allows by its hash. The owner sees who it was
 * made for and the share box; a shared copy shows neither their name nor a way to share it on, and
 * says when it stops opening. Pure.
 */
import { withoutAddresses } from "./card";
import { chartHtml } from "./chart";
import { escaped, escapedLines, linkOut, siteName, webAddress } from "./html";
import { icon } from "./icons";
import type { PageKind, PagePicture, StoredBlock, StoredPage } from "./model";
import { pictureUriPattern } from "./model";
import { frameOrigin, pageScript } from "./script";
import { brandCss, pageCss } from "./style";

/** Every word a page says of its own, from the control plane's copy. */
export interface PageCopy {
  readonly kinds: Readonly<Record<PageKind, string>>;
  readonly checked: string;
  readonly madeFor: string;
  readonly contents: string;
  readonly sources: string;
  readonly pick: string;
  readonly myPick: string;
  readonly photoFrom: string;
  readonly visit: string;
  readonly ownerPrivate: string;
  readonly share: string;
  readonly shareAsk: string;
  readonly shareAskContacts: string;
  readonly makeLink: string;
  readonly cancel: string;
  readonly send: string;
  readonly copy: string;
  readonly stopSharing: string;
  readonly shareActive: string;
  readonly copied: string;
  readonly failed: string;
  readonly stopped: string;
  readonly sharedNote: string;
  readonly copyLink: string;
  /** The product's name, which a link preview shows as the site's (decision VS3). */
  readonly siteName: string;
  /**
   * Where a contact block's map and WhatsApp order point, from the control plane's
   * `hostedPages.contactLinks` (HX186): a host is named there and never here. Without them a
   * contact block shows its address and no link.
   */
  readonly contactLinks?:
    | { readonly map: string; readonly whatsapp: string }
    | undefined;
}

export interface PageView {
  readonly mode: "owner" | "shared";
  /** On the owner's page: a share link is out now. */
  readonly shared?: boolean | undefined;
  readonly copy: PageCopy;
  /**
   * The page's own card picture where a phone or a preview fetcher can reach it (decision PR1):
   * the absolute address of `/files/<token>/card.png` for the token this view was opened by, so a
   * shared copy's preview never names the owner's link. Left out where there is no such address.
   */
  readonly card?: { readonly url: string } | undefined;
  /**
   * Whether the owner may make a share link here. Not for a copy of their memory page, which is
   * theirs alone (decision PR10): it shows the private note and no way to share.
   */
  readonly shareable?: boolean | undefined;
  /**
   * The channel apps that may frame the page (`appFrameOrigins`, PR3), as the policy it is served
   * under names them. The page script tells the first of them it is ready, and nobody else.
   */
  readonly frames?: readonly string[] | undefined;
  /** A team kit the page is drawn in (field round 2, B9; TMK7), its colours checked in `brandCss`. */
  readonly brand?: Parameters<typeof brandCss>[0] | undefined;
}

/**
 * The page's icon (PR1): our mark, as `app/icon.svg` draws it, drawn at 64 px and inline so the
 * page loads nothing. A PNG, since an inline SVG would have to name its namespace's address.
 */
const pageIcon =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAACZ0lEQVR42u2arY8CMRDF+RcQl6BwmEOQ4FA4FI7gcTiSS3CYw+FQOBQOh1qHQ+FQOBwKh8LN8TbZy+VyR7dl2s6SeUkVXbb99WNnXlsqBVS5XO7fCxlKv/SqUgAKQAEoAAWgAIQDuDfg7V7efZRGo/HRarXoUUEdX+9H3/IA+MwxSk5lMBiQSajj6/3omwJQAApAASgABaAAFEAUAJ1OhzabzcOCOi8HoFqt0mg0ovF4bKyLOsPhMH2m8ADq9Totl0u63W7p9MYIm55BHeh6vdJisUj/o3AAKpUKzWaz745nsgGQCSAmk0lxAGDEDofDnxucC4BMu92OarWabABIZy+Xy787/DMAoOPxSM1mUyYAU+c5AECn0+mZmeAHAHZsNMwkDgAQlhj2GTEA8jSaEwCEL4QIAL1ej/KKEwCEZRcdADamWADwZYgKwGb0fQBwmAW8AGwb6wOA5V7ABwC78O9ILwaA8/kcB0C32yVb+QAAWQRHfAAQn0sBYOEh8AFAlicFABKv4ABcGqoAFMALAZjP52IAWBgmfADg8UkBgIg0OIB2uy0GgIU/wBsKmwyQEADgDUTLBWxjAR8AptNpPADIxGICQC5iaY/x+wE2DeYGgBkY3RBBIpI3K+QEgPMCB3PUjyeIQCS0cHwmyhbfbrfBOr9areSdC8AgsfEHXQXQjpa4/5MhrEmfMyFJkmc6H+ZsEA108QpMnzuLhEfG8TgsM44lsd/v07C7sBckYFehEy5r3cN1mXhXZBAv4PbHer1OZ8bP2AHfdMT0+A11GI7BZd4RElAUgAJQAApAASgABaAAFECmL1CtnyCfy2DfAAAAAElFTkSuQmCC";

/** The origin the page script may post to inside a channel's app: one the policy also names. */
function frameAttribute(view: PageView) {
  const origin = view.frames?.find((one) => frameOrigin.test(one));
  return origin === undefined ? "" : ` data-frame="${escaped(origin)}"`;
}

/** The large card a link preview draws for the page, from its own picture (PR1). */
function previewTags(page: StoredPage, view: PageView) {
  if (view.card === undefined) {
    return '<meta name="twitter:card" content="summary">';
  }
  const url = escaped(view.card.url);
  const alt = escaped(
    `${view.copy.kinds[page.kind]}: ${page.title}`.slice(0, 420)
  );
  return [
    `<meta property="og:image" content="${url}">`,
    '<meta property="og:image:type" content="image/png">',
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    `<meta property="og:image:alt" content="${alt}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:image" content="${url}">`,
    `<meta name="twitter:image:alt" content="${alt}">`,
  ].join("");
}

/**
 * One screen of a page drawn as a picture, for a chat with no address a phone can open (decision
 * LK2): `top` CSS pixels down the page and at most `height` tall, at a phone's width.
 */
interface PageWindow {
  readonly top: number;
  readonly height: number;
}

/**
 * A day as a person reads it, such as "Nov 8, 2026", on the clock of the conversation the page was
 * made in (OS-5). A page with no zone, or one no clock knows, reads as UTC, as pages kept before did.
 */
export function pageDayIn(at: number, zone: string | undefined) {
  const dayParts = { month: "short", day: "numeric", year: "numeric" } as const;
  try {
    return new Intl.DateTimeFormat("en-US", {
      ...dayParts,
      timeZone: zone ?? "UTC",
    }).format(new Date(at));
  } catch {
    // A zone no clock knows falls back to the page's own UTC day.
    return new Intl.DateTimeFormat("en-US", {
      ...dayParts,
      timeZone: "UTC",
    }).format(new Date(at));
  }
}

function fill(text: string, values: Readonly<Record<string, string>>) {
  return Object.entries(values).reduce(
    (out, [key, value]) => out.replaceAll(`{{${key}}}`, value),
    text
  );
}

function img(picture: PagePicture | undefined, alt: string, extra = "") {
  if (!picture || !pictureUriPattern.test(picture.uri)) return "";
  return `<img src="${picture.uri}" alt="${escaped(alt)}" loading="lazy" decoding="async"${extra}>`;
}

/** Where a picture came from, as its site's name, or the mark of a generated one. */
function pictureSource(picture: PagePicture, copy: PageCopy) {
  if (picture.caption !== undefined) return escaped(picture.caption);
  if (picture.from !== undefined) {
    return escaped(fill(copy.photoFrom, { site: picture.from }));
  }
  return "";
}

/** "View on store.com", from the link code read off the page itself. */
function visitLink(link: string | undefined, copy: PageCopy) {
  const parsed = webAddress(link);
  if (!parsed) return "";
  return `<a href="${escaped(parsed.href)}" rel="noopener noreferrer nofollow" target="_blank">${escaped(fill(copy.visit, { site: siteName(parsed) }))} ${icon("out")}</a>`;
}

function initials(text: string) {
  const letters = text
    .split(/\s+/u)
    .filter((word) => /^\p{L}/u.test(word))
    .slice(0, 2)
    .map((word) =>
      String.fromCodePoint(word.codePointAt(0) ?? 0x2022).toUpperCase()
    )
    .join("");
  return letters === "" ? "•" : letters;
}

/** A number in a cell, so it can be compared and lined up. Undefined for words. */
function numberIn(value: string | number | null) {
  if (value === null) return undefined;
  const match = /-?\d[\d,]*(?:\.\d+)?/u.exec(String(value));
  if (!match) return undefined;
  const parsed = Number(match[0].replaceAll(",", ""));
  return Number.isFinite(parsed) ? parsed : undefined;
}

const numericCell = /^[-+]?[$€£₹¥]?\s?\d[\d,.]*\s?%?$/u;

/** A stored cell is already words: `assemblePage` wrote each number out as a person reads it. */
function cellHtml(value: string | number | null, className = "") {
  const text = value === null ? "–" : String(value);
  const numeric = numericCell.test(text);
  const classes = [numeric ? "num" : "", className].filter(Boolean).join(" ");
  return `<td${classes ? ` class="${classes}"` : ""}>${escaped(text)}</td>`;
}

function tableHtml(block: Extract<StoredBlock, { type: "table" }>) {
  // A column of figures lines up on the right, its heading with it.
  const figures = block.columns.map((_, at) => {
    const cells = block.rows
      .map((row) => row[at] ?? null)
      .filter((value) => value !== null);
    return (
      cells.length > 0 &&
      cells.every((value) => numericCell.test(String(value)))
    );
  });
  const head = block.columns
    .map(
      (column, at) =>
        `<th scope="col"${figures[at] === true ? ' class="num"' : ""}>${escaped(column)}</th>`
    )
    .join("");
  const rows = block.rows
    .map(
      (row, at) =>
        `<tr${at === block.highlight ? ' class="hl"' : ""}>${row.map((value) => cellHtml(value)).join("")}</tr>`
    )
    .join("");
  return `<div class="scroll" role="region" tabindex="0"${block.caption ? ` aria-label="${escaped(block.caption)}"` : ""}><table>${block.caption ? `<caption>${escaped(block.caption)}</caption>` : ""}<thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** Which option is best on a row, worked out in code from its numbers. Undefined on a tie or words. */
export function bestOf(
  values: readonly (string | number | null)[],
  better: "higher" | "lower" | undefined
) {
  if (better === undefined) return undefined;
  const numbers = values.map(numberIn);
  if (numbers.filter((value) => value !== undefined).length < 2) {
    return undefined;
  }
  const known = numbers.filter((value): value is number => value !== undefined);
  const top = better === "higher" ? Math.max(...known) : Math.min(...known);
  // A tie for the best marks nothing: neither is better.
  return known.filter((value) => value === top).length === 1
    ? numbers.indexOf(top)
    : undefined;
}

function comparisonHtml(
  block: Extract<StoredBlock, { type: "comparison" }>,
  copy: PageCopy
) {
  const head = block.options
    .map((option, at) => {
      const picked = at === block.pick;
      const parts = [
        img(option.picture, option.name),
        picked
          ? `<span class="chip">${icon("pick")} ${escaped(copy.myPick)}</span>`
          : "",
        `<span>${escaped(option.name)}</span>`,
        option.facts?.price
          ? `<small>${escaped(option.facts.price)}</small>`
          : "",
        option.note ? `<small>${escaped(option.note)}</small>` : "",
        option.facts?.link
          ? `<small>${visitLink(option.facts.link, copy)}</small>`
          : "",
      ].join("");
      return `<th scope="col"${picked ? ' class="picked"' : ""}><div class="opt">${parts}</div></th>`;
    })
    .join("");
  const rows = block.rows
    .map((row) => {
      const best = bestOf(row.values, row.better);
      return `<tr><th scope="row">${escaped(row.label)}</th>${row.values
        .map((value, at) =>
          cellHtml(
            value,
            [at === best ? "best" : "", at === block.pick ? "picked" : ""]
              .filter(Boolean)
              .join(" ")
          )
        )
        .join("")}</tr>`;
    })
    .join("");
  return `<div class="compare"><div class="scroll" role="region" tabindex="0" style="--n:${String(block.options.length)}"${block.caption ? ` aria-label="${escaped(block.caption)}"` : ""}><table>${block.caption ? `<caption>${escaped(block.caption)}</caption>` : ""}<thead><tr><th scope="col"></th>${head}</tr></thead><tbody>${rows}</tbody></table></div></div>`;
}

function cardsHtml(
  block: Extract<StoredBlock, { type: "cards" }>,
  copy: PageCopy
) {
  const cards = block.cards
    .map((card) => {
      const badge = card.badge
        ? `<span class="chip">${escaped(card.badge)}</span>`
        : "";
      const visual = card.picture
        ? `<div class="photo">${img(card.picture, card.title)}${badge}</div>`
        : `<div class="noimg" aria-hidden="true">${escaped(initials(card.title))}</div>${badge ? `<div class="body" style="padding-bottom:0">${badge}</div>` : ""}`;
      // A price code read off the store's own page wins over a price the model wrote.
      const price = card.facts?.price ?? card.price;
      const where = [card.facts?.store, card.facts?.rating]
        .filter((part): part is string => part !== undefined)
        .join(" · ");
      return `<article class="card">${visual}<div class="body"><h3>${escaped(card.title)}</h3>${price ? `<div class="price">${escaped(price)}</div>` : ""}${where ? `<div class="where">${escaped(where)}</div>` : ""}${card.why ? `<p class="why">${escaped(card.why)}</p>` : ""}${card.details && card.details.length > 0 ? `<ul>${card.details.map((detail) => `<li>${escaped(detail)}</li>`).join("")}</ul>` : ""}${card.facts?.link ? `<div class="go">${visitLink(card.facts.link, copy)}</div>` : ""}</div></article>`;
    })
    .join("");
  return `<div class="cards">${cards}</div>`;
}

function blockHtml(block: StoredBlock, copy: PageCopy): string {
  switch (block.type) {
    case "text":
      return `<p>${escapedLines(block.text)}</p>`;
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      return `<${tag}>${block.items.map((item) => `<li>${escaped(item)}</li>`).join("")}</${tag}>`;
    }
    case "table":
      return tableHtml(block);
    case "comparison":
      return comparisonHtml(block, copy);
    case "cards":
      return cardsHtml(block, copy);
    case "chart":
      return chartHtml(block);
    case "callout":
      return `<aside class="callout ${block.tone}">${icon(block.tone)}<div>${block.title ? `<b>${escaped(block.title)}</b>` : ""}<p>${escapedLines(block.text)}</p></div></aside>`;
    case "pick": {
      const photo = img(block.picture, block.title);
      const where = block.facts?.price ?? "";
      return `<aside class="pick${photo ? " with-photo" : ""}">${photo}<div><p class="label">${icon("pick")} ${escaped(copy.pick)}</p><h3>${escaped(block.title)}</h3><p>${escapedLines(block.text)}</p>${where ? `<p><b>${escaped(where)}</b></p>` : ""}${block.facts?.link ? `<p class="go">${visitLink(block.facts.link, copy)}</p>` : ""}</div></aside>`;
    }
    case "image": {
      const source = pictureSource(block.picture, copy);
      const caption = [block.caption ? escaped(block.caption) : "", source]
        .filter(Boolean)
        .join(" · ");
      return `<figure class="photo">${img(block.picture, block.caption ?? "")}${caption ? `<figcaption>${caption}</figcaption>` : ""}</figure>`;
    }
    case "stats":
      return `<div class="stats">${block.items
        .map(
          (item) =>
            `<div class="stat"><div class="v">${escaped(item.value)}</div><div class="l">${escaped(item.label)}</div>${item.note ? `<div class="n">${escaped(item.note)}</div>` : ""}</div>`
        )
        .join("")}</div>`;
    case "steps":
      return `<ol class="steps">${block.items
        .map(
          (item) =>
            `<li>${item.when ? `<span class="when">${escaped(item.when)}</span>` : ""}<b>${escaped(item.title)}</b>${item.text ? `<p>${escapedLines(item.text)}</p>` : ""}</li>`
        )
        .join("")}</ol>`;
    case "contact":
      return contactHtml(block, copy.contactLinks);
    default:
      return "";
  }
}

/**
 * A map's address and WhatsApp's own order address, built here from the block's data and the
 * control plane's addresses alone: the place's address as `q`, and the number's digits with the
 * message as `text`.
 */
function contactLinks(
  block: Extract<StoredBlock, { type: "contact" }>,
  bases: PageCopy["contactLinks"]
) {
  return {
    map:
      block.map === undefined || bases === undefined
        ? undefined
        : `${bases.map}${bases.map.includes("?") ? "&" : "?"}q=${encodeURIComponent(block.map.address)}`,
    whatsapp:
      block.whatsapp === undefined || bases === undefined
        ? undefined
        : `${bases.whatsapp}${block.whatsapp.number.replaceAll(/\D/gu, "")}?text=${encodeURIComponent(block.whatsapp.message)}`,
  };
}

function contactHtml(
  block: Extract<StoredBlock, { type: "contact" }>,
  bases: PageCopy["contactLinks"]
) {
  const links = contactLinks(block, bases);
  const hours =
    block.hours === undefined || block.hours.length === 0
      ? ""
      : `<ul class="hours">${block.hours.map((line) => `<li>${escaped(line)}</li>`).join("")}</ul>`;
  const map =
    block.map === undefined || links.map === undefined
      ? ""
      : `<p>${escaped(block.map.address)}</p><p class="go">${linkOut(links.map, block.map.label)}</p>`;
  const order =
    block.whatsapp === undefined || links.whatsapp === undefined
      ? ""
      : `<p class="go">${linkOut(links.whatsapp, block.whatsapp.label)}</p>`;
  return `<aside class="contact">${hours}${map}${order}</aside>`;
}

const kindIcon = {
  research: "research",
  comparison: "comparison",
  plan: "plan",
  guide: "guide",
  report: "report",
} as const;

function shareBox(page: StoredPage, view: PageView) {
  const { copy } = view;
  const until = pageDayIn(page.until, page.zone);
  if (view.mode === "shared") {
    return `<section class="share" id="sharebox" data-copied="${escaped(copy.copied)}" data-failed="${escaped(copy.failed)}" data-stopped="${escaped(copy.stopped)}"><p>${escaped(fill(copy.sharedNote, { until }))}</p><div class="actions"><button id="copylink" type="button">${icon("share")} ${escaped(copy.copyLink)}</button></div><p id="sharenote" role="status"></p></section>`;
  }
  if (view.shareable === false) {
    return `<section class="share" id="sharebox" data-copied="${escaped(copy.copied)}" data-failed="${escaped(copy.failed)}" data-stopped="${escaped(copy.stopped)}"><p class="private">${icon("lock")}<span>${escaped(fill(copy.ownerPrivate, { until }))}</span></p></section>`;
  }
  const ask = page.keepsContacts
    ? `${fill(copy.shareAsk, { until })} ${copy.shareAskContacts}`
    : fill(copy.shareAsk, { until });
  return `<section class="share" id="sharebox" data-copied="${escaped(copy.copied)}" data-failed="${escaped(copy.failed)}" data-stopped="${escaped(copy.stopped)}">
<p class="private">${icon("lock")}<span>${escaped(fill(copy.ownerPrivate, { until }))}</span></p>
<p id="sharestate"${view.shared ? "" : " hidden"}>${escaped(copy.shareActive)}</p>
<div class="actions"><button id="share" type="button" class="primary">${icon("share")} ${escaped(copy.share)}</button><button id="stopshare" type="button"${view.shared ? "" : " hidden"}>${escaped(copy.stopSharing)}</button></div>
<div id="shareask" hidden><p>${escaped(ask)}</p><div class="actions"><button id="sharemake" type="button" class="primary">${escaped(copy.makeLink)}</button><button id="sharecancel" type="button">${escaped(copy.cancel)}</button></div></div>
<div id="sharedone" hidden><input id="sharelink" type="text" readonly aria-label="${escaped(copy.share)}"><div class="actions"><button id="sharesend" type="button" class="primary">${escaped(copy.send)}</button><button id="sharecopy" type="button">${escaped(copy.copy)}</button></div></div>
<p id="sharenote" role="status"></p></section>`;
}

export function pageHtml(page: StoredPage, view: PageView) {
  const { copy } = view;
  const owner = view.mode === "owner";
  const day = pageDayIn(page.checkedAt, page.zone);
  // What kind of page and when it was checked, as a plain line under the title (DLT10).
  const kindLine = `<p class="meta">${icon(kindIcon[page.kind])}${escaped(copy.kinds[page.kind])} · ${escaped(fill(copy.checked, { date: day }))}</p>`;
  const madeFor =
    owner && page.madeFor
      ? `<p class="meta">${escaped(fill(copy.madeFor, { name: page.madeFor }))}</p>`
      : "";
  const hero = page.hero
    ? `<figure class="hero-art">${img(page.hero, "")}${page.hero.caption ? `<figcaption>${escaped(page.hero.caption)}</figcaption>` : ""}</figure>`
    : "";
  const parts = page.sections.filter((section) => section.blocks.length > 0);
  const toc =
    parts.length >= 3
      ? `<nav class="toc" aria-label="${escaped(copy.contents)}"><p>${escaped(copy.contents)}</p><ol>${parts
          .map(
            (section, at) =>
              `<li><a href="#part-${String(at + 1)}">${escaped(section.heading)}</a></li>`
          )
          .join("")}</ol></nav>`
      : "";
  const body = parts
    .map(
      (section, at) =>
        `<section class="part" id="part-${String(at + 1)}"><h2>${escaped(section.heading)}</h2>${section.blocks.map((block) => blockHtml(block, copy)).join("")}</section>`
    )
    .join("");
  const sources =
    page.sources.length === 0
      ? ""
      : `<section class="part sources"><h2>${escaped(copy.sources)}</h2><ol>${page.sources
          .map((source) => {
            const parsed = webAddress(source.url);
            const host = parsed ? siteName(parsed) : source.url;
            return `<li>${linkOut(source.url, source.title ?? host)}${source.title ? ` <span class="host">${escaped(host)}</span>` : ""}</li>`;
          })
          .join("")}</ol></section>`;
  const description = page.summary ?? fill(copy.checked, { date: day });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light dark"><link rel="icon" type="image/png" href="${pageIcon}">
<title>${escaped(page.title)}</title><meta property="og:title" content="${escaped(page.title)}"><meta property="og:description" content="${escaped(description.slice(0, 200))}"><meta property="og:type" content="article"><meta property="og:site_name" content="${escaped(copy.siteName)}"><meta name="twitter:title" content="${escaped(page.title)}">${previewTags(page, view)}
<style>${pageCss}${view.brand ? brandCss(view.brand) : ""}</style></head><body class="view-${view.mode}"${frameAttribute(view)}>
<header class="hero"><div class="wrap"><h1>${escaped(page.title)}</h1>${kindLine}${madeFor}${page.summary ? `<p class="lead">${escapedLines(page.summary)}</p>` : ""}${hero}${toc}</div></header>
<main class="wrap">${body}${sources}</main>
<footer class="end wrap">${shareBox(page, view)}<p class="madeby">${escaped(page.madeBy)}</p></footer>
<script>${pageScript}</script></body></html>`;
}

/**
 * One piece of a page as it goes into a picture, never cut across two (decision PR2): the top of
 * the page, a section's heading with its first block, a block, a few items of a long list, a few
 * rows of a long table, one card. Each is its own box with nothing collapsing across its edges,
 * so the pieces of a picture stack to exactly their heights added up, and a caller that drew each
 * alone knows where every picture can end.
 */
export interface PagePictureUnit {
  readonly html: string;
  /** Its words, plain, for the picture's caption: what a screen reader says (N26). */
  readonly words: string;
  /**
   * The heading it stands under: the page's title at the top, its section's heading, or none. A
   * picture's one-line caption, where the channel draws the picture itself (E8).
   */
  readonly heading?: string | undefined;
}

/** How many items, rows or steps go in one piece, so a long block can end a picture too. */
const piecesOf = { listItems: 6, tableRows: 8, steps: 4 } as const;

/**
 * The most a picture's caption holds, in characters: under Telegram's 1,024 with room to spare.
 * A piece's words and a picture's words stay within it, so no caption is ever cut (F15): a long
 * block is cut into more pieces and a picture takes fewer, rather than a fact left off.
 */
export const pageCaptionMost = 900;

/** A piece's own words at most, with room for its section's heading (200) on the same caption. */
const pieceWordsMost = pageCaptionMost - 201;

/**
 * Items a few at a time, and fewer where their words would not fit one caption: at most `size`
 * a piece, at least one, each piece's words (`wordsOf`) within `pieceWordsMost` where one item's
 * own do.
 */
function chunked<T>(
  items: readonly T[],
  size: number,
  wordsOf: (part: T[]) => string = () => ""
) {
  const out: T[][] = [];
  let current: T[] = [];
  for (const item of items) {
    const next = [...current, item];
    if (
      current.length > 0 &&
      (next.length > size || wordsOf(next).length > pieceWordsMost)
    ) {
      out.push(current);
      current = [item];
    } else {
      current = next;
    }
  }
  if (current.length > 0) out.push(current);
  return out;
}

/**
 * Words too long for one caption, cut where a paragraph ends, else a sentence, else a word, so
 * each part fits (F15). Words that fit come back whole.
 */
export function captionParts(text: string, most = pageCaptionMost) {
  if (text.length <= most) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > most) {
    const window = rest.slice(0, most + 1);
    const at = [
      window.lastIndexOf("\n\n"),
      window.lastIndexOf("\n"),
      Math.max(
        window.lastIndexOf(". "),
        window.lastIndexOf("! "),
        window.lastIndexOf("? ")
      ) + 1,
      window.lastIndexOf(" "),
    ].find((cut) => cut > most / 3);
    const cut = at ?? most;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest !== "") parts.push(rest);
  return parts;
}

const plainCell = (value: string | number | null) =>
  value === null ? "–" : String(value);

/** A block's words as a reader hears them, one fact a line. */
function blockWords(block: StoredBlock, copy: PageCopy): string {
  switch (block.type) {
    case "text":
      return block.text;
    case "list":
      return block.items.map((item) => `• ${item}`).join("\n");
    case "table":
      return [
        block.caption,
        block.columns.join(" · "),
        ...block.rows.map((row) => row.map(plainCell).join(" · ")),
      ]
        .filter((line) => line !== undefined)
        .join("\n");
    case "comparison":
      return [
        block.caption,
        block.options
          .map(
            (option, at) =>
              `${option.name}${option.facts?.price ? ` ${option.facts.price}` : ""}${at === block.pick ? ` (${copy.myPick})` : ""}`
          )
          .join(" · "),
        ...block.rows.map(
          (row) => `${row.label}: ${row.values.map(plainCell).join(" / ")}`
        ),
      ]
        .filter((line) => line !== undefined)
        .join("\n");
    case "cards":
      return block.cards
        .map((card) =>
          [
            card.title,
            card.facts?.price ?? card.price,
            card.facts?.store,
            card.facts?.rating,
            card.why,
          ]
            .filter((part) => part !== undefined && part !== "")
            .join(" · ")
        )
        .join("\n");
    case "chart":
      return [
        block.title,
        ...block.series.map(
          (series) =>
            `${block.series.length > 1 ? `${series.name}: ` : ""}${block.labels
              .map((label, at) => {
                const value = series.values[at];
                return `${label} ${value === null || value === undefined ? "–" : `${String(value)}${block.unit ?? ""}`}`;
              })
              .join(", ")}`
        ),
      ].join("\n");
    case "callout":
      return [block.title, block.text]
        .filter((part) => part !== undefined)
        .join(": ");
    case "pick":
      return [`${copy.pick}: ${block.title}`, block.facts?.price, block.text]
        .filter((part) => part !== undefined)
        .join(" · ");
    case "image":
      return block.caption ?? "";
    case "stats":
      return block.items
        .map((item) => `${item.value} ${item.label}`)
        .join(" · ");
    case "steps":
      return block.items
        .map((item) =>
          [item.when, item.title, item.text]
            .filter((part) => part !== undefined)
            .join(": ")
        )
        .join("\n");
    case "contact":
      return [...(block.hours ?? []), block.map?.address, block.whatsapp?.label]
        .filter((part) => part !== undefined)
        .join("\n");
    default:
      return "";
  }
}

/** Where each piece starts among the block's items, for numbering carried on. */
function starts(pieces: readonly (readonly unknown[])[]) {
  return pieces.map((_, at) =>
    pieces.slice(0, at).reduce((sum, each) => sum + each.length, 0)
  );
}

/**
 * A block as the pieces it may be cut between: a long list, table or set of steps a few at a
 * time, numbering carried on, and a table's heading row on every piece; one card a piece.
 */
function blockPieces(block: StoredBlock, copy: PageCopy) {
  const piece = (html: string, words: StoredBlock) => ({
    html,
    words: blockWords(words, copy),
  });
  switch (block.type) {
    case "text":
      // A paragraph too long for one caption is cut where a paragraph or sentence ends (F15).
      return captionParts(block.text, pieceWordsMost).map((text) =>
        piece(blockHtml({ ...block, text }, copy), { ...block, text })
      );
    case "list": {
      const pieces = chunked(block.items, piecesOf.listItems, (items) =>
        blockWords({ ...block, items }, copy)
      );
      const from = starts(pieces);
      return pieces.map((items, at) => {
        const part = { ...block, items };
        const html = blockHtml(part, copy);
        return piece(
          block.ordered && at > 0
            ? html.replace(
                "<ol>",
                `<ol start="${String((from[at] ?? 0) + 1)}">`
              )
            : html,
          part
        );
      });
    }
    case "table": {
      const pieces = chunked(block.rows, piecesOf.tableRows, (rows) =>
        blockWords({ ...block, rows }, copy)
      );
      const firsts = starts(pieces);
      return pieces.map((rows, at) => {
        const from = firsts[at] ?? 0;
        const highlight =
          block.highlight !== undefined &&
          block.highlight >= from &&
          block.highlight < from + rows.length
            ? block.highlight - from
            : undefined;
        const part = {
          ...block,
          rows,
          caption: at === 0 ? block.caption : undefined,
          highlight,
        };
        return piece(blockHtml(part, copy), part);
      });
    }
    case "steps": {
      const pieces = chunked(block.items, piecesOf.steps, (items) =>
        blockWords({ ...block, items }, copy)
      );
      const from = starts(pieces);
      return pieces.map((items, at) => {
        const part = { ...block, items };
        const html = blockHtml(part, copy);
        return piece(
          at === 0
            ? html
            : html.replace(
                '<ol class="steps">',
                `<ol class="steps" style="counter-reset:step ${String(from[at] ?? 0)}">`
              ),
          part
        );
      });
    }
    case "cards":
      return block.cards.map((card) => {
        const part = { ...block, cards: [card] };
        return piece(blockHtml(part, copy), part);
      });
    default:
      return [piece(blockHtml(block, copy), block)];
  }
}

/**
 * The page as the pieces its pictures are cut from, top to bottom (decision PR2): the shared
 * view's words, so no picture names who it was made for or carries the share box, and no
 * contents list, since nothing in a picture can be tapped.
 */
function pictureUnit(
  html: string,
  words: string,
  heading?: string
): PagePictureUnit {
  const unit: PagePictureUnit = {
    html: `<div class="unit wrap">${html}</div>`,
    words: withoutAddresses(words),
  };
  return heading === undefined
    ? unit
    : { ...unit, heading: withoutAddresses(heading) };
}

export function pagePictureUnits(
  page: StoredPage,
  copy: PageCopy
): readonly PagePictureUnit[] {
  const day = pageDayIn(page.checkedAt, page.zone);
  // What kind of page and when it was checked, as a plain line under the title (DLT10).
  const kindLine = `<p class="meta">${icon(kindIcon[page.kind])}${escaped(copy.kinds[page.kind])} · ${escaped(fill(copy.checked, { date: day }))}</p>`;
  const hero = page.hero
    ? `<figure class="hero-art">${img(page.hero, "")}${page.hero.caption ? `<figcaption>${escaped(page.hero.caption)}</figcaption>` : ""}</figure>`
    : "";
  // A summary too long for the top's caption goes on below it, a part a piece (F15).
  const [lead, ...leadRest] = page.summary
    ? captionParts(page.summary, pageCaptionMost - page.title.length - 1)
    : [];
  const units: PagePictureUnit[] = [
    pictureUnit(
      `<header class="hero"><h1>${escaped(page.title)}</h1>${kindLine}${lead ? `<p class="lead">${escapedLines(lead)}</p>` : ""}${hero}</header>`,
      [page.title, lead].filter(Boolean).join("\n"),
      page.title
    ),
    ...leadRest.map((part) =>
      pictureUnit(
        `<section class="part cont"><p class="lead">${escapedLines(part)}</p></section>`,
        part,
        page.title
      )
    ),
  ];
  for (const section of page.sections) {
    const pieces = section.blocks.flatMap((block) => blockPieces(block, copy));
    pieces.forEach((piece, at) => {
      units.push(
        at === 0
          ? pictureUnit(
              `<section class="part"><h2>${escaped(section.heading)}</h2>${piece.html}</section>`,
              [section.heading, piece.words].filter(Boolean).join("\n"),
              section.heading
            )
          : pictureUnit(
              `<section class="part cont">${piece.html}</section>`,
              piece.words,
              section.heading
            )
      );
    });
  }
  if (page.sources.length > 0) {
    const hosts = page.sources.slice(0, 8).map((source) => {
      const parsed = webAddress(source.url);
      return parsed ? siteName(parsed) : source.url;
    });
    units.push(
      pictureUnit(
        `<section class="part sources"><h2>${escaped(copy.sources)}</h2><ol>${hosts.map((host) => `<li>${escaped(host)}</li>`).join("")}</ol></section>`,
        `${copy.sources}: ${hosts.join(", ")}`,
        copy.sources
      )
    );
  }
  units.push(
    pictureUnit(
      `<footer class="end"><p class="madeby">${escaped(page.madeBy)}</p></footer>`,
      page.madeBy
    )
  );
  return units;
}

/** What a picture adds to the page's own look: pieces that stack exactly, at a phone's width. */
const pictureCss = `body{margin:0}
.unit{display:flow-root}
.unit section.part{margin:0;padding-top:22px}
.unit section.part.cont{padding-top:0}
.unit header.hero{padding:24px 0 4px}
.unit footer.end{margin:0;padding:8px 0 20px}
.unit .scroll{overflow:hidden}
.unit table,.unit .compare table{min-width:0;width:100%;table-layout:fixed;font-size:.8rem}
.unit th,.unit td{padding:8px 6px;overflow-wrap:anywhere;white-space:normal}
.unit .compare th[scope=row]{min-width:0;max-width:none;position:static}
.unit .compare thead th{position:static;font-size:.8rem}
.unit .opt{min-width:0}
.unit .opt img{width:40px;height:40px}
.unit figure.photo img{max-height:520px}
.unit p.more{margin:0;padding:4px 0 18px;color:var(--ink3);font-size:.9rem;font-style:italic}
#card.after{padding-top:14px}`;

/** The space a picture that does not start at the top of the page keeps above its first piece. */
export const pictureTopPx = 14;

/**
 * The pieces each picture takes, whole: as many as fit in one screen, and at least one, so a
 * piece taller than a screen still goes (cut at the screen, the one case that cannot be helped).
 * The last picture keeps room for the line saying the page goes on, where it does.
 */
export function packPictures(
  heights: readonly number[],
  total: number,
  more: number,
  limits: { readonly screen: number; readonly most: number },
  /**
   * Each piece's words, in characters, and the line saying the page goes on: a picture takes no
   * more words than one caption holds (`pageCaptionMost`), so its caption carries every fact it
   * shows (F15). Left out, only heights count.
   */
  words?: { readonly each: readonly number[]; readonly more: number }
) {
  const groups: number[][] = [];
  let next = 0;
  // Pieces' words go one a line in a caption.
  const wordsOf = (group: readonly number[]) =>
    group.reduce((sum, at) => sum + (words?.each[at] ?? 0) + 1, 0);
  /** A group whose words and the going-on line would not fit one caption. */
  const overCaption = (group: readonly number[]) =>
    words !== undefined && wordsOf(group) + words.more > pageCaptionMost;
  while (next < heights.length && groups.length < limits.most) {
    const top = groups.length === 0 ? 0 : pictureTopPx;
    const last = groups.length === limits.most - 1;
    const group: number[] = [];
    let used = top;
    while (next < heights.length) {
      const tall = heights[next] ?? 0;
      if (group.length > 0 && used + tall > limits.screen) break;
      if (
        group.length > 0 &&
        words !== undefined &&
        wordsOf([...group, next]) > pageCaptionMost
      ) {
        break;
      }
      group.push(next);
      used += tall;
      next += 1;
    }
    // The last picture of a page that goes on ends on the line that says so, in its room.
    if (last && next < total) {
      while (
        group.length > 1 &&
        (used + more > limits.screen || overCaption(group))
      ) {
        const dropped = group.pop() ?? 0;
        used -= heights[dropped] ?? 0;
        next = dropped;
      }
    }
    groups.push(group);
  }
  return { groups, shown: next };
}

/**
 * Some of a page's pieces as one picture's page, for our own Chromium (`BrowserPort.renderCard`):
 * no script, every picture loaded at once, light as a phone shows it by default. `after` is a
 * picture that starts below the top of the page, which keeps `pictureTopPx` above its first piece.
 * Pure.
 */
export function pageUnitsHtml(
  units: readonly PagePictureUnit[],
  options: { readonly after: boolean }
) {
  const body = units
    .map((piece) => piece.html.replaceAll('loading="lazy"', 'loading="eager"'))
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><style>${pageCss}${pictureCss}</style></head><body class="view-picture"><div id="card"${options.after ? ' class="after"' : ""}>${body}</div></body></html>`;
}

/** The line a picture ends on when the page goes on past the last picture, as its own piece. */
export function pageMoreUnit(text: string): PagePictureUnit {
  return {
    html: `<div class="unit wrap"><p class="more">${escaped(text)}</p></div>`,
    words: text,
  };
}

/**
 * The page as our own Chromium draws it into a picture (`BrowserPort.renderCard`, decision LK2):
 * the shared view's words, with neither their name nor the share box, no script, every picture
 * loaded at once, and one screen of it in `#card`. A screen past the end of the page is shorter
 * than `height`, which is how the caller knows the page has ended. Since PR2 the chat's pictures
 * are cut at block edges by `pagePictureUnits`; this draws the whole page as one file. Pure.
 */
export function pagePictureHtml(
  page: StoredPage,
  copy: PageCopy,
  window: PageWindow
) {
  const html = pageHtml(page, { mode: "shared", copy });
  const top = Math.max(0, Math.round(window.top));
  const height = Math.max(120, Math.round(window.height));
  // Negative margin inside a box that hides its overflow: the box is as tall as what is left.
  const screen = `<style>body{margin:0}#card{max-height:${String(height)}px;overflow:hidden}#card>.screen{margin-top:-${String(top)}px}</style>`;
  return html
    .replace(/<section class="share" id="sharebox"[\s\S]*?<\/section>/u, "")
    .replace(/<script>[\s\S]*?<\/script>/u, "")
    .replaceAll('loading="lazy"', 'loading="eager"')
    .replace("</head>", `${screen}</head>`)
    .replace(
      /<body class="view-shared">([\s\S]*)<\/body>/u,
      '<body class="view-picture"><div id="card"><div class="screen">$1</div></div></body>'
    );
}
