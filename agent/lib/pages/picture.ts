/**
 * A hosted page drawn as pictures for the chat (decisions LK2, PR1 and PR2): its own card, about
 * 1200 x 630, and up to three pictures of its content at a phone's width, each cut where a block
 * ends and never across one. Drawn by our own Chromium exactly as a card is (`BrowserPort.renderCard`:
 * offline, scripts off, `data:` only).
 *
 * Where each picture can end is measured, not guessed: every piece of the page
 * (`pagePictureUnits`) is drawn alone, its height read off the picture, and the pieces stack to
 * exactly those heights added up, so each picture takes as many whole pieces as fit in one screen.
 * Only the pieces the pictures can hold are measured, a few at a time, and then each picture is
 * drawn once. A page with more than the pictures hold ends its last one with a line saying so.
 *
 * Where no browser of ours can draw, the page goes as itself: one HTML file with every picture
 * inside it and no script, which a phone opens with nothing to fetch.
 */
import type { productionComposition } from "@compose/production";
import { visualMark } from "@core/brand/mark";
import type { ControlPlane } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import { PortError } from "@core/ports/common";
import type { StoredPage } from "@core/pages/model";
import {
  cardPictureOf,
  pageAnswerLines,
  pageCardHtml,
  pageCardSaid,
  pageCardSize,
  pageCardWords,
  pageFiguresUnsaid,
} from "@core/pages/card";
import type { PageCardWords } from "@core/pages/card";
import {
  packPictures,
  pageCaptionMost,
  pageDayIn,
  pageMoreUnit,
  pagePictureHtml,
  pagePictureUnits,
  pageUnitsHtml,
} from "@core/pages/render";
import type { PagePictureUnit } from "@core/pages/render";
import { fillName } from "@core/turn/entry";
import { logFailure } from "../messaging/trace";
import { pageCopyOf } from "./copy";

type Stack = ReturnType<typeof productionComposition.stackFor>;

/** A phone's width in CSS pixels, drawn at twice that for a sharp picture. */
const phonePicture = {
  width: 390,
  scale: 2,
  /**
   * The most one picture holds: 780 x 1,920 pixels, which a phone shows whole and Telegram keeps
   * inside its limits (the sides add up to 10,000 at most, and one is at most 20 times the other).
   */
  screen: 960,
  /** Pictures of the content past the card (PR2): a longer page says so on its last one. */
  most: 3,
  drawMs: 8000,
  /**
   * Pieces measured side by side: with the card drawn beside them, under the renderer's own four
   * at once. Another job's card can still hold a place, so a busy renderer is asked again.
   */
  measureAtOnce: 3,
  busyTries: 4,
} as const;

/** Under the card renderer's own limit, with room for the window's style. */
const mostHtmlBytes = 880_000;

/** The page with its pictures taken out, for a page too heavy to draw with them. */
function withoutPictures(html: string) {
  return html
    .replaceAll(/<figure class="hero-art">[\s\S]*?<\/figure>/gu, "")
    .replaceAll(/<img [^>]*>/gu, "");
}

function lighter(html: string) {
  return new TextEncoder().encode(html).byteLength > mostHtmlBytes
    ? withoutPictures(html)
    : html;
}

/** One picture of the page, drawn: its bytes, and the words in it for its caption (N26). */
export interface DrawnPicture {
  readonly bytes: Uint8Array;
  readonly words: string;
  /**
   * Its one-line caption, where the channel draws the picture itself (E8): the headings it shows,
   * with every word of it behind Open. Undefined for the card, whose caption stays its summary.
   */
  readonly heading?: string | undefined;
}

/** The most a one-line caption holds, in characters. */
const headingMost = 120;

