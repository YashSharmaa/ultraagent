/**
 * "What can you do?" as pictures (GAP-33, decision FI10): one card per group, each a heading, a
 * line saying what the group means, and what is in it, on a band of its own colour. Drawn as SVG
 * of our own, with nothing in it that reaches outside, so it rasterises anywhere, browser or not.
 * The words go with the pictures as their caption, for a screen reader (master plan N26). Pure.
 */
import type { GuideGroup } from "../turn/abilities";
import type { VisualMark } from "../brand/mark";

const width = 720;
const headerHeight = 132;
const rowHeight = 46;
const lineChars = 46;

const bands: Readonly<Record<GuideGroup["kind"], string>> = {
  on_my_own: "#e6f2ea",
  needs_your_ok: "#eaeefb",
  needs_a_connection: "#fbf0e1",
  not_where_you_are: "#efeff2",
};

const inks: Readonly<Record<GuideGroup["kind"], string>> = {
  on_my_own: "#1f5c3d",
  needs_your_ok: "#2f4aa8",
  needs_a_connection: "#8a5214",
  not_where_you_are: "#5c5c66",
};

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** An item in at most two lines, broken at a space, so nothing is cut mid-word. */
function linesOf(text: string): readonly string[] {
  if (text.length <= lineChars) return [text];
  const cut = text.lastIndexOf(" ", lineChars);
  const at = cut > 0 ? cut : lineChars;
  const rest = text.slice(at).trim();
  return [
    text.slice(0, at),
    rest.length <= lineChars ? rest : `${rest.slice(0, lineChars - 1)}…`,
  ];
}

/** One group as a card. Its rows grow with what is in it, and the mark goes in the corner. */
export function guideCardSvg(group: GuideGroup, mark?: VisualMark) {
  const rows = group.items.slice(0, 10).map(linesOf);
  const lines = rows.reduce((sum, row) => sum + row.length, 0);
  const height =
    headerHeight + lines * 30 + rows.length * (rowHeight - 30) + 56;
  const band = bands[group.kind];
  const ink = inks[group.kind];
  let y = headerHeight + 18;
  const drawn = rows.map((row) => {
    const top = y;
    const text = row
      .map(
        (line, index) =>
          `<text x="70" y="${String(top + 10 + index * 30)}" font-size="22" fill="#1c1c1e">${escaped(line)}</text>`
      )
      .join("");
    y += row.length * 30 + (rowHeight - 30);
    return `<circle cx="44" cy="${String(top + 2)}" r="7" fill="${ink}"/>${text}`;
  });
  return [
    `<svg width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}" font-family="Helvetica, Arial, sans-serif">`,
    `<rect width="100%" height="100%" rx="0" fill="#ffffff"/>`,
    `<rect width="100%" height="${String(headerHeight)}" fill="${band}"/>`,
    `<text x="32" y="62" font-size="34" font-weight="700" fill="${ink}">${escaped(group.heading)}</text>`,
    `<text x="32" y="102" font-size="20" fill="#3a3a40">${escaped(group.line)}</text>`,
    ...drawn,
    mark === undefined
      ? ""
      : `<text x="${String(width - 24)}" y="${String(height - 18)}" text-anchor="end" font-size="13" fill="#9a9aa2">${escaped(mark.line)}</text>`,
    "</svg>",
  ].join("");
}
