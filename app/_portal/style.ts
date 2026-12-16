/**
 * The sign-up page's whole stylesheet (P5; decision TV1), in soft daylight (face round, FCS5, re-pointed
 * by FCS20 to FCS26): the world's page kit (`core/brand/page.ts`: tokens, the cream ground and its
 * glow, the phone's own text faces so no web font is fetched (PO6), the name drawn in the display
 * face, fields, the near-black action and the motion grammar) and the page's own parts.
 *
 * It is the page the landing page hands over to (FCW31), so it opens as the landing page closes:
 * the name in its capitals split round the orange fur dot, which drops into place as the page
 * arrives. Every step the script shows arrives by the settle easing as it appears; the things
 * people ask come in one after another as a chat does; and once the message that proves the number
 * has come in, the dot settles beside the line that says so. Nothing moves after it has arrived but
 * the dot that lifts while the page waits. A QR code stays dark on white in either theme, as a
 * camera reads it.
 */
import { worldPageStyle } from "@core/brand/page";

const pageStyle = [
  // The page: on a phone, the name, then one column. On a computer the column sits upper left, the
  // things people ask float to its right, and the name runs the whole width along the foot, as
  // large as the landing page leaves it.
  ".sheet{flex:1;display:grid;grid-template-columns:minmax(0,1fr);align-content:start;row-gap:clamp(1.75rem,4.5vh,2.75rem)}",
  ".portal .top{margin-bottom:clamp(1.25rem,4vh,3rem)}",
  // The name: ULTRA, the dot beside it, AGENT under it to the right; the halves rise through their
  // baseline as the landing page's do, and the dot drops into place between them.
  ".portal .name{--cap:clamp(3.25rem,15vw,4.75rem);direction:ltr;display:grid;grid-template-columns:auto minmax(0,1fr);grid-template-areas:'one dot' 'two two';align-items:start;row-gap:calc(var(--cap) * .1);max-width:27rem}",
  ".portal .name-art{width:auto;height:var(--cap)}",
  ".portal .half-1{grid-area:one;animation:window var(--arrive) var(--settle) .08s backwards}",
  ".portal .half-2{grid-area:two;justify-self:end;animation:window var(--arrive) var(--settle) .17s backwards}",
  ".portal .name .fur{grid-area:dot;justify-self:center;width:calc(var(--cap) * .6);height:calc(var(--cap) * .6);margin-top:calc(var(--cap) * -.12);animation:settle 1.15s var(--settle) .32s backwards}",
  "@keyframes window{from{transform:translateY(calc(62% * var(--travel)));clip-path:inset(0 0 calc(62% * var(--travel)) 0);opacity:.001}30%{opacity:1}to{transform:none;clip-path:inset(0)}}",
  "@media (min-width:64rem){.sheet{grid-template-columns:minmax(0,28rem) minmax(0,1fr);column-gap:clamp(2rem,6vw,6rem);row-gap:clamp(3rem,8vh,5rem)}.sheet>.column{grid-row:1;grid-column:1}.portal .name{--cap:min(9.5vw,22svh);grid-row:2;grid-column:1/-1;align-self:end;display:flex;justify-content:space-between;align-items:flex-start;max-width:none}.portal .half-2{order:2}.portal .name .fur{order:1;width:calc(var(--cap) * .5);height:calc(var(--cap) * .5);margin-top:calc(var(--cap) * -.24)}}",
  // Steps the script shows or hides: each arrives when shown, so a change of state reads as one.
  ".step:not([hidden]),#open>div:not([hidden]),#use-telegram:not([hidden]),#team-pass:not([hidden]),#qr-heading:not([hidden]){animation:arrive var(--move) var(--settle) backwards}",
  "#fields:not([hidden]){animation:arrive var(--move) var(--settle) backwards}",
  // Getting the page's links ready: the mark's dot lifting, shown only if it takes a moment.
  ".preparing{display:flex;align-items:center;min-height:3.5rem;color:var(--soft);animation:arrive var(--move) var(--settle) .45s backwards}",
  ".preparing .mark{width:1.5rem;height:1.5rem;color:inherit}",
  "#form:has(#open:not([hidden]),#again:not([hidden]),#line:not([hidden]),#waiting:not([hidden]),#fields:not([hidden]),#code-step:not([hidden]),#in-app:not([hidden])) .preparing{display:none}",
  // The code step (SMS1): the six digits large and spaced, as a phone's own code field reads them,
  // and its two quiet ways back as underlined words, not buttons that compete with Continue.
  "#portal-code{font-size:1.375rem;letter-spacing:.3em;font-variant-numeric:tabular-nums}",
  "#code-step .row{flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem 1rem;margin:0}",
  ".portal button.link{background:none;border:0;padding:0 .25rem;color:inherit;font:inherit;text-decoration:underline;text-underline-offset:.2em;cursor:pointer}",
  ".portal button.link:focus-visible{outline:2px solid currentColor;outline-offset:2px;border-radius:.25rem}",
  // The waitlist's box above Continue (OBW2): the box beside its words, at the words' first line.
  ".check{align-items:flex-start;gap:.75rem}",
  "#continue{margin-top:.5rem}",
  // Without script the form cannot be sent, so only the page's own line shows (OBW7).
  "@media (scripting:none){.preparing,#fields{display:none}}",
  // The line's live region, empty: out of sight and out of the flow, but kept in the page, so its
  // line is heard when it comes (a region shown with its line is often not; OBW8).
  ".status:not(:has(>:not([hidden]))){position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}",
  "#line{font-size:1.0625rem}",
  ".waiting{display:flex;align-items:center;gap:.75rem;min-height:3.5rem;padding:.75rem 1.125rem;border-radius:var(--radius);background:color-mix(in srgb,var(--sunk) 70%,transparent)}",
  ".waiting .mark{width:1.375rem;height:1.375rem;color:var(--ink)}",
  ".consent a{color:var(--ink)}",
  // The computer's way in: the phone's camera reads a code made by our own server, developed in
  // from the top as a print would be, on white tiles that float like the landing page's cards.
  ".codes{display:flex;flex-wrap:wrap;gap:1.25rem}",
  ".qr{margin:0}",
  ".qr svg{display:block;width:10rem;height:10rem;border-radius:1rem;background:#fff;box-shadow:inset 0 0 0 1px rgb(0 0 0 / .04),0 18px 36px -22px rgb(120 70 20 / .45);animation:develop var(--arrive) var(--settle) backwards}",
  ".qr:nth-child(2) svg{animation-delay:var(--stagger)}",
  ".qr figcaption{margin-top:.625rem;color:var(--soft)}",
  "@media (prefers-reduced-motion:reduce){.qr svg{animation:arrive var(--arrive) var(--settle) backwards}}",
  // Done: the dot comes down and settles beside the line that says what happens next.
  ".done{display:grid;justify-items:start;gap:1.25rem;animation:arrive var(--move) var(--settle) backwards}",
  ".done .fur{width:4.75rem;height:4.75rem;animation:settle 1.15s var(--settle) .08s backwards}",
  // Once done, the screen holds that one thing: the name's dot has come down to the line (it
  // leaves the name as the settled one lands), and the things people ask step out of the way.
  ".name .fur{transition:opacity var(--move) var(--exit),transform var(--move) var(--exit)}",
  ".sheet:has(#done:not([hidden])) .name .fur{opacity:0;transform:translateY(calc(1.5rem * var(--travel))) scale(.6)}",
  ".sheet:has(#done:not([hidden])) .examples{display:none}",
  ".done .alert{padding:0;background:none;font-size:clamp(1.25rem,1rem + .9vw,1.625rem);font-weight:520;line-height:1.28;letter-spacing:-.016em;text-wrap:pretty}",
  // What people ask: the person's own lines, as a chat shows them, coming in one after another,
  // on a frosted card that floats over the glow.
  ".examples{padding:1.125rem 1rem 1.25rem}",
  ".examples h2{padding-inline:.25rem;color:var(--soft);font-weight:580;font-size:.875rem}",
  ".examples ul{display:grid;gap:.5rem;margin-top:.875rem}",
  ".example{width:fit-content;max-width:88%;margin-inline-start:auto;padding:.625rem .875rem;border-radius:1.125rem;border-end-end-radius:.3rem;background:color-mix(in srgb,var(--sunk) 88%,transparent);font-size:.9375rem;line-height:1.4;text-wrap:pretty;animation:arrive var(--move) var(--settle) backwards}",
  ".example:nth-child(1){animation-delay:.55s}.example:nth-child(2){animation-delay:.75s}.example:nth-child(3){animation-delay:.95s}",
  "@media (prefers-reduced-motion:reduce){.example{animation-delay:0s}}",
  "@media (prefers-color-scheme:dark){.example{background:color-mix(in srgb,var(--ink) 8%,transparent)}}",
  "@media (min-width:64rem){.examples{grid-row:1;grid-column:2;justify-self:end;align-self:start;width:min(100%,21rem);margin-top:clamp(0rem,6vh,4rem)}}",
  ".foot p{display:flex;align-items:center;min-height:2.75rem}",
  "@media (min-width:64rem){.portal .foot{justify-content:space-between;padding-top:2rem}}",
  "@media (prefers-reduced-motion:reduce){.portal .name-art{animation:dawn var(--arrive) var(--settle) backwards}.portal .name .fur,.done .fur{animation:dawn var(--arrive) var(--settle) backwards}}",
].join("");

export const portalStyle = `${worldPageStyle()}${pageStyle}`;
