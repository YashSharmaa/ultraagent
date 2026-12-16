/**
 * The world (soft daylight, FCW20 onward) for the pages our servers write as text (face round,
 * decisions FCS3 to FCS7, re-pointed by FCS20 to FCS30): the sign-up page, the status board, the
 * connect returns and the sign-up page's no-script links. Each of those is served under a policy
 * that names its one stylesheet by hash or allows only its own inline style, and none fetches a web
 * font (decisions PO6 and TV1), so the world reaches them as one string: the tokens of
 * `app/styles/brand/world.css` in sRGB (a test holds the two equal), the cream ground warming to
 * sand under the apricot glow, the phone's own text faces, the name drawn as outlines in the
 * display face (`name-outline.ts`), the mark with its orange dot, and the motion grammar (settle,
 * state, press, exit; tap, state, move and arrive durations; one stagger; `--travel` at 0 under
 * reduced motion). Pure.
 */
import { dockRules } from "./dock";
import { nameOutline } from "./name-outline";

/** World tokens in sRGB, light then dark, from `app/styles/brand/world.css`'s OKLCH values. */
export const worldColours = {
  light: {
    ground: "#faf2e1",
    sunk: "#f4e5cd",
    ink: "#181512",
    soft: "#58514a",
    action: "#181512",
    press: "#393530",
    on: "#fcf6e9",
    orange: "#fb7c01",
    focus: "#181512",
    glow: "#ffd5a9",
  },
  dark: {
    ground: "#151311",
    sunk: "#0d0c0a",
    ink: "#f5eee0",
    soft: "#b8b0a3",
    action: "#f5eee0",
    press: "#dbd3c4",
    on: "#181512",
    orange: "#fd8722",
    focus: "#f5eee0",
    glow: "#23211f",
  },
} as const;

/** The mark: a U whose last stroke has lifted off as a dot (the master, `public/brand/mark.svg`; FCW13, FCS40). */
export const markDrawing = {
  viewBox: "0 0 32 32",
  stroke: "M8.5 8.25V16.25A7.5 7.5 0 0 0 23.5 16.25V14.25",
  strokeWidth: 3.6,
  dot: { cx: 23.5, cy: 8.25, r: 2.4 },
} as const;

/** The mark as inline SVG, the U in the text's colour and its dot orange, for a reader to skip. */
export function markSvg(className = "mark") {
  return `<svg class="${className}" viewBox="${markDrawing.viewBox}" aria-hidden="true" focusable="false"><path d="${markDrawing.stroke}" fill="none" stroke="currentColor" stroke-width="${String(markDrawing.strokeWidth)}" stroke-linecap="round"/><circle class="mark-dot" cx="${String(markDrawing.dot.cx)}" cy="${String(markDrawing.dot.cy)}" r="${String(markDrawing.dot.r)}"/></svg>`;
}

/**
 * One outline's view box and size with the whole name's cap height, so both halves stand on one
 * line, and a page's stylesheet can size a half by its height alone.
 */
function sharedRows(viewBox: string) {
  const [left = "0", , width = "0"] = viewBox.split(" ");
  const [, top = "0", , height = "0"] = nameOutline.viewBox.split(" ");
  return `viewBox="${left} ${top} ${width} ${height}" width="${width}" height="${height}"`;
}

/**
 * The product's name in capitals in Ultra Display, as pictures a reader skips (the heading says it
 * in text): both halves, split as the landing page splits it (FCW30), each its own picture so a
 * page can set them apart as the landing page does, and the fur dot between them where it may.
 */
export function nameSvg() {
  return nameOutline.halves
    .map(
      (half, at) =>
        `<svg class="name-art half-${String(at + 1)}" ${sharedRows(half.viewBox)} aria-hidden="true" focusable="false"><path d="${half.path}" fill="currentColor"/></svg>`
    )
    .join("");
}

/**
 * The landing page's dot, a ball of orange fur rendered with the plush (`site/src/plush/dot.webp`,
 * taken from its live renderer, copied into the kit by `pnpm brand:render` and served from
 * `/brand/dot.webp`), for a page whose policy allows our own
 * pictures. Under it a drawn orange ball, which is all a page that allows no picture shows.
 */
