/**
 * The dock and the menu of every signed-in page (the founder, 2026-11-26; decisions WD1 to WD4): a
 * small frosted bar floating at the foot of the screen with the person's four places (the vault,
 * their people, invites and settings), the one they are on marked by the mark's orange dot under its
 * drawing, and a "more" menu at the far end of the mark's row holding Memory, their chat and Log out.
 * Drawn here once, as data and as HTML, so the web account's short pages and the React frame
 * (`web/components/world/frame.tsx`) never differ. The drawings are our own (1.75 stroke on 24, the
 * arrow's weight), and each place's name is said to a screen reader. Pure.
 */

/** The four places, in the dock's order, each a page of the person's own. */
export const dockPlaces = [
  { place: "vault", href: "/vault" },
  { place: "people", href: "/account/people" },
  { place: "invites", href: "/account/invites" },
  { place: "settings", href: "/account" },
] as const;

export type DockPlace = (typeof dockPlaces)[number]["place"];

/** What each place is called, and the menu's own words, from the copy (`placesCopy.dock`). */
export interface DockWords {
  readonly places: Readonly<Record<DockPlace, string>>;
  /** What a screen reader hears the dock called. */
  readonly label: string;
  /** What a screen reader hears the menu's button called. */
  readonly more: string;
  readonly memory: string;
  readonly chat: string;
  readonly logOut: string;
}

/** One piece of a drawing: an SVG element and its numbers, drawn the same in HTML and in React. */
export type DockPiece =
  | {
      readonly tag: "rect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly rx: number;
    }
  | {
      readonly tag: "circle";
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
    }
  | { readonly tag: "path"; readonly d: string };

/** The drawings: a safe, two people, an envelope, two sliders. Stroked by the page, never filled. */
export const dockDrawings: Readonly<Record<DockPlace, readonly DockPiece[]>> = {
  vault: [
    { tag: "rect", x: 3.75, y: 4.25, width: 16.5, height: 14.5, rx: 3 },
    { tag: "circle", cx: 12, cy: 11.5, r: 3 },
    { tag: "path", d: "M12 8.5v-.75M7.5 18.75v1.5M16.5 18.75v1.5" },
  ],
  people: [
    { tag: "circle", cx: 9, cy: 8.75, r: 3.25 },
    { tag: "path", d: "M3.75 19.25c.55-3.1 2.6-5 5.25-5s4.7 1.9 5.25 5" },
    { tag: "circle", cx: 16.75, cy: 8.25, r: 2.5 },
    { tag: "path", d: "M16.25 13.1c2.35.15 3.85 1.75 4.25 4.4" },
  ],
  invites: [
    { tag: "rect", x: 3.5, y: 5.75, width: 17, height: 13, rx: 2.75 },
    { tag: "path", d: "m4.75 7.5 7.25 5.75 7.25-5.75" },
  ],
  settings: [
    { tag: "path", d: "M4 7.5h8.25M17.75 7.5H20M4 16.5h2.25M11.75 16.5H20" },
    { tag: "circle", cx: 15, cy: 7.5, r: 2.25 },
    { tag: "circle", cx: 9, cy: 16.5, r: 2.25 },
  ],
};

/** The menu's button: three dots, filled. */
export const moreDots: readonly DockPiece[] = [
  { tag: "circle", cx: 5.5, cy: 12, r: 1.6 },
  { tag: "circle", cx: 12, cy: 12, r: 1.6 },
  { tag: "circle", cx: 18.5, cy: 12, r: 1.6 },
];

/** A drawing as SVG markup. Every value is ours, so nothing in it needs escaping. */
function piecesHtml(pieces: readonly DockPiece[]) {
  return pieces
    .map((piece) =>
      piece.tag === "rect"
        ? `<rect x="${String(piece.x)}" y="${String(piece.y)}" width="${String(piece.width)}" height="${String(piece.height)}" rx="${String(piece.rx)}"/>`
        : piece.tag === "circle"
          ? `<circle cx="${String(piece.cx)}" cy="${String(piece.cy)}" r="${String(piece.r)}"/>`
          : `<path d="${piece.d}"/>`
    )
    .join("");
}

