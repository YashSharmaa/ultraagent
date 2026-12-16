/**
 * Proof of where the browser got to, framed (the cards round, CD3): a screenshot of a cart, a
 * checkout or a product's page, cropped to the part that matters where the page's own reading
 * found it (the cart or its order summary), set on a quiet neutral ground under a line naming the
 * site and the step, with our mark at its foot. Several of a job's go together as one album with
 * one caption: "Nothing was bought; here are the carts." for carts, or the step they show.
 *
 * The screenshot is the browser's own capture, masked as every capture is (VS1), and goes in only
 * as a JPEG or PNG we encoded. The words are ours. Pure.
 */
import type { VisualMark } from "../brand/mark";
import type { PageFocus } from "../ports/page-media";
import {
  brandHtml,
  cardFontStack,
  cardPolicy,
  escapeHtml,
  isCardColour,
  isCardPicture,
} from "./look";
import type { CardTone } from "./palette";

/** CSS pixels: drawn at twice this. */
export const proofWidthPx = 600;
const gutterPx = 20;
const shotWidthPx = proofWidthPx - 2 * gutterPx - 2 * 14;

/** The steps a screenshot can show, as the frame names them. */
const proofStages = [
  "results",
  "product",
  "cart",
  "checkout",
  "payment",
  "page",
] as const;
export type ProofStage = (typeof proofStages)[number];

const stageWords: Readonly<Record<ProofStage, string>> = {
  results: "Results",
  product: "Product page",
  cart: "Cart",
  checkout: "Checkout",
  payment: "Before payment",
  page: "Page",
};

export interface ProofShot {
  /** The capture as a `data:` address we encoded, and its size in pixels. */
  readonly picture: string;
  readonly width: number;
  readonly height: number;
  /** The part that matters, in the page's own pixels, and how wide the page was then. */
  readonly focus?: PageFocus | undefined;
}

/** The crop, in the capture's pixels: the focus mapped from the page's, with room round it. */
export function cropOf(shot: Pick<ProofShot, "width" | "height" | "focus">) {
  const { focus } = shot;
  if (focus === undefined || focus.viewportWidth <= 0) return undefined;
  const scale = shot.width / focus.viewportWidth;
  const pad = 6 * scale;
  const left = Math.max(0, focus.x * scale - pad);
  const top = Math.max(0, focus.y * scale - pad);
  const right = Math.min(shot.width, (focus.x + focus.width) * scale + pad);
  const bottom = Math.min(shot.height, (focus.y + focus.height) * scale + pad);
  const width = right - left;
  const height = bottom - top;
  // Too small to read as a page, or nearly all of it: the whole capture says it better.
  if (width < shot.width * 0.25 || height < 120 * scale) return undefined;
  if (width * height > shot.width * shot.height * 0.85) return undefined;
  return { left, top, width, height };
}

/** A length for a style, to a hundredth of a pixel. */
function px(value: number) {
  return `${String(Math.round(value * 100) / 100)}px`;
}

/**
 * The screenshot, or the part of it that matters, as a box the frame shows whole: only that part,
 * centred, with nothing of the page round it.
 */
function shotHtml(shot: ProofShot) {
  const crop = cropOf(shot);
  const area = crop ?? {
    left: 0,
    top: 0,
    width: shot.width,
    height: shot.height,
  };
  // The box keeps the part's own shape, within what reads as a picture on a phone.
  const ratio = Math.min(1.35, Math.max(0.3, area.height / area.width));
  const boxHeight = Math.round(shotWidthPx * ratio);
  const fit = Math.min(shotWidthPx / area.width, boxHeight / area.height);
  const clip = `width:${px(area.width * fit)};height:${px(area.height * fit)}`;
  const picture = `width:${px(shot.width * fit)};height:${px(shot.height * fit)};left:${px(-area.left * fit)};top:${px(-area.top * fit)}`;
  return `<div class="shot" style="height:${String(boxHeight)}px"><div class="clip" style="${clip}"><img alt="" src="${shot.picture}" style="${picture}"></div></div>`;
}

function siteBadge(site: string, favicon: string | undefined) {
  if (favicon !== undefined && isCardPicture(favicon)) {
    return `<span class="favicon"><img alt="" src="${favicon}"></span>`;
  }
  const letter = /\p{L}|\p{N}/u.exec(site)?.[0]?.toUpperCase() ?? "•";
  return `<span class="favicon letter">${escapeHtml(letter)}</span>`;
}