/** The headings a picture's pieces stand under, once each, as one line (E8). */
function headingOf(units: readonly PagePictureUnit[]) {
  const headings = [
    ...new Set(
      units.flatMap((unit) => {
        const heading = unit.heading?.replaceAll(/\s+/gu, " ").trim();
        return heading === undefined || heading === "" ? [] : [heading];
      })
    ),
  ];
  const first =
    units[0]?.words.split("\n").find((line) => line.trim() !== "") ?? "";
  const line = headings.length > 0 ? headings.join(" · ") : first.trim();
  return line.length > headingMost
    ? `${line.slice(0, headingMost - 1).trimEnd()}…`
    : line;
}

export interface DrawnPage {
  /** The page's own card (PR1), where it could be drawn. */
  readonly card?: DrawnPicture | undefined;
  /** Its content at a phone's width, top first, each cut at a block's edge (PR2). */
  readonly pictures: readonly DrawnPicture[];
}

/** The card's words from the control plane's copy: the page's kind and the day it was checked. */
function pageCardWordsOf(plane: ControlPlane, page: StoredPage): PageCardWords {
  const copy = pageCopyOf(plane);
  // On the clock of the conversation it was made in (OS-5): the card read "Checked Nov 20" on the
  // 21st in India.
  const day = pageDayIn(page.checkedAt, page.zone);
  return {
    kind: copy.kinds[page.kind],
    checked: copy.checked.replaceAll("{{date}}", day),
  };
}

