/**
 * The public status page's stylesheet (decision KI1), in soft daylight (face round, FCS7 and FCS28):
 * the sign-up page's own stylesheet (`app/_portal/style.ts`, the world's page kit), so the two
 * public pages look like one product, plus the board's few parts. A state is never colour alone:
 * each bar and each component says it in words too. The four state tones are data: a green, an
 * amber, a red-orange and a clear signal red, none of them the brand's orange or a dark red. The
 * overall state sits on a sand panel (glass stays the landing page's moments, DESIGN.md). On a phone the bars
 * show the last 30 days, as the 90 do not fit a finger's width each. The bars rise once as the page
 * arrives, and an overall state that is not normal sends one ring out from its dot.
 */
import { portalStyle } from "@app/_portal/style";

const boardStyle = [
  ":root{--ok:#21763c;--slow:#c28f00;--part:#d84a00;--down:#d01e1c;--none:#1815121f}",
  "@media (prefers-color-scheme:dark){:root{--ok:#7ccd8e;--slow:#f1c961;--part:#ff8950;--down:#fa6863;--none:#f5eee024}}",
  "section:has(>#now){padding:1.125rem 1.25rem;border-radius:var(--card-radius);background:color-mix(in srgb,var(--sunk) 72%,transparent)}",
  ".banner{display:flex;align-items:center;gap:.625rem;font-weight:560}",
  "#now{font-size:clamp(1.1875rem,.95rem + .9vw,1.5rem);line-height:1.32;letter-spacing:-.008em}",
  ".dot{position:relative;display:inline-block;flex:none;width:.625rem;height:.625rem;border-radius:999px;background:var(--none)}",
  ".s-operational{--tone:var(--ok)}.s-unknown{--tone:var(--slow)}.s-degraded_performance{--tone:var(--slow)}.s-partial_outage{--tone:var(--part)}.s-major_outage{--tone:var(--down)}",
  ".dot.s-operational,.dot.s-unknown,.dot.s-degraded_performance,.dot.s-partial_outage,.dot.s-major_outage{background:var(--tone)}",
  "#now .dot{width:.75rem;height:.75rem}",
  "#now .dot:not(.s-operational)::after{content:'';position:absolute;inset:0;border-radius:inherit;box-shadow:0 0 0 1.5px var(--tone);animation:tone-ring 1100ms var(--settle) .4s backwards}",
  "@keyframes tone-ring{0%{opacity:.8;transform:scale(1)}100%{opacity:0;transform:scale(2.6)}}",
  ".component{padding:1.125rem 0;border-top:1px solid var(--line)}",
  ".component:last-child{border-bottom:1px solid var(--line)}",
  ".head{display:flex;justify-content:space-between;align-items:baseline;gap:.75rem}",
  ".bars{display:flex;gap:2px;height:2.25rem;margin-top:.75rem}",
  ".bar{flex:1;min-width:0;border-radius:2px;background:var(--none);transform-origin:bottom;animation:grow var(--move) var(--settle) backwards}",
  ".bar.w-ok{background:var(--ok)}.bar.w-degraded{background:var(--slow)}.bar.w-partial{background:var(--part)}.bar.w-down{background:var(--down)}",
  "@keyframes grow{from{transform:scaleY(calc(1 - .8 * var(--travel)));opacity:0}}",
  ".ends{display:flex;justify-content:space-between;margin-top:.375rem;font-variant-numeric:tabular-nums}",
  ".short{display:none}",
  "@media (max-width:40rem){.bar:nth-child(-n+60){display:none}.long{display:none}.short{display:inline}}",
  ".incident{padding-top:1.125rem;border-top:1px solid var(--line)}",
  ".incident>header h3{display:flex;align-items:center;gap:.625rem}",
  ".incident>header h3::before{content:'';flex:none;width:.5rem;height:.5rem;border-radius:50%;background:var(--tone,var(--soft))}",
  ".incident ul{padding-inline-start:1.125rem}",
  ".incident.i-degraded_performance{--tone:var(--slow)}.incident.i-partial_outage{--tone:var(--part)}.incident.i-major_outage{--tone:var(--down)}",
  "time{font-variant-numeric:tabular-nums}",
  ".form{max-width:27rem;padding-top:1rem}",
  ".form .row{align-items:flex-start;gap:.75rem}",
  ".form .button{margin-top:.5rem}",
  "@media (min-width:48rem){.form .button{width:auto;min-width:14rem}}",
].join("");

export const statusBoardStyle = `${portalStyle}${boardStyle}`;