export function furDotHtml(className: string, picture = true) {
  return `<span class="fur ${className}" aria-hidden="true">${picture ? '<img src="/brand/dot.webp" alt="" width="200" height="200" decoding="async">' : ""}</span>`;
}

/**
 * The mark as a page's icons, every one made from `public/brand/mark.svg` by `pnpm brand:render`
 * (FCS41): the ICO for a browser that takes no SVG, the SVG that turns cream at dusk, and the
 * home-screen tile. All are on our own origin, which every such page's `img-src 'self'` allows.
 */
export const iconLinks =
  '<link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" href="/icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-icon.png">';

/** The arrow drawn on the one action (DESIGN.md, Buttons): 1.75 stroke, turned for right to left. */
export const arrowSvg =
  '<svg class="arrow" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M4 10h11.5M10.5 5l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** The working indicator: the mark whose dot lifts and settles while something is on its way. */
export function workingSvg() {
  return markSvg("mark working");
}

function tokens(scheme: keyof typeof worldColours) {
  const colour = worldColours[scheme];
  return [
    `--ground:${colour.ground}`,
    `--sunk:${colour.sunk}`,
    `--ink:${colour.ink}`,
    `--soft:${colour.soft}`,
    `--line:${colour.ink}24`,
    `--line-strong:${colour.ink}4d`,
    `--action:${colour.action}`,
    `--press:${colour.press}`,
    `--on:${colour.on}`,
    `--orange:${colour.orange}`,
    `--focus:${colour.focus}`,
    `--selection:${colour.orange}47`,
    `--glow:${colour.glow}`,
  ].join(";");
}

/**
 * The stylesheet every such page starts from. Its classes are the ones the pages already used
 * (`column`, `gap-*`, `type-*`, `muted`, `field`, `button`, `primary`, `outline`, `link`, `alert`),
 * drawn in soft daylight, plus the frame (`frame`, `top`, `foot`), the name, the mark, the fur dot
 * and motion. The one authored moment on every such page is the dot: it drops onto the mark as the
 * page arrives, continuing the landing page's hand-over (FCW31), lifts while something is on its
 * way, and settles as a ball of fur when a thing is done (FCS24).
 */
