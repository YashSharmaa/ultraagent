"""
The product's name drawn as one outline in the world's display face (face round, decision FCS4), so
the app's server-rendered pages can set the name in Ultra Display without fetching a web font
(the sign-up page's budget, decisions PO6 and TV1). It writes `core/brand/name-outline.ts`: the
name in capitals at the instance the landing page sets (width 100, weight 800, tracking -0.04 em,
decisions FCW29 and FCS22), as one SVG path for the whole name and one for each half where the name
splits at its second capital (FCW30), shaped by HarfBuzz so the face's own kerning holds, and the
SHA-256 of the name it drew, which `tests/brand/world-page.test.ts` checks against `product.name`.
A rename fails that test until this is run again.

Run (needs fontTools and uharfbuzz, both MIT; any folder works for them, the repo gains neither):

    python3 -m pip install --target /tmp/name-tools fonttools uharfbuzz brotli
    PYTHONPATH=/tmp/name-tools python3 scripts/render-name-outline.py

The name is read from `config/control-plane.ts`, as `tools/policy-checks/brand.ts` reads it.
"""

import hashlib
import io
import pathlib
import re

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
FONT = ROOT / "public/fonts/ultra-display.woff2"
OUT = ROOT / "core/brand/name-outline.ts"
INSTANCE = {"wdth": 100, "wght": 800}
TRACKING = -0.04


def configured_name() -> str:
    source = (ROOT / "config/control-plane.ts").read_text()
    found = re.search(r'\bproduct:\s*\{\s*name:\s*"([^"\n]+)"', source)
    if found is None:
        raise SystemExit("No product.name in config/control-plane.ts")
    return found.group(1)


def halves(name: str) -> list[str]:
    """The name split at its second capital, as the landing page splits it (FCW30); else whole."""
    found = re.match(r"^(.[^A-Z]*)([A-Z].*)$", name)
    return [found.group(1), found.group(2)] if found else [name]


def draw(text: str, variable: TTFont, static: TTFont) -> dict:
    upem = variable["head"].unitsPerEm
    # HarfBuzz shapes on the variable font itself, at the instance, so kerning and widths match.
    data = io.BytesIO()
    variable.flavor = None
    variable.save(data)
    font = hb.Font(hb.Face(hb.Blob(data.getvalue())))
    font.set_variations(INSTANCE)
    buffer = hb.Buffer()
    buffer.add_str(text)
    buffer.guess_segment_properties()
    hb.shape(font, buffer, {"kern": True, "liga": True})

    glyph_set = static.getGlyphSet()
    order = static.getGlyphOrder()
    bounds_table = static["glyf"]
    tracking = round(TRACKING * upem)

    pen = SVGPathPen(glyph_set, lambda value: str(round(value)))
    x = 0
    left = None
    right = 0
    top = 0
    bottom = 0
    for index, (info, position) in enumerate(
        zip(buffer.glyph_infos, buffer.glyph_positions)
    ):
        glyph = order[info.codepoint]
        record = bounds_table[glyph]
        record.recalcBounds(bounds_table)
        if hasattr(record, "xMin"):
            if left is None:
                left = x + position.x_offset + record.xMin
            right = x + position.x_offset + record.xMax
            top = max(top, record.yMax)
            bottom = min(bottom, record.yMin)
        # Font units are y up and SVG is y down: flip, and move the glyph to its place.
        glyph_set[glyph].draw(
            TransformPen(pen, (1, 0, 0, -1, x + position.x_offset, -position.y_offset))
        )
        x += position.x_advance + (tracking if index < len(buffer.glyph_infos) - 1 else 0)

    left = left or 0
    return {
        "viewBox": f"{left} {-top} {right - left} {top - bottom}",
        "width": right - left,
        "height": top - bottom,
        "path": pen.getCommands(),
    }


def entry(drawn: dict, indent: str) -> str:
    return (
        f'{indent}viewBox: "{drawn["viewBox"]}",\n'
        f'{indent}width: {drawn["width"]},\n'
        f'{indent}height: {drawn["height"]},\n'
        f'{indent}path: "{drawn["path"]}",\n'
    )


def main() -> None:
    name = configured_name()
    variable = TTFont(FONT)
    static = instantiateVariableFont(TTFont(FONT), INSTANCE)
    upem = variable["head"].unitsPerEm
    whole = draw(name.upper(), variable, static)
    parts = [draw(part.upper(), variable, static) for part in halves(name)]
    digest = hashlib.sha256(name.encode()).hexdigest()
    halves_ts = "".join(f"    {{\n{entry(part, '      ')}    }},\n" for part in parts)
    OUT.write_text(
        f"""/**
 * The product's name in capitals as outlines in Ultra Display (Hubot Sans, OFL 1.1), at the landing
 * page's instance: width 100, weight 800, tracking -0.04 em, kerned (FCW29). `halves` is the name
 * split at its second capital, as the landing page splits it round the plush (FCW30). Written by
 * `scripts/render-name-outline.py` (decisions FCS4 and FCS22); do not edit. `nameSha256` is the
 * SHA-256 of the name it drew, which a test checks against `product.name`, so a rename asks for a
 * re-run. Each view box is the ink's own bounds in font units (the baseline at 0).
 */
export const nameOutline = {{
  nameSha256: "{digest}",
  unitsPerEm: {upem},
{entry(whole, "  ")}  halves: [
{halves_ts}  ],
}} as const;
"""
    )
    print(f"{OUT.relative_to(ROOT)}: {len(whole['path'])} characters, {whole['width']} x {whole['height']} units, {len(parts)} halves")


if __name__ == "__main__":
    main()
