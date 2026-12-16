/**
 * How a hosted page looks (wave 4, A): written for a phone first, then given room on a wider
 * screen, light and dark from the reader's own setting, and clean on paper. One column of text at
 * a reading width; tables and comparisons scroll inside their own frame so the page itself never
 * scrolls sideways. System fonts only, since the page loads nothing. Series colours are the
 * validated categorical order, stepped for each surface. No kicker or pill badge above the title,
 * no stripe down a card's side and no cream-and-serif default: the tells Impeccable names
 * (field round 1, decision DLT10), and every text ink meets 4.5:1 on every ground in both themes.
 * Pure.
 */
import { clampBrandColor, contrast, contrastFloor } from "../design/color";
import type { SchemeColors } from "../design/themes";

export const pageCss = `
:root{color-scheme:light dark;
--bg:#fafafa;--surface:#ffffff;--sunk:#f4f4f5;--ink:#18181b;--ink2:#4a4a52;--ink3:#66666e;--line:#e4e4e7;--accent:#2a5bd7;--accent-ink:#ffffff;
--pick:#fff6dc;--pick-line:#efd58a;--tip:#e9f6ef;--tip-line:#b5dcc4;--note:#ecf2fd;--note-line:#bccdf2;--warn:#fdf0e6;--warn-line:#f0c7a4;
--s1:#2a78d6;--s2:#eb6834;--s3:#1baf7a;--s4:#eda100;--best:#0f7a4f;
--radius:16px;--shadow:0 1px 2px rgba(17,17,20,.05),0 4px 14px rgba(17,17,20,.05)}
@media (prefers-color-scheme:dark){:root{
--bg:#121212;--surface:#1b1b1b;--sunk:#242424;--ink:#f0f0f0;--ink2:#c8c8cc;--ink3:#a1a1a8;--line:#303033;--accent:#7aa2ff;--accent-ink:#0d0d0c;
--pick:#2b2516;--pick-line:#5b4b1f;--tip:#15271e;--tip-line:#2b5a41;--note:#172033;--note-line:#2f4470;--warn:#2d1e14;--warn-line:#6a4224;
--s1:#3987e5;--s2:#d95926;--s3:#199e70;--s4:#c98500;--best:#5fd39e;--shadow:none}}
*{box-sizing:border-box}[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;overflow-wrap:break-word}
.wrap{max-width:46rem;margin:0 auto;padding:0 16px}
a{color:var(--accent);text-decoration-thickness:1px;text-underline-offset:2px}
.icon{width:1.1em;height:1.1em;vertical-align:-.18em;flex:none}
header.hero{padding:28px 0 8px}
h1{font-weight:700;font-size:clamp(1.8rem,7vw,2.6rem);line-height:1.12;letter-spacing:-.02em;margin:0 0 10px;text-wrap:balance}
.meta{margin:0 0 14px;color:var(--ink3);font-size:.9rem}
.meta .icon{margin-right:4px}
.lead{font-size:1.1rem;line-height:1.55;color:var(--ink2);margin:0 0 18px}
.hero-art{margin:8px 0 0}
.hero-art img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:var(--radius);background:var(--sunk)}
figcaption,.caption{color:var(--ink3);font-size:.8rem;margin-top:6px}
nav.toc{margin:18px 0 6px;padding:12px 14px;border:1px solid var(--line);border-radius:12px;background:var(--surface)}
nav.toc p{margin:0 0 4px;font-size:.78rem;font-weight:700;letter-spacing:.04em;color:var(--ink3);text-transform:uppercase}
nav.toc ol{margin:0;padding-left:1.2rem;font-size:.95rem}nav.toc li{margin:2px 0}
nav.toc a{color:var(--ink2);text-decoration:none}
main{padding-bottom:12px}
section.part{margin:30px 0}
h2{font-size:1.28rem;line-height:1.3;margin:0 0 12px;letter-spacing:-.005em}
p{margin:0 0 14px}
ul,ol{padding-left:1.25rem;margin:0 0 14px}li{margin:6px 0}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;border:1px solid var(--line);border-radius:12px;background:var(--surface);margin:0 0 16px}
table{border-collapse:collapse;width:100%;font-size:.92rem}
caption{caption-side:top;text-align:left;padding:10px 12px 0;color:var(--ink3);font-size:.82rem}
th,td{padding:10px 12px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line)}
tbody tr:last-child>*{border-bottom:0}
thead th{font-size:.78rem;color:var(--ink3);font-weight:700;letter-spacing:.02em;background:var(--sunk);white-space:nowrap}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
tr.hl>*{background:var(--pick)}
.compare table{min-width:calc(9rem + var(--n)*9.5rem)}
.compare th[scope=row]{position:sticky;left:0;background:var(--surface);font-weight:600;color:var(--ink2);min-width:8rem;max-width:10rem;z-index:1}
.compare thead th{position:sticky;top:0;vertical-align:bottom;white-space:normal;color:var(--ink);font-size:.9rem;letter-spacing:0}
.compare thead th:first-child{left:0;z-index:2}
.opt{display:flex;flex-direction:column;gap:6px;min-width:8rem}
.opt img{width:56px;height:56px;border-radius:10px;object-fit:cover;background:var(--sunk)}
.opt small{color:var(--ink3);font-weight:500}
.chip{display:inline-flex;align-items:center;gap:4px;width:max-content;padding:2px 8px;border-radius:999px;font-size:.72rem;font-weight:700;background:var(--pick);color:var(--ink);border:1px solid var(--pick-line)}
.compare td.num{text-align:left}
td.best{font-weight:700;color:var(--best)}
td.best::after{content:" ✓";font-weight:700}
th.picked,td.picked{background:color-mix(in srgb,var(--pick) 60%,transparent)}
.cards{display:grid;grid-template-columns:1fr;gap:14px;margin:0 0 16px}
@media (min-width:560px){.cards{grid-template-columns:1fr 1fr}}
.card{display:flex;flex-direction:column;border:1px solid var(--line);border-radius:var(--radius);background:var(--surface);overflow:hidden;box-shadow:var(--shadow)}
.card .photo{position:relative;aspect-ratio:4/3;background:var(--sunk)}
.card .photo img{width:100%;height:100%;object-fit:cover;display:block}
.card .photo .chip{position:absolute;top:10px;left:10px}
.card .noimg{display:flex;align-items:center;justify-content:center;aspect-ratio:4/1;background:var(--sunk);color:var(--ink3);font-weight:700;font-size:1.4rem;letter-spacing:.05em}
.card .body{padding:14px 16px 16px;display:flex;flex-direction:column;gap:6px;flex:1}
.card h3{font-size:1.02rem;line-height:1.35;margin:0}
.card .price{font-size:1.15rem;font-weight:700;font-variant-numeric:tabular-nums}
.card .where{color:var(--ink3);font-size:.85rem}
.card .why{color:var(--ink2);font-size:.93rem;margin:2px 0 0}
.card ul{font-size:.88rem;color:var(--ink2);margin:2px 0 0;padding-left:1.1rem}
.card ul li{margin:2px 0}
.card .go{margin-top:auto;padding-top:8px;font-size:.88rem;font-weight:600}
.go a{display:inline-flex;align-items:center;gap:6px;text-decoration:none}
aside.callout{display:flex;gap:12px;padding:14px 16px;border-radius:14px;border:1px solid var(--note-line);background:var(--note);margin:0 0 16px}
aside.callout.tip{border-color:var(--tip-line);background:var(--tip)}
aside.callout.warning{border-color:var(--warn-line);background:var(--warn)}
aside.callout .icon{width:1.3em;height:1.3em;margin-top:2px}
aside.callout p{margin:0}aside.callout b{display:block;margin-bottom:2px}
aside.pick{border:1px solid var(--pick-line);background:var(--pick);border-radius:var(--radius);padding:16px;margin:0 0 18px;display:grid;gap:12px}
@media (min-width:560px){aside.pick.with-photo{grid-template-columns:132px 1fr}}
aside.pick img{width:100%;max-width:132px;aspect-ratio:1;object-fit:cover;border-radius:12px;display:block}
aside.pick .label{display:flex;align-items:center;gap:6px;font-size:.78rem;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--ink2);margin:0 0 4px}
aside.pick h3{margin:0 0 6px;font-size:1.12rem;line-height:1.3}
aside.pick p{margin:0 0 6px;color:var(--ink2)}
figure.photo{margin:0 0 18px}
figure.photo img{display:block;width:100%;max-height:70vh;object-fit:cover;border-radius:var(--radius);background:var(--sunk)}
.stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:0 0 16px}
@media (min-width:560px){.stats{grid-template-columns:repeat(3,minmax(0,1fr))}}
.stat{padding:14px;border-radius:14px;background:var(--surface);border:1px solid var(--line)}
.stat .v{font-size:1.45rem;font-weight:700;line-height:1.2;font-variant-numeric:tabular-nums}
.stat .l{font-size:.85rem;color:var(--ink2);margin-top:2px}
.stat .n{font-size:.78rem;color:var(--ink3);margin-top:4px}
ol.steps{list-style:none;padding:0;margin:0 0 16px;counter-reset:step}
ol.steps li{position:relative;padding:0 0 18px 44px;margin:0;counter-increment:step}
ol.steps li::before{content:counter(step);position:absolute;left:0;top:0;width:30px;height:30px;border-radius:50%;background:var(--sunk);border:1px solid var(--line);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:.85rem;color:var(--ink2)}
ol.steps li::after{content:"";position:absolute;left:15px;top:34px;bottom:4px;width:1px;background:var(--line)}
ol.steps li:last-child::after{display:none}
ol.steps .when{display:inline-block;font-size:.75rem;font-weight:700;color:var(--ink3);margin-bottom:2px}
ol.steps b{display:block}ol.steps p{margin:2px 0 0;color:var(--ink2);font-size:.95rem}
figure.chart{margin:0 0 20px;padding:14px 14px 10px;border:1px solid var(--line);border-radius:var(--radius);background:var(--surface)}
.chart-title{font-weight:700;color:var(--ink);font-size:.98rem;margin:0 0 8px}
.chart-note{color:var(--ink3);font-size:.8rem;margin:8px 0 0}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;list-style:none;padding:0;margin:0 0 10px;font-size:.82rem;color:var(--ink2)}
.legend li{display:flex;align-items:center;gap:6px;margin:0}
.key{width:12px;height:12px;border-radius:3px;display:inline-block}
.s1{--c:var(--s1)}.s2{--c:var(--s2)}.s3{--c:var(--s3)}.s4{--c:var(--s4)}
.key,.bar,.col,.dot{background:var(--c)}
.bars{display:grid;gap:12px}
.bar-label{font-size:.88rem;color:var(--ink2);margin-bottom:4px}
.bar-row{display:flex;align-items:center;min-height:18px;margin:2px 0;padding-right:5rem}
.bar-track{flex:1;min-width:0}
.bar{display:block;position:relative;height:16px;min-width:2px;border-radius:0 4px 4px 0}
.bar-value{position:absolute;left:calc(100% + 8px);top:50%;transform:translateY(-50%);font-size:.82rem;color:var(--ink);font-variant-numeric:tabular-nums;white-space:nowrap}
.bar-none{font-size:.8rem;color:var(--ink3)}
.columns{position:relative;height:220px;margin:8px 0 34px 44px}
.columns .grid{position:absolute;inset:0}
.tick{position:absolute;left:0;right:0;border-top:1px solid var(--line)}
.tick span{position:absolute;right:calc(100% + 6px);top:-.6em;font-size:.72rem;color:var(--ink3);white-space:nowrap}
.col-plot{position:absolute;inset:0;display:flex;align-items:stretch;gap:6px}
.col-group{flex:1;display:flex;flex-direction:column;min-width:0;position:relative}
.col-bars{flex:1;display:flex;align-items:flex-end;justify-content:center;gap:2px}
.col{display:block;width:100%;max-width:24px;border-radius:4px 4px 0 0;min-height:1px}
.col-gap{width:100%;max-width:24px}
.col-label{position:absolute;left:0;right:0;top:calc(100% + 6px);font-size:.72rem;color:var(--ink3);text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.linechart{display:grid;grid-template-columns:auto 1fr;grid-template-rows:200px auto;column-gap:8px}
.y-axis{position:relative;min-width:2.4rem}
.y-tick{position:absolute;right:0;transform:translateY(-50%);font-size:.72rem;color:var(--ink3);white-space:nowrap}
.plot{position:relative}
.plot svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.gridline{stroke:var(--line);stroke-width:1;vector-effect:non-scaling-stroke}
.line{fill:none;stroke:var(--c);stroke-width:2;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}
.line.s1{stroke:var(--s1)}.line.s2{stroke:var(--s2)}.line.s3{stroke:var(--s3)}.line.s4{stroke:var(--s4)}
.dot{position:absolute;width:10px;height:10px;border-radius:50%;transform:translate(-50%,-50%);box-shadow:0 0 0 2px var(--surface)}
.x-axis{grid-column:2;position:relative;height:1.6rem}
.x-tick{position:absolute;top:6px;transform:translateX(-50%);font-size:.72rem;color:var(--ink3);white-space:nowrap}
.x-tick:first-child{transform:none}.x-tick:last-child{transform:translateX(-100%)}
.latest{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:.82rem;color:var(--ink2);margin:4px 0 0}
details.data{margin-top:10px;font-size:.85rem}
details.data summary{cursor:pointer;color:var(--ink3)}
details.data .scroll{margin:8px 0 0}
.sources ol{font-size:.9rem;color:var(--ink2)}
.sources li{margin:6px 0}
.sources .host{color:var(--ink3);font-size:.82rem}
footer.end{margin:32px auto 0;padding-bottom:40px}
.share{border:1px solid var(--line);border-radius:var(--radius);background:var(--surface);padding:16px;margin:0 0 18px}
.share p{margin:0 0 10px;color:var(--ink2);font-size:.92rem}
.share .private{display:flex;gap:8px;align-items:flex-start}
.actions{display:flex;flex-wrap:wrap;gap:8px}
button{font:inherit;font-size:.95rem;font-weight:600;padding:10px 18px;min-height:44px;border-radius:999px;border:1px solid var(--line);background:var(--surface);color:var(--ink);cursor:pointer;display:inline-flex;align-items:center;gap:8px}
button.primary{background:var(--ink);color:var(--bg);border-color:var(--ink)}
#sharelink{width:100%;font:inherit;font-size:.88rem;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--sunk);color:var(--ink);margin:0 0 10px}
#sharenote{margin:10px 0 0;font-size:.85rem;color:var(--ink3);min-height:1em}
.madeby{color:var(--ink3);font-size:.82rem;margin:0}
@media (min-width:720px){header.hero{padding-top:48px}body{font-size:18px}}
@media print{
:root{--bg:#fff;--surface:#fff;--sunk:#f4f4f4;--ink:#000;--ink2:#222;--ink3:#555;--line:#ccc;--shadow:none}
body{font-size:11pt}.share,nav.toc,details.data summary{display:none}
details.data>*{display:block}
section.part,figure,aside,.card,.stat,tr{break-inside:avoid}
a{color:inherit}a[href^="http"]::after{content:" (" attr(href) ")";font-size:.8em;color:#555;word-break:break-all}
.scroll{overflow:visible;border:0}.compare table{min-width:0}}
`;