const worldPageRules = [
  `:root{color-scheme:light dark;${tokens("light")};--glow-strength:.9;--lift:rgb(120 70 20 / .38);--face:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif;--settle:cubic-bezier(.16,1,.3,1);--state:cubic-bezier(.2,0,0,1);--press-ease:cubic-bezier(.55,0,.8,.25);--exit:cubic-bezier(.4,0,1,1);--tap:120ms;--turn:220ms;--move:420ms;--arrive:900ms;--stagger:70ms;--travel:1;--gutter:clamp(1rem,.4rem + 2.6vw,3rem);--radius:1rem;--card-radius:1.375rem}`,
  `@media (prefers-color-scheme:dark){:root{${tokens("dark")};--glow-strength:.3;--lift:rgb(0 0 0 / .55)}}`,
  "@media (prefers-reduced-motion:reduce){:root{--move:200ms;--arrive:240ms;--stagger:0ms;--travel:0}}",
  "*,*::before,*::after{box-sizing:border-box}",
  "html{-webkit-text-size-adjust:100%;text-size-adjust:100%;background:var(--ground);scrollbar-color:color-mix(in srgb,var(--ink) 28%,transparent) transparent}",
  "body{margin:0;background:var(--ground);color:var(--ink);font:440 1rem/1.5 var(--face);font-synthesis:none;-webkit-font-smoothing:antialiased;overflow-wrap:anywhere;-webkit-tap-highlight-color:transparent;caret-color:var(--orange)}",
  "::selection{background:var(--selection)}",
  "h1,h2,h3,p,ul,ol,figure,dl,dd{margin:0}",
  "ul,ol{padding:0;list-style:none}",
  "[hidden]{display:none!important}",
  ".sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}",
  "a{color:inherit;text-decoration-line:underline;text-decoration-thickness:1px;text-underline-offset:.24em;text-decoration-color:color-mix(in srgb,currentColor 38%,transparent);transition:text-decoration-color var(--tap) var(--state),color var(--tap) var(--state)}",
  "a:hover{text-decoration-color:currentColor}",
  ":focus-visible{outline:2px solid var(--focus);outline-offset:3px;border-radius:.375rem}",
  // Soft daylight: cream warming to sand toward the foot, and the apricot glow the plush sat in,
  // which dawns once as the page arrives. A layer behind the frame's content (the frame is its own
  // stacking context, so the layer sits over the body's solid ground), the page's whole height, so
  // a phone repaints nothing as it scrolls.
  ".frame::before{content:'';position:absolute;inset:0;z-index:-1;pointer-events:none;background:radial-gradient(52rem 40rem at 86% -8%,color-mix(in srgb,var(--glow) calc(var(--glow-strength) * 100%),transparent),transparent 72%),radial-gradient(40rem 30rem at -10% 112%,color-mix(in srgb,var(--glow) calc(var(--glow-strength) * 60%),transparent),transparent 70%),linear-gradient(to bottom,var(--ground) 30%,var(--sunk));animation:dawn 1.4s var(--settle) backwards}",
  "@keyframes dawn{from{opacity:.001}}",
  // The frame: mark at the top, the page's column, a quiet foot. Logical sides, so right to left holds.
  ".frame{position:relative;z-index:0;display:flex;flex-direction:column;min-height:100svh;padding:1.25rem var(--gutter) 1.5rem}",
  ".top{display:flex;align-items:center;min-height:2.75rem;margin-bottom:clamp(1.5rem,5vh,4.5rem)}",
  ".mark{display:block;width:1.75rem;height:1.75rem;flex:none;color:var(--ink);overflow:visible}",
  ".mark-dot{fill:var(--orange);transform-box:fill-box;transform-origin:50% 100%}",
  // The dot lands on the mark as the page arrives, as it left the landing page's action.
  ".top .mark-dot{animation:land 1s var(--settle) .2s backwards}",
  "@keyframes land{0%{opacity:0;transform:translateY(calc(-14px * var(--travel))) scale(.7)}38%{opacity:1;transform:translateY(0) scale(calc(1 + .22 * var(--travel)),calc(1 - .2 * var(--travel)))}62%{transform:translateY(calc(-2.5px * var(--travel))) scale(calc(1 - .05 * var(--travel)),calc(1 + .06 * var(--travel)))}100%{transform:none}}",
  "a.home{display:inline-flex;padding:.5rem;margin:-.5rem;border-radius:.5rem}",
  // The mark's row: on a signed-in page the menu sits at its far end (WD2), and on a narrow screen
  // what sits there wraps under the mark rather than crowd it.
  ".top{flex-wrap:wrap;column-gap:1rem}",
  ".column{width:100%;max-width:27rem}",
  ".wide{max-width:46rem}",
  ".foot{margin-top:auto;padding-top:3rem;display:flex;flex-wrap:wrap;gap:.25rem 1.25rem;color:var(--soft);font-size:.8125rem;line-height:1.5}",
  ".foot a{display:inline-flex;align-items:center;min-height:2.75rem;text-decoration:none}",
  ".foot a:hover{text-decoration:underline}",
  ".gap-8>*+*{margin-top:2.5rem}",
  ".gap-5>*+*{margin-top:1.5rem}",
  ".gap-4>*+*{margin-top:1rem}",
  ".gap-3>*+*{margin-top:.75rem}",
  ".gap-2>*+*{margin-top:.5rem}",
  // Type: the phone's own text face, set to the world's sizes; the name is drawn, not set.
  ".type-page-title{font-size:clamp(1.875rem,1.45rem + 1.7vw,2.625rem);line-height:1.04;font-weight:800;letter-spacing:-.035em;text-wrap:balance}",
  ".lede{font-size:clamp(1.125rem,.98rem + .55vw,1.4375rem);line-height:1.3;font-weight:460;letter-spacing:-.012em;text-wrap:pretty}",
  ".type-body{font-size:1rem;line-height:1.5}",
  ".type-supporting-body{font-size:.9375rem;line-height:1.5;text-wrap:pretty}",
  ".type-caption{font-size:.8125rem;line-height:1.45}",
  ".type-label{display:block;font-size:.9375rem;line-height:1.3;font-weight:580}",
  ".type-card-title{font-size:1rem;line-height:1.35;font-weight:620;letter-spacing:-.006em}",
  ".muted{color:var(--soft)}",
  "strong{font-weight:620}",
  // The name: the landing page's capitals, drawn, one picture a half.
  ".name{margin:0;font-size:2rem;line-height:1}",
  ".name-art{display:block;height:auto;color:var(--ink);overflow:visible}",
  // The fur dot: our render of the landing page's dot, over a drawn orange ball for pages that
  // allow no picture. It settles with weight: drops, gives a little, and comes to rest.
  ".fur{position:relative;display:block;flex:none;border-radius:50%;background:radial-gradient(circle at 36% 30%,color-mix(in srgb,var(--orange) 55%,#fff) 0,var(--orange) 48%,color-mix(in srgb,var(--orange) 78%,#000) 100%)}",
  ".fur::after{content:'';position:absolute;inset:auto 8% -14% 8%;height:22%;border-radius:50%;background:radial-gradient(closest-side,var(--lift),transparent);z-index:-1}",
  ".fur img{position:absolute;inset:-6%;width:112%;height:112%;display:block}",
  ".fur:has(img){background:none}",
  "@keyframes settle{0%{opacity:0;transform:translateY(calc(-2.5rem * var(--travel))) scale(.82)}46%{opacity:1;transform:translateY(0) scale(calc(1 + .08 * var(--travel)),calc(1 - .1 * var(--travel)))}70%{transform:translateY(calc(-.25rem * var(--travel))) scale(calc(1 - .03 * var(--travel)),calc(1 + .03 * var(--travel)))}100%{transform:none}}",
  // Fields: a recessed sand ground with one hairline; focus draws the ink line and a soft ring.
  ".row{display:flex;gap:.5rem}",
  ".field{display:block;width:100%;min-width:0;height:3.5rem;padding:0 1.125rem;border:0;border-radius:var(--radius);background:color-mix(in srgb,var(--sunk) 82%,transparent);color:var(--ink);font:inherit;font-size:1.0625rem;caret-color:var(--orange);box-shadow:inset 0 0 0 1px var(--line);transition:box-shadow var(--turn) var(--state),background-color var(--turn) var(--state);-webkit-appearance:none;appearance:none}",
  ".field:hover{box-shadow:inset 0 0 0 1px var(--line-strong)}",
  ".field:focus-visible{outline:none;background:var(--ground);box-shadow:inset 0 0 0 1.5px var(--ink),0 0 0 4px var(--selection)}",
  ".field::placeholder{color:var(--soft);opacity:1}",
  ".select{position:relative;flex:none;display:block}",
  ".select::after{content:'';position:absolute;inset-inline-end:1rem;top:50%;width:.45rem;height:.45rem;border-inline-end:1.5px solid var(--soft);border-bottom:1.5px solid var(--soft);transform:translateY(-70%) rotate(45deg);pointer-events:none}",
  "select.field{width:auto;max-width:8rem;padding-inline:.875rem 2.25rem;cursor:pointer}",
  "input[type=checkbox]{flex:none;width:1.25rem;height:1.25rem;margin:.125rem 0 0;accent-color:var(--orange)}",
  // The action: a near-black pill (a cream one at dusk; orange never carries words), the arrow that leans in, a press on contact.
  ".button{position:relative;display:flex;width:100%;min-height:3.5rem;align-items:center;justify-content:center;gap:.75rem;padding:.75rem 1.75rem;border:0;border-radius:999px;background:transparent;color:var(--ink);font:inherit;font-size:1.0625rem;font-weight:580;line-height:1.2;letter-spacing:-.005em;text-align:center;text-decoration:none;cursor:pointer;touch-action:manipulation;transition:transform var(--tap) var(--state),background-color var(--turn) var(--state),box-shadow var(--turn) var(--state)}",
  ".primary{background:var(--action);color:var(--on);box-shadow:0 1px 0 rgb(0 0 0 / .06),0 16px 30px -18px var(--lift)}",
  ".primary:hover{background:var(--press);box-shadow:0 1px 0 rgb(0 0 0 / .06),0 22px 36px -18px var(--lift)}",
  ".outline{box-shadow:inset 0 0 0 1px var(--line-strong)}",
  ".outline:hover{background:color-mix(in srgb,var(--sunk) 80%,transparent)}",
  ".button:active{transform:scale(.97);transition-timing-function:var(--press-ease)}",
  ".arrow{width:1.125rem;height:1.125rem;flex:none;transition:transform var(--move) var(--settle)}",
  ".button:hover .arrow,.button:focus-visible .arrow{transform:translateX(calc(3px * var(--travel,1) + 1px))}",
  ":dir(rtl) .arrow{scale:-1 1}",
  ".link{display:flex;align-items:center;justify-content:center;min-height:2.75rem;text-align:center}",
  ".alert{border-radius:var(--radius);background:color-mix(in srgb,var(--sunk) 82%,transparent);padding:1rem 1.125rem;font-size:.9375rem;line-height:1.5}",
  // A frosted card, as the landing page's moments float: a white edge and a warm soft shadow.
  ".card{border-radius:var(--card-radius);background:color-mix(in srgb,var(--ground) 62%,transparent);-webkit-backdrop-filter:blur(18px) saturate(1.2);backdrop-filter:blur(18px) saturate(1.2);box-shadow:inset 0 0 0 1px color-mix(in srgb,#fff 55%,transparent),0 18px 40px -20px var(--lift)}",
  "@media (prefers-color-scheme:dark){.card{box-shadow:inset 0 0 0 1px rgb(255 255 255 / .07),0 18px 40px -20px rgb(0 0 0 / .6)}}",
  // Motion. Arrive: rise by --travel and settle, in the order the classes number, 70 ms apart.
  // From .001, never 0: Chrome leaves what first paints at 0 out of its first and largest
  // contentful paint, and a slowed phone then had none at load (FCV11).
  "@keyframes arrive{from{opacity:.001;transform:translateY(calc(.875rem * var(--travel)))}}",
  "@keyframes develop{from{opacity:.001;clip-path:inset(0 0 100% 0)}to{opacity:1;clip-path:inset(0)}}",
  "@keyframes lift{0%,62%,100%{transform:translateY(0)}24%{transform:translateY(calc(-3.5px * var(--travel) - .5px))}}",
  "@keyframes breathe{0%,100%{opacity:1}50%{opacity:.35}}",
  ".rise{animation:arrive var(--arrive) var(--settle) backwards;animation-delay:calc(var(--i,0) * var(--stagger))}",
  ".r1{--i:1}.r2{--i:2}.r3{--i:3}.r4{--i:4}.r5{--i:5}",
  ".working .mark-dot{animation:lift 1.3s var(--settle) infinite}",
  "@media (prefers-reduced-motion:reduce){.working .mark-dot{animation:breathe 1.6s ease-in-out infinite}.rise{animation-name:none}.top .mark-dot{animation:dawn var(--arrive) var(--settle) backwards}}",
] as const;