/** One place of the dock: where it goes, its name, and whether it is the page they are on. */
export interface DockLink {
  readonly place: DockPlace;
  readonly href: string;
  readonly label: string;
  /** "page" on the place itself, "true" on a page under it, undefined elsewhere. */
  readonly current: "page" | "true" | undefined;
}

/**
 * The dock's links, the current place marked as itself or, with `under`, as its section. The vault
 * is drawn only on positive proof that this deployment serves it (`vaultOpen`: the caller's
 * `publicVaultOrigin()`, or the vault's own page, which is proof by being served): behind a
 * vendor's edge `/vault` answers 404, and a Vault that led there was a dead end (the site audit of
 * 2026-11-28, LND5). Without that proof the dock has its other three places.
 */
export function dockLinks(
  words: DockWords,
  current: DockPlace | undefined,
  under = false,
  vaultOpen = false
): readonly DockLink[] {
  return dockPlaces
    .filter(
      ({ place }) => place !== "vault" || vaultOpen || current === "vault"
    )
    .map(({ place, href }) => ({
      place,
      href,
      label: words.places[place],
      current: place !== current ? undefined : under ? "true" : "page",
    }));
}

/** Where the mark goes on a signed-in page: their account, the dock's Settings. */
export const signedInHome = "/account";

/** The menu's items: Memory and their chat as links, Log out as the account's own sign-out form. */
export const menuLinks = [
  { item: "memory", href: "/memory" },
  { item: "chat", href: "/account/chat" },
] as const;

/** Where Log out posts: the web account's sign-out, which ends every web session of theirs. */
export const logOutAction = "/account/signout";

function escapedHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const drawn = (pieces: readonly DockPiece[], className: string) =>
  `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${piecesHtml(pieces)}</svg>`;

/**
 * The dock as HTML: a nav of its links (four where the vault is open, `dockLinks`), each a drawing
 * with its name for a screen reader.
 */
export function dockHtml(
  words: DockWords,
  current: DockPlace | undefined,
  under = false,
  vaultOpen = false
) {
  const items = dockLinks(words, current, under, vaultOpen)
    .map(
      (link) =>
        `<li><a href="${escapedHtml(link.href)}" title="${escapedHtml(link.label)}"${link.current === undefined ? "" : ` aria-current="${link.current}"`}>${drawn(dockDrawings[link.place], "dock-art")}<span class="sr">${escapedHtml(link.label)}</span></a></li>`
    )
    .join("");
  return `<nav class="dock" aria-label="${escapedHtml(words.label)}"><ul>${items}</ul></nav>`;
}

/**
 * The menu as HTML: a disclosure (no script), its button the three dots, holding Memory, their chat
 * and Log out, which posts to our own origin as every account form does.
 */
export function menuHtml(words: DockWords) {
  const links = menuLinks
    .map(
      (link) =>
        `<li><a href="${escapedHtml(link.href)}">${escapedHtml(words[link.item])}</a></li>`
    )
    .join("");
  return `<details class="menu"><summary aria-label="${escapedHtml(words.more)}" title="${escapedHtml(words.more)}">${drawn(moreDots, "menu-art")}</summary><ul class="menu-panel">${links}<li><form method="post" action="${logOutAction}"><button class="menu-item" type="submit">${escapedHtml(words.logOut)}</button></form></li></ul></details>`;
}

/**
 * The dock's and the menu's rules, for a page that carries them. The dock floats over a frosted
 * ground at the foot, clear of the home indicator, and the page keeps room under its last row so
 * nothing is ever covered (`.frame.docked`). Every target is 48 px; the marked place keeps its
 * drawing in Ink with the orange dot settling under it; focus draws the ring.
 */