/** `pageCss`'s own series colours, for a kit colour that cannot be made to read. */
const seriesDefaults = {
  light: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100"],
  dark: ["#3987e5", "#d95926", "#199e70", "#c98500"],
} as const;

/** A font name as CSS takes it, quoted, with nothing in it that could end the rule. */
function face(name: string) {
  return `"${name.replaceAll(/["\\<>;{}]/gu, "")}"`;
}

/** A colour that reads on this ground at this floor: theirs, its readable shade, or the default. */
function readable(
  color: string,
  ground: string,
  floor: number,
  otherwise: string
) {
  const clamped = clampBrandColor({ color, ground, floor });
  return clamped.ok ? `#${clamped.color}` : otherwise;
}

/**
 * A team kit's look on a hosted page (field round 2, B9; TMK7): the page's CSS variables set from
 * the kit's colour roles after `pageCss` (the light ones only where the reader is not in dark), every ink brought to 4.5:1 and every series mark to 3:1
 * on its own ground in both themes, and the kit's fonts first with the system ones behind them,
 * since a page loads nothing. The dark theme keeps its grounds and takes only the kit's accents,
 * each lightened until it reads. Font names arrive checked by the kit's schema. Pure.
 */
export function brandCss(kit: {
  readonly colors: SchemeColors;
  readonly fonts: { readonly heading: string; readonly body: string };
}) {
  const { colors } = kit;
  const surface = "FFFFFF";
  const darkSurface = "1B1B1B";
  const lightInk = readable(
    colors.dk1,
    colors.lt1,
    contrastFloor.body,
    "#18181b"
  );
  const link = readable(colors.hlink, surface, contrastFloor.body, "#2a5bd7");
  const linkOnPaper = readable(
    link.slice(1),
    colors.lt1,
    contrastFloor.body,
    link
  );
  const accentInk =
    contrast(linkOnPaper.slice(1), "FFFFFF") >=
    contrast(linkOnPaper.slice(1), "000000")
      ? "#ffffff"
      : "#000000";
  const series = (["accent1", "accent2", "accent3", "accent4"] as const).map(
    (slot, at) =>
      `--s${String(at + 1)}:${readable(colors[slot], surface, contrastFloor.large, seriesDefaults.light[at] ?? "#2a78d6")}`
  );
  const darkSeries = (
    ["accent1", "accent2", "accent3", "accent4"] as const
  ).map(
    (slot, at) =>
      `--s${String(at + 1)}:${readable(colors[slot], darkSurface, contrastFloor.large, seriesDefaults.dark[at] ?? "#3987e5")}`
  );
  return `
@media not all and (prefers-color-scheme:dark){:root{--bg:#${colors.lt1};--surface:#${surface};--sunk:#${colors.lt2};--ink:${lightInk};--accent:${linkOnPaper};--accent-ink:${accentInk};${series.join(";")}}}
@media (prefers-color-scheme:dark){:root{--accent:${readable(colors.hlink, darkSurface, contrastFloor.body, "#7aa2ff")};--accent-ink:#0d0d0c;${darkSeries.join(";")}}}
body{font-family:${face(kit.fonts.body)},-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
h1,h2,h3{font-family:${face(kit.fonts.heading)},-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
`;
}