async function draw(
  stack: Stack,
  ctl: Ctl,
  html: string,
  width: number,
  maxHeight: number
) {
  const request = {
    html: lighter(html),
    width,
    maxHeight,
    scale: phonePicture.scale,
    maxMs: phonePicture.drawMs,
  };
  /* oxlint-disable eslint/no-await-in-loop -- Asked again only when the renderer was busy. */
  for (let tried = 1; ; tried += 1) {
    try {
      return await stack.browser.renderCard(request, ctl);
    } catch (cause) {
      // Four cards at once is the renderer's own limit: another job's card can hold a place.
      if (
        !(cause instanceof PortError && cause.retryable) ||
        tried >= phonePicture.busyTries
      ) {
        throw cause;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 300 * tried);
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/**
 * The caption of a page's card that is the message itself (decision SXS2-P3-2): its words, with
 * the page's own answer lines under its summary while a caption holds them (`pageAnswerLines`),
 * which of them it said, and whether the page holds a figure it did not say (SXS2-P3-8).
 */
export function pageCardCaption(plane: ControlPlane, page: StoredPage) {
  const pick = pageCopyOf(plane).myPick;
  const { text, said } = pageCardSaid(page, pageCardWordsOf(plane, page), {
    lines: pageAnswerLines(page, pick),
    most: pageCaptionMost,
  });
  return { text, said, figuresUnsaid: pageFiguresUnsaid(page, said, pick) };
}

/** The page's card, drawn at 1200 x 630 (PR1). Undefined where no browser of ours can draw. */
export async function drawPageCard(
  stack: Stack,
  ctl: Ctl,
  plane: ControlPlane,
  page: StoredPage,
  market?: string
): Promise<DrawnPicture | undefined> {
  const words = pageCardWordsOf(plane, page);
  try {
    const drawn = await stack.browser.renderCard(
      {
        html: pageCardHtml(
          page,
          words,
          visualMark(plane, market),
          cardPictureOf(page)
        ),
        width: pageCardSize.width,
        maxHeight: pageCardSize.height,
        scale: pageCardSize.scale,
        maxMs: phonePicture.drawMs,
      },
      ctl
    );
    return { bytes: drawn.bytes, words: pageCardWords(page, words) };
  } catch (cause) {
    logFailure("page card", cause);
    return undefined;
  }
}

/**
 * How tall each piece is when drawn alone, in CSS pixels, in order, as far as the pictures can
 * hold: past `most` screens nothing more is measured. A piece that could not be drawn ends it.
 */
async function measured(
  stack: Stack,
  ctl: Ctl,
  units: readonly PagePictureUnit[]
) {
  const heights: number[] = [];
  const room = phonePicture.most * phonePicture.screen;
  let total = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A few at a time, and only as far as the pictures go. */
  for (let at = 0; at < units.length; at += phonePicture.measureAtOnce) {
    const batch = units.slice(at, at + phonePicture.measureAtOnce);
    const drawn = await Promise.all(
      batch.map((unit) =>
        draw(
          stack,
          ctl,
          pageUnitsHtml([unit], { after: false }),
          phonePicture.width,
          phonePicture.screen * 4
        )
      )
    );
    for (const picture of drawn) {
      const tall = picture.height / phonePicture.scale;
      heights.push(tall);
      total += tall;
    }
    if (total > room) break;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return heights;
}

/**
 * The words a picture carries as its caption (N26). Its pieces were packed to fit one caption
 * (F15), so the cut is only a guard.
 */
function captionWords(
  units: readonly PagePictureUnit[],
  most = pageCaptionMost
) {
  const words = units
    .map((unit) => unit.words.trim())
    .filter((text) => text !== "")
    .join("\n");
  return words.length > most ? `${words.slice(0, most - 1).trimEnd()}…` : words;
}

/** Each picture of the page's content, top to bottom, cut at block edges (PR2). */
async function drawPictures(
  stack: Stack,
  ctl: Ctl,
  plane: ControlPlane,
  page: StoredPage
): Promise<readonly DrawnPicture[]> {
  const units = pagePictureUnits(page, pageCopyOf(plane));
  const moreUnit = pageMoreUnit(
    fillName(plane, plane.copy.hostedPages.pictureMore)
  );
  try {
    const heights = await measured(stack, ctl, units);
    // No picture takes more words than its caption holds, so each carries every fact it shows.
    const words = {
      each: units.map((unit) => unit.words.trim().length),
      more: moreUnit.words.length + 1,
    };
    let packed = packPictures(heights, units.length, 0, phonePicture, words);
    // A page that goes on past the last picture ends it on a line saying so, in room kept for it.
    if (packed.shown < units.length) {
      const moreDrawn = await draw(
        stack,
        ctl,
        pageUnitsHtml([moreUnit], { after: false }),
        phonePicture.width,
        phonePicture.screen
      );
      packed = packPictures(
        heights,
        units.length,
        moreDrawn.height / phonePicture.scale,
        phonePicture,
        words
      );
    }
    const { groups, shown } = packed;
    const goesOn = shown < units.length;
    const drawn = await Promise.all(
      groups.map(async (group, at) => {
        const pieces = group.flatMap((index) => units[index] ?? []);
        const withMore =
          goesOn && at === groups.length - 1 ? [...pieces, moreUnit] : pieces;
        const picture = await draw(
          stack,
          ctl,
          pageUnitsHtml(withMore, { after: at > 0 }),
          phonePicture.width,
          phonePicture.screen
        );
        return {
          bytes: picture.bytes,
          words: captionWords(withMore),
          heading: headingOf(withMore),
        };
      })
    );
    return drawn;
  } catch (cause) {
    logFailure("page picture", cause);
    return [];
  }
}

/** The page's card and its pictures, each where it could be drawn. */
export async function drawPage(
  stack: Stack,
  ctl: Ctl,
  plane: ControlPlane,
  page: StoredPage,
  market?: string
): Promise<DrawnPage> {
  const [card, pictures] = await Promise.all([
    drawPageCard(stack, ctl, plane, page, market),
    drawPictures(stack, ctl, plane, page),
  ]);
  return { card, pictures };
}

/** The page as one file a phone opens by itself: the same view, every picture inside it. */
export function pageAsFile(plane: ControlPlane, page: StoredPage) {
  const html = pagePictureHtml(page, pageCopyOf(plane), {
    top: 0,
    height: 1_000_000,
  });
  return {
    name: "page.html",
    mediaType: "text/html",
    bytes: new TextEncoder().encode(html),
  };
}