function proofCss(tone: CardTone) {
  const accent = isCardColour(tone.accent) ? tone.accent : "#64748b";
  const onAccent = isCardColour(tone.onAccent) ? tone.onAccent : "#ffffff";
  return `
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#eef0f3}
body{font-family:${cardFontStack};color:#111827;-webkit-font-smoothing:antialiased}
#card{width:${String(proofWidthPx)}px;padding:${String(gutterPx)}px;background:#eef0f3}
.sheet{background:#ffffff;border-radius:26px;padding:16px 14px 14px;box-shadow:0 1px 2px rgba(17,24,39,.05),0 12px 30px -12px rgba(17,24,39,.20)}
.head{display:flex;align-items:center;gap:10px;padding:0 4px 13px}
.favicon{flex:none;width:28px;height:28px;border-radius:8px;overflow:hidden;background:#ffffff;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 1px rgba(17,24,39,.08)}
.favicon img{width:28px;height:28px;object-fit:contain}
.favicon.letter{background:${accent};color:${onAccent};font-size:16px;font-weight:700;box-shadow:none}
.site{font-size:21px;line-height:1.2;font-weight:600;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.stage{margin-left:auto;flex:none;font-size:16px;line-height:1;font-weight:650;padding:8px 12px;border-radius:15px;background:#eef0f3;color:#374151}
.shot{position:relative;width:${String(shotWidthPx)}px;border-radius:14px;overflow:hidden;background:#f4f5f7;display:flex;align-items:center;justify-content:center}
.clip{position:relative;overflow:hidden;border-radius:10px;box-shadow:0 0 0 1px rgba(17,24,39,.08)}
.clip img{position:absolute;display:block;max-width:none}
.brand{display:flex;align-items:center;justify-content:flex-end;gap:7px;margin-top:14px;padding:0 4px;font-size:14px;line-height:1;color:#4b5563}
.brand b{font-weight:700;color:#111827}
.brand i{width:7px;height:7px;border-radius:4px;background:${accent};display:inline-block}
`;
}

/**
 * The framed screenshot as HTML for our own Chromium to draw: the site and the step on top, the
 * capture or the part that matters below, our mark at the foot. Undefined without a picture that
 * passes, as a frame round nothing proves nothing.
 */
export function proofFrameHtml(
  shot: ProofShot,
  label: {
    readonly site: string;
    readonly stage: ProofStage;
    readonly favicon?: string | undefined;
  },
  tone: CardTone,
  brand?: VisualMark
): string | undefined {
  if (!isCardPicture(shot.picture)) return undefined;
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${cardPolicy}">`,
    `<style>${proofCss(tone)}</style></head><body>`,
    '<div id="card" class="proof"><div class="sheet">',
    `<div class="head">${siteBadge(label.site, label.favicon)}<span class="site">${escapeHtml(label.site)}</span><span class="stage">${escapeHtml(stageWords[label.stage])}</span></div>`,
    shotHtml(shot),
    brand === undefined ? "" : brandHtml(brand),
    "</div></div></body></html>",
  ].join("");
}

/**
 * What a site showed the browser instead of its page, kept for the job's result and sent only where
 * the job found nothing (decision SXS2-P3b-3, amending RR1): `refused.png`, a name that says nobody's.
 */
export const refusalPictureStart = "refused.";

/** A refusal picture's name, for its type. */
export function refusalPictureName(mediaType: string) {
  return `${refusalPictureStart}${mediaType === "image/jpeg" ? "jpg" : "png"}`;
}

/** A proof kept for a job's result, named for its step: `proof-cart.jpg`. */
export function proofName(stage: ProofStage, mediaType: string) {
  return `proof-${stage}.${mediaType === "image/png" ? "png" : "jpg"}`;
}

/**
 * The step a kept picture shows, from its name: ours (`proof-cart.jpg`), or a product page's
 * picture as the browser kept it before frames (`page.png`, SC8). Undefined for anything else.
 */
export function stageOfName(name: string): ProofStage | undefined {
  if (/^page\.(?:png|jpe?g)$/u.test(name)) return "product";
  const found = /^proof-([a-z]+)\.(?:png|jpe?g)$/u.exec(name)?.[1];
  return proofStages.find((stage) => stage === found);
}

/** The first site a line of ours names: "On decathlon.in, the cart." gives `decathlon.in`. */
export function siteInLine(line: string) {
  return /\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/iu.exec(line)?.[1]?.toLowerCase();
}

function listed(sites: readonly string[]) {
  if (sites.length <= 1) return sites[0] ?? "";
  return `${sites.slice(0, -1).join(", ")} and ${sites.at(-1) ?? ""}`;
}

/** A milestone's own line says this until a press commits them (`milestoneCaption`, VS1). */
const nothingConfirmed = /Nothing is (?:paid or )?confirmed yet\./u;

/**
 * One caption for an album of proof: "Nothing was bought; here are the carts." when every picture is a
 * cart or a checkout whose own line says nothing is confirmed; the carts by site, with no word on
 * buying, once any of them has been committed; the product pages by site when that is all they
 * are; otherwise the newest picture's own line, which says its step.
 */
export function albumCaption(
  proofs: readonly {
    readonly stage: ProofStage;
    /** The picture's own line, as kept. */
    readonly line: string;
  }[]
) {
  if (proofs.length === 0) return "";
  const sites = listed([
    ...new Set(proofs.flatMap(({ line }) => siteInLine(line) ?? [])),
  ]);
  const plural = proofs.length > 1;
  if (proofs.every(({ stage }) => stage === "cart" || stage === "checkout")) {
    if (proofs.every(({ line }) => nothingConfirmed.test(line))) {
      return "Nothing was bought; here are the carts.";
    }
    if (sites !== "") return `The cart${plural ? "s" : ""} on ${sites}.`;
  }
  if (proofs.every(({ stage }) => stage === "product") && sites !== "") {
    return `The product page${plural ? "s" : ""} on ${sites}, as my browser saw ${plural ? "them" : "it"}.`;
  }
  return proofs.at(-1)?.line ?? "";
}