/** The rules as one stylesheet, made per call: a server page carries it whole. */
export function worldPageStyle() {
  return worldPageRules.join("");
}

/** Text made safe for HTML, quotes included. */
function escapedHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * A whole short page in the world, for a server route that answers with a sentence or two and one
 * action (a connect return, the sign-up page's no-script links): the mark, the heading, what the
 * caller wrote (already escaped), and a foot with the product's name. The caller keeps its own
 * headers and policy; this page needs inline style only.
 */
export function worldShortPage(input: {
  readonly title: string;
  readonly heading: string;
  readonly body: string;
  readonly productName: string;
  readonly lang?: string;
  /** Rules of the caller's own, after the kit's (the web account's screens, FCO10). */
  readonly style?: string;
  /** What sits above the heading, already escaped: the fur dot settling, on a screen that is done. */
  readonly above?: string;
  /**
   * The dock and the menu of a signed-in page (WD1, `core/brand/dock.ts`), already drawn: the menu
   * sits at the far end of the mark's row, and the dock floats at the foot. The mark then goes to
   * `home`, their account.
   */
  readonly chrome?: {
    readonly home: string;
    readonly menu: string;
    readonly dock: string;
  };
  /** A script of the page's own, already allowed by its policy's hash (a copy button, WD3). */
  readonly script?: string;
}) {
  const home = (href: string) =>
    `<a class="home" href="${escapedHtml(href)}" aria-label="${escapedHtml(input.productName)}">${markSvg()}</a>`;
  const top =
    input.chrome === undefined
      ? markSvg()
      : `${home(input.chrome.home)}${input.chrome.menu}`;
  const docked = input.chrome !== undefined;
  return `<!doctype html><html lang="${escapedHtml(input.lang ?? "en")}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1${docked ? ",viewport-fit=cover" : ""}"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="${worldColours.light.ground}" media="(prefers-color-scheme: light)"><meta name="theme-color" content="${worldColours.dark.ground}" media="(prefers-color-scheme: dark)"><meta name="robots" content="noindex"><title>${escapedHtml(input.title)}</title>${iconLinks}<style>${worldPageStyle()}${shortPageRules.join("")}${docked ? dockRules.join("") : ""}${input.style ?? ""}</style></head><body><div class="frame${docked ? " docked" : ""}"><div class="top rise">${top}</div><main class="column gap-5">${input.above ?? ""}<h1 class="type-page-title rise r1">${escapedHtml(input.heading)}</h1><div class="body gap-4 rise r2">${input.body}</div></main><footer class="foot rise r3"><span>${escapedHtml(input.productName)}</span></footer></div>${input.chrome?.dock ?? ""}${input.script === undefined ? "" : `<script>${input.script}</script>`}</body></html>`;
}

/** What the short page's caller writes: paragraphs, a button or a link, and a key's one field. */
const shortPageRules = [
  ".body>p{font-size:1.0625rem;line-height:1.5;color:var(--soft);text-wrap:pretty}",
  ".body>p:first-child{color:var(--ink)}",
  ".body form{display:grid;gap:1rem;margin-top:1.5rem}",
  ".body label{display:block;margin-bottom:.5rem;font-size:.9375rem;font-weight:580}",
  ".body input:not([type=checkbox]){display:block;width:100%;height:3.5rem;padding:0 1.125rem;border:0;border-radius:var(--radius);background:color-mix(in srgb,var(--sunk) 82%,transparent);color:var(--ink);font:inherit;font-size:1.0625rem;box-shadow:inset 0 0 0 1px var(--line);transition:box-shadow var(--turn) var(--state),background-color var(--turn) var(--state)}",
  ".body input:hover{box-shadow:inset 0 0 0 1px var(--line-strong)}",
  ".body input:focus-visible{outline:none;background:var(--ground);box-shadow:inset 0 0 0 1.5px var(--ink),0 0 0 4px var(--selection)}",
  ".body button,.body a.button{display:flex;width:100%;min-height:3.5rem;align-items:center;justify-content:center;gap:.75rem;padding:.75rem 1.75rem;border:0;border-radius:999px;background:var(--action);color:var(--on);font:inherit;font-size:1.0625rem;font-weight:580;text-decoration:none;cursor:pointer;box-shadow:0 1px 0 rgb(0 0 0 / .06),0 16px 30px -18px var(--lift);transition:transform var(--tap) var(--state),background-color var(--turn) var(--state),box-shadow var(--turn) var(--state)}",
  ".body button:hover,.body a.button:hover{background:var(--press)}",
  ".body button:hover .arrow,.body a.button:hover .arrow{transform:translateX(calc(3px * var(--travel,1) + 1px))}",
  ".body button:active,.body a.button:active{transform:scale(.97);transition-timing-function:var(--press-ease)}",
  ".body p:has(>a.button){margin-top:1.5rem}",
  "@media (min-width:48rem){.body button,.body a.button{width:auto;min-width:14rem}}",
] as const;