export const dockRules = [
  ".frame.docked{padding-bottom:calc(7rem + env(safe-area-inset-bottom,0px))}",
  ".dock{position:fixed;inset-inline:0;bottom:calc(.875rem + env(safe-area-inset-bottom,0px));z-index:20;display:flex;justify-content:center;pointer-events:none}",
  ".dock ul{display:flex;gap:.125rem;margin:0;padding:.3125rem;list-style:none;pointer-events:auto;border-radius:999px;background:color-mix(in srgb,var(--ground) 74%,transparent);-webkit-backdrop-filter:blur(18px) saturate(1.2);backdrop-filter:blur(18px) saturate(1.2);box-shadow:inset 0 0 0 1px color-mix(in srgb,#fff 55%,transparent),0 0 0 1px var(--line),0 18px 40px -18px var(--lift);animation:arrive var(--arrive) var(--settle) .2s backwards}",
  ".dock a{position:relative;display:grid;place-items:center;width:3rem;height:3rem;border-radius:999px;color:var(--soft);text-decoration:none;touch-action:manipulation;transition:color var(--tap) var(--state),background-color var(--turn) var(--state),transform var(--tap) var(--state)}",
  ".dock a:hover{color:var(--ink);background:color-mix(in srgb,var(--sunk) 82%,transparent)}",
  ".dock a:active{transform:scale(.94);transition-timing-function:var(--press-ease)}",
  ".dock a[aria-current]{color:var(--ink)}",
  ".dock a[aria-current]::after{content:'';position:absolute;bottom:.25rem;left:50%;width:.3125rem;height:.3125rem;margin-left:-.15625rem;border-radius:50%;background:var(--orange);animation:settle var(--arrive) var(--settle) .35s backwards}",
  ".dock-art{width:1.375rem;height:1.375rem;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}",
  "@media (prefers-color-scheme:dark){.dock ul{box-shadow:inset 0 0 0 1px rgb(255 255 255 / .07),0 18px 40px -18px rgb(0 0 0 / .6)}}",
  ".menu{position:relative;margin-inline-start:auto}",
  ".menu summary{display:grid;place-items:center;width:2.75rem;height:2.75rem;margin-inline-end:-.5rem;border-radius:999px;color:var(--soft);cursor:pointer;list-style:none;transition:color var(--tap) var(--state),background-color var(--turn) var(--state)}",
  ".menu summary::-webkit-details-marker{display:none}",
  ".menu summary:hover,.menu[open] summary{color:var(--ink);background:color-mix(in srgb,var(--sunk) 82%,transparent)}",
  ".menu-art{width:1.25rem;height:1.25rem;fill:currentColor}",
  ".menu-panel{position:absolute;inset-inline-end:-.5rem;top:calc(100% + .375rem);z-index:30;min-width:11.5rem;margin:0;padding:.375rem;list-style:none;border-radius:var(--radius);background:color-mix(in srgb,var(--ground) 92%,transparent);-webkit-backdrop-filter:blur(18px) saturate(1.2);backdrop-filter:blur(18px) saturate(1.2);box-shadow:inset 0 0 0 1px var(--line),0 18px 40px -20px var(--lift);animation:arrive var(--move) var(--settle) backwards}",
  ".menu-panel a,.menu-panel button{display:flex;align-items:center;width:100%;min-height:2.75rem;padding:0 .875rem;margin:0;border:0;border-radius:.625rem;background:none;box-shadow:none;color:var(--ink);font:inherit;font-size:.9375rem;font-weight:520;text-align:start;text-decoration:none;cursor:pointer}",
  ".menu-panel a:hover,.menu-panel button:hover{background:color-mix(in srgb,var(--sunk) 82%,transparent)}",
  ".menu-panel form{display:block;margin:0}",
  "@media (prefers-reduced-motion:reduce){.dock ul,.menu-panel{animation:none}.dock a[aria-current]::after{animation:dawn var(--arrive) var(--settle) backwards}}",
] as const;
