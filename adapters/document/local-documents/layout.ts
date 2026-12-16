/**
 * Where things sit in an Office file and how they are drawn, read from its XML for the design lint
 * (field round 1, B3; decision DLT1): every box on a slide with its words, sizes, colours and fill,
 * inheriting from its layout, master and theme as PowerPoint does; a Word file's heading levels,
 * run colours on their shading, and left rules; a workbook's used cell styles. Read with the same
 * well-formed parts `readback.ts` already validated, by plain matching, because only what a
 * renderer could place matters here. Nothing it cannot read becomes a finding: an unknown colour
 * or size is left out, never guessed.
 */
import type {
  DesignLayout,
  LaidBox,
  LaidParagraph,
  LaidRun,
  LaidSlide,
} from "@core/ports/design-layout";
import { chartOfPart } from "./charts";

const emuPerPt = 12_700;

function attr(tag: string, name: string) {
  return new RegExp(`\\s${name}="([^"]*)"`, "u").exec(tag)?.[1];
}

function num(value: string | undefined) {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Every element `<tag ...>...</tag>` at any depth, outermost first, without nesting the same. */
function blocks(xml: string, tag: string) {
  const out: string[] = [];
  const open = new RegExp(`<${tag}(?=[\\s>/])`, "gu");
  const close = `</${tag}>`;
  let match: RegExpExecArray | null;
  while ((match = open.exec(xml)) !== null) {
    const start = match.index;
    const selfClose = xml.indexOf(">", start);
    if (selfClose !== -1 && xml[selfClose - 1] === "/") continue;
    let depth = 1;
    let at = selfClose + 1;
    while (depth > 0) {
      const nextOpen = xml
        .slice(at)
        .search(new RegExp(`<${tag}(?=[\\s>])`, "u"));
      const nextClose = xml.indexOf(close, at);
      if (nextClose === -1) return out;
      if (nextOpen !== -1 && at + nextOpen < nextClose) {
        const end = xml.indexOf(">", at + nextOpen);
        // A nested element that closes itself opens nothing.
        if (xml[end - 1] !== "/") depth += 1;
        at = end + 1;
      } else {
        depth -= 1;
        at = nextClose + close.length;
      }
    }
    out.push(xml.slice(start, at));
    open.lastIndex = at;
  }
  return out;
}

function first(xml: string, tag: string) {
  return blocks(xml, tag)[0];
}

function decode(value: string) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

// Colours -----------------------------------------------------------------------------------------

interface Palette {
  /** Theme slot to hex: dk1, lt1, dk2, lt2, accent1..6, hlink, folHlink. */
  readonly scheme: ReadonlyMap<string, string>;
  /** The master's map from bg1/tx1/bg2/tx2 to theme slots. */
  readonly map: ReadonlyMap<string, string>;
}

function themeScheme(theme: string | undefined) {
  const scheme = new Map<string, string>();
  const clr = theme === undefined ? undefined : first(theme, "a:clrScheme");
  if (!clr) return scheme;
  for (const slot of [
    "dk1",
    "lt1",
    "dk2",
    "lt2",
    "accent1",
    "accent2",
    "accent3",
    "accent4",
    "accent5",
    "accent6",
    "hlink",
    "folHlink",
  ]) {
    const part = first(clr, `a:${slot}`);
    if (!part) continue;
    const rgb = /<a:srgbClr\s[^>]*val="([0-9A-Fa-f]{6})"/u.exec(part)?.[1];
    const sys = /<a:sysClr\s[^>]*lastClr="([0-9A-Fa-f]{6})"/u.exec(part)?.[1];
    const hex = rgb ?? sys;
    if (hex) scheme.set(slot, hex.toUpperCase());
  }
  return scheme;
}

function colourMap(master: string | undefined) {
  const map = new Map<string, string>([
    ["bg1", "lt1"],
    ["tx1", "dk1"],
    ["bg2", "lt2"],
    ["tx2", "dk2"],
  ]);
  const tag =
    master === undefined
      ? undefined
      : /<p:clrMap\s[^>]*\/?>/u.exec(master)?.[0];
  if (tag) {
    for (const key of ["bg1", "tx1", "bg2", "tx2"]) {
      const value = attr(tag, key);
      if (value) map.set(key, value);
    }
  }
  return map;
}

/** The first colour in a fill, as hex, through the theme where it names a slot. */
function colourIn(xml: string | undefined, palette: Palette) {
  if (!xml) return undefined;
  const rgb = /<a:srgbClr\s[^>]*val="([0-9A-Fa-f]{6})"/u.exec(xml)?.[1];
  if (rgb) return rgb.toUpperCase();
  const named = /<a:schemeClr\s[^>]*val="([A-Za-z0-9]+)"/u.exec(xml)?.[1];
  if (named) {
    const slot = palette.map.get(named) ?? named;
    return palette.scheme.get(slot);
  }
  const sys = /<a:sysClr\s[^>]*lastClr="([0-9A-Fa-f]{6})"/u.exec(xml)?.[1];
  return sys?.toUpperCase();
}

/** A solid fill on an element's own properties, not on its outline. Undefined when none or not solid. */
function ownFill(spPr: string | undefined, palette: Palette) {
  if (!spPr) return undefined;
  const bare = spPr.replaceAll(/<a:ln[\s>][\s\S]*?<\/a:ln>/gu, "");
  if (/<a:noFill\/>/u.test(bare.split("<a:solidFill")[0] ?? ""))
    return undefined;
  const solid = first(bare, "a:solidFill");
  return solid ? colourIn(solid, palette) : undefined;
}

// Slides ----------------------------------------------------------------------------------------

interface Frame {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

function frameOf(xml: string): Frame | undefined {
  const off = /<a:off\s[^>]*\/>/u.exec(xml)?.[0];
  const ext = /<a:ext\s[^>]*cx="[^"]*"[^>]*\/>/u.exec(xml)?.[0];
  if (!off || !ext) return undefined;
  const x = num(attr(off, "x"));
  const y = num(attr(off, "y"));
  const w = num(attr(ext, "cx"));
  const h = num(attr(ext, "cy"));
  if (x === undefined || y === undefined || w === undefined || h === undefined)
    return undefined;
  return { x: x / emuPerPt, y: y / emuPerPt, w: w / emuPerPt, h: h / emuPerPt };
}

interface Placeholder {
  readonly type: string;
  readonly idx: string | undefined;
}

function placeholderOf(element: string): Placeholder | undefined {
  const tag = /<p:ph(?:\s[^>]*)?\/?>/u.exec(element)?.[0];
  if (!tag) return undefined;
  return { type: attr(tag, "type") ?? "body", idx: attr(tag, "idx") };
}

/** A placeholder's box on a layout or master, by type first and then by index. */
function inheritedFrame(
  ph: Placeholder,
  parts: readonly (string | undefined)[]
) {
  for (const part of parts) {
    if (!part) continue;
    for (const element of blocks(part, "p:sp")) {
      const theirs = placeholderOf(element);
      if (!theirs) continue;
      const same =
        theirs.type === ph.type ||
        (ph.idx !== undefined && theirs.idx === ph.idx) ||
        (ph.type === "ctrTitle" && theirs.type === "title");
      if (!same) continue;
      const frame = frameOf(first(element, "p:spPr") ?? "");
      if (frame) return frame;
    }
  }
  return undefined;
}

/** The size in points a master gives a placeholder kind's first level, if it says. */
function masterSize(master: string | undefined, ph: Placeholder | undefined) {
  if (!master) return undefined;
  const style =
    ph && (ph.type === "title" || ph.type === "ctrTitle")
      ? first(master, "p:titleStyle")
      : ph
        ? first(master, "p:bodyStyle")
        : first(master, "p:otherStyle");
  const lvl = style ? first(style, "a:lvl1pPr") : undefined;
  const sz = lvl ? /<a:defRPr\s[^>]*sz="(\d+)"/u.exec(lvl)?.[1] : undefined;
  return sz === undefined ? undefined : Number(sz) / 100;
}

function paragraphsOf(
  txBody: string,
  palette: Palette,
  defaults: {
    readonly sizePt: number | undefined;
    readonly bullet: boolean;
    readonly color: string | undefined;
  }
): LaidParagraph[] {
  const scale = num(
    /<a:normAutofit\s[^>]*fontScale="(\d+)"/u.exec(txBody)?.[1]
  );
  const factor = scale === undefined ? 1 : scale / 100_000;
  return blocks(txBody, "a:p").map((paragraph) => {
    const pPr =
      first(paragraph, "a:pPr") ??
      /<a:pPr(?:\s[^>]*)?\/>/u.exec(paragraph)?.[0] ??
      "";
    const bullet = /<a:buNone\/>/u.test(pPr)
      ? false
      : /<a:buChar\s|<a:buAutoNum\s|<a:buBlip>/u.test(pPr) || defaults.bullet;
    const runs = blocks(paragraph, "a:r");
    const texts = runs.map((run) =>
      decode(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/u.exec(run)?.[1] ?? "")
    );
    const sizes: number[] = [];
    let bold = false;
    let color: string | undefined;
    let spaced = false;
    for (const run of runs) {
      const rPr =
        /<a:rPr(?:\s[^>]*)?(?:\/>|>[\s\S]*?<\/a:rPr>)/u.exec(run)?.[0] ?? "";
      const sz = num(attr(rPr.split(">")[0] ?? "", "sz"));
      if (sz !== undefined) sizes.push((sz / 100) * factor);
      if (attr(rPr.split(">")[0] ?? "", "b") === "1") bold = true;
      const spc = num(attr(rPr.split(">")[0] ?? "", "spc"));
      if (spc !== undefined && spc > 0) spaced = true;
      color ??= colourIn(first(rPr, "a:solidFill"), palette);
    }
    const lnPct = num(
      /<a:lnSpc>\s*<a:spcPct\s[^>]*val="(\d+)"/u.exec(pPr)?.[1]
    );
    const before = num(
      /<a:spcBef>\s*<a:spcPts\s[^>]*val="(\d+)"/u.exec(pPr)?.[1]
    );
    const after = num(
      /<a:spcAft>\s*<a:spcPts\s[^>]*val="(\d+)"/u.exec(pPr)?.[1]
    );
    const size =
      sizes.length > 0
        ? Math.max(...sizes)
        : defaults.sizePt === undefined
          ? undefined
          : defaults.sizePt * factor;
    return {
      text: texts.join(""),
      sizePt: size,
      bold,
      color: color ?? defaults.color,
      bullet,
      spaced,
      lineSpacing: lnPct === undefined ? undefined : lnPct / 100_000,
      spaceBeforePt: before === undefined ? undefined : before / 100,
      spaceAfterPt: after === undefined ? undefined : after / 100,
    };
  });
}

function insetsOf(bodyPr: string): readonly [number, number, number, number] {
  const read = (name: string, fallback: number) =>
    (num(attr(bodyPr, name)) ?? fallback) / emuPerPt;
  return [
    read("lIns", 91_440),
    read("tIns", 45_720),
    read("rIns", 91_440),
    read("bIns", 45_720),
  ];
}

function backgroundOf(part: string | undefined, palette: Palette) {
  if (!part) return undefined;
  const bg = first(part, "p:bg");
  if (!bg) return undefined;
  const bgPr = first(bg, "p:bgPr");
  if (bgPr) {
    if (/<a:(?:gradFill|blipFill|pattFill)[\s>]/u.test(bgPr)) return null;
    return colourIn(first(bgPr, "a:solidFill"), palette) ?? null;
  }
  const ref =
    first(bg, "p:bgRef") ??
    /<p:bgRef\s[^>]*>[\s\S]*?<\/p:bgRef>/u.exec(bg)?.[0];
  return ref ? (colourIn(ref, palette) ?? null) : undefined;
}

function relTarget(rels: string | undefined, type: string) {
  if (!rels) return undefined;
  for (const rel of rels.match(/<Relationship\s[^>]*\/?>/gu) ?? []) {
    if ((attr(rel, "Type") ?? "").endsWith(`/${type}`))
      return attr(rel, "Target");
  }
  return undefined;
}

/** The target of the relationship a part names by its id, such as a slide's `rId1`. */
function relTargetOfId(rels: string | undefined, id: string) {
  if (!rels) return undefined;
  for (const rel of rels.match(/<Relationship\s[^>]*\/?>/gu) ?? []) {
    if (attr(rel, "Id") === id) return attr(rel, "Target");
  }
  return undefined;
}

function resolvePart(from: string, target: string) {
  // A target from the package's root, as a deck's chart is linked: "/ppt/charts/chart1.xml".
  if (target.startsWith("/")) return target.slice(1);
  const base = from.split("/").slice(0, -1);
  for (const piece of target.split("/")) {
    if (piece === "..") base.pop();
    else if (piece !== ".") base.push(piece);
  }
  return base.join("/");
}

function relsPathOf(part: string) {
  const pieces = part.split("/");
  const name = pieces.pop() ?? "";
  return [...pieces, "_rels", `${name}.rels`].join("/");
}

function laidSlide(
  xml: ReadonlyMap<string, string>,
  name: string,
  number: number,
  size: { width: number; height: number }
): LaidSlide {
  const slide = xml.get(name) ?? "";
  const layoutTarget = relTarget(xml.get(relsPathOf(name)), "slideLayout");
  const layoutPath = layoutTarget ? resolvePart(name, layoutTarget) : undefined;
  const layout = layoutPath ? xml.get(layoutPath) : undefined;
  const masterTarget = layoutPath
    ? relTarget(xml.get(relsPathOf(layoutPath)), "slideMaster")
    : undefined;
  const masterPath =
    layoutPath && masterTarget
      ? resolvePart(layoutPath, masterTarget)
      : undefined;
  const master = masterPath ? xml.get(masterPath) : undefined;
  const themeTarget = masterPath
    ? relTarget(xml.get(relsPathOf(masterPath)), "theme")
    : undefined;
  const theme =
    masterPath && themeTarget
      ? xml.get(resolvePart(masterPath, themeTarget))
      : xml.get("ppt/theme/theme1.xml");
  const palette: Palette = {
    scheme: themeScheme(theme),
    map: colourMap(master),
  };
  const textDefault = colourIn('<a:schemeClr val="tx1"/>', palette);
  let background: string | null | undefined = backgroundOf(slide, palette);
  if (background === undefined) background = backgroundOf(layout, palette);
  if (background === undefined) background = backgroundOf(master, palette);
  if (background === undefined)
    background = colourIn('<a:schemeClr val="bg1"/>', palette) ?? "FFFFFF";

  const tree = first(slide, "p:spTree") ?? "";
  const boxes: LaidBox[] = [];
  const pieces = [
    ...tree.matchAll(/<p:(sp|graphicFrame|pic|cxnSp)(?=[\s>])/gu),
  ];
  for (const piece of pieces) {
    const kindTag = piece[1] ?? "sp";
    const element = blocks(tree.slice(piece.index), `p:${kindTag}`)[0];
    if (!element) continue;
    const ph = placeholderOf(element);
    // Inside a group, positions are the group's; read as they are, which may misplace them.
    if (kindTag === "graphicFrame") {
      const frame = frameOf(first(element, "p:xfrm") ?? "");
      if (!frame) continue;
      const isTable = /<a:tbl[\s>]/u.test(element);
      // A chart box's chart, from the part its own link names (SXSY1-10).
      const chartId = isTable
        ? undefined
        : /<c:chart\s[^>]*?r:id="([^"]+)"/u.exec(element)?.[1];
      const chartTarget =
        chartId === undefined
          ? undefined
          : relTargetOfId(xml.get(relsPathOf(name)), chartId);
      const chartPart =
        chartTarget === undefined
          ? undefined
          : xml.get(resolvePart(name, chartTarget));
      boxes.push({
        kind: isTable ? "table" : "chart",
        ...frame,
        paragraphs: [],
        chart: chartPart === undefined ? undefined : chartOfPart(chartPart),
      });
      continue;
    }
    if (kindTag === "pic") {
      const frame = frameOf(first(element, "p:spPr") ?? "");
      if (frame) boxes.push({ kind: "picture", ...frame, paragraphs: [] });
      continue;
    }
    const spPr = first(element, "p:spPr");
    const frame =
      frameOf(spPr ?? "") ??
      (ph ? inheritedFrame(ph, [layout, master]) : undefined);
    if (!frame) continue;
    const geometry = /<a:prstGeom\s[^>]*prst="([^"]+)"/u.exec(spPr ?? "")?.[1];
    const txBody = first(element, "p:txBody");
    const isLine = kindTag === "cxnSp" || geometry === "line";
    const lineColour = isLine
      ? colourIn(first(first(spPr ?? "", "a:ln") ?? "", "a:solidFill"), palette)
      : undefined;
    const fill = isLine ? lineColour : ownFill(spPr, palette);
    const bodyPr = txBody
      ? (/<a:bodyPr(?:\s[^>]*)?(?:\/>|>[\s\S]*?<\/a:bodyPr>)/u.exec(
          txBody
        )?.[0] ?? "")
      : "";
    const isBodyPh =
      ph !== undefined && (ph.type === "body" || ph.type === "obj");
    const paragraphs = txBody
      ? paragraphsOf(txBody, palette, {
          sizePt: masterSize(master, ph) ?? (ph ? undefined : 18),
          bullet: isBodyPh,
          color: textDefault,
        })
      : [];
    const anchor = attr(bodyPr.split(">")[0] ?? "", "anchor");
    boxes.push({
      kind: isLine
        ? "line"
        : paragraphs.some((p) => p.text.trim() !== "")
          ? "text"
          : "shape",
      ...frame,
      fill: fill ?? undefined,
      placeholder: ph?.type,
      paragraphs,
      insets: insetsOf(bodyPr.split(">")[0] ?? ""),
      growsToFit: /<a:spAutoFit\/>/u.test(bodyPr),
      anchor: anchor === "ctr" ? "middle" : anchor === "b" ? "bottom" : "top",
    });
  }
  return { number, ...size, background: background ?? undefined, boxes };
}

export function pptxLayout(
  xml: ReadonlyMap<string, string>,
  slides: readonly string[]
): DesignLayout {
  const sldSz =
    /<p:sldSz\s[^>]*\/>/u.exec(xml.get("ppt/presentation.xml") ?? "")?.[0] ??
    "";
  const size = {
    width: (num(attr(sldSz, "cx")) ?? 12_192_000) / emuPerPt,
    height: (num(attr(sldSz, "cy")) ?? 6_858_000) / emuPerPt,
  };
  return {
    format: "pptx",
    slides: slides.map((name, at) => laidSlide(xml, name, at + 1, size)),
  };
}

// Word ------------------------------------------------------------------------------------------

interface WordStyle {
  readonly color?: string | undefined;
  readonly sizePt?: number | undefined;
  readonly level?: number | undefined;
  readonly basedOn?: string | undefined;
}

function wordStyles(styles: string | undefined) {
  const out = new Map<string, WordStyle>();
  if (!styles) return out;
  for (const style of blocks(styles, "w:style")) {
    const id = attr(style.split(">")[0] ?? "", "w:styleId");
    if (!id) continue;
    const rPr = first(style, "w:rPr") ?? "";
    const color = /<w:color\s[^>]*w:val="([0-9A-Fa-f]{6})"/u.exec(rPr)?.[1];
    const sz = num(/<w:sz\s[^>]*w:val="(\d+)"/u.exec(rPr)?.[1]);
    const outline = num(/<w:outlineLvl\s[^>]*w:val="(\d+)"/u.exec(style)?.[1]);
    const heading =
      /^Heading(\d)$/iu.exec(id)?.[1] ??
      /^heading (\d)$/iu.exec(
        /<w:name\s[^>]*w:val="([^"]*)"/u.exec(style)?.[1] ?? ""
      )?.[1];
    out.set(id, {
      color: color?.toUpperCase(),
      sizePt: sz === undefined ? undefined : sz / 2,
      level:
        id === "Title"
          ? 0
          : heading !== undefined
            ? Number(heading)
            : outline !== undefined
              ? outline + 1
              : undefined,
      basedOn: /<w:basedOn\s[^>]*w:val="([^"]*)"/u.exec(style)?.[1],
    });
  }
  return out;
}

function styleChain(
  styles: ReadonlyMap<string, WordStyle>,
  id: string | undefined
) {
  const chain: WordStyle[] = [];
  let at = id;
  for (let depth = 0; at !== undefined && depth < 6; depth += 1) {
    const style = styles.get(at);
    if (!style) break;
    chain.push(style);
    at = style.basedOn;
  }
  return chain;
}

export function docxLayout(xml: ReadonlyMap<string, string>): DesignLayout {
  const body = xml.get("word/document.xml") ?? "";
  const styles = wordStyles(xml.get("word/styles.xml"));
  const defaults =
    first(xml.get("word/styles.xml") ?? "", "w:docDefaults") ?? "";
  const defaultSize = num(/<w:sz\s[^>]*w:val="(\d+)"/u.exec(defaults)?.[1]);
  const page =
    /<w:background\s[^>]*w:color="([0-9A-Fa-f]{6})"/u
      .exec(body)?.[1]
      ?.toUpperCase() ?? "FFFFFF";
  const headings: number[] = [];
  const runs: LaidRun[] = [];
  let leftRules = 0;
  const cells = blocks(body, "w:tc");
  const cellShade = (paragraph: string) => {
    for (const cell of cells) {
      if (!cell.includes(paragraph)) continue;
      const shade =
        /<w:tcPr>[\s\S]*?<w:shd\s[^>]*w:fill="([0-9A-Fa-f]{6})"/u.exec(
          cell
        )?.[1];
      return shade?.toUpperCase();
    }
    return undefined;
  };
  for (const paragraph of blocks(body, "w:p")) {
    const pPr = first(paragraph, "w:pPr") ?? "";
    const styleId = /<w:pStyle\s[^>]*w:val="([^"]*)"/u.exec(pPr)?.[1];
    const chain = styleChain(styles, styleId);
    const level = chain.find((style) => style.level !== undefined)?.level;
    const words = [...paragraph.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/gu)]
      .map((match) => decode(match[1] ?? ""))
      .join("");
    if (level !== undefined && words.trim() !== "") headings.push(level);
    const left = /<w:pBdr>[\s\S]*?<w:left\s[^>]*\/>/u.exec(pPr)?.[0];
    if (left) {
      const tag = /<w:left\s[^>]*\/>/u.exec(left)?.[0] ?? "";
      const sz = num(attr(tag, "w:sz")) ?? 0;
      const colour = attr(tag, "w:color");
      if (
        attr(tag, "w:val") !== "none" &&
        sz >= 12 &&
        colour !== undefined &&
        colour !== "auto"
      )
        leftRules += 1;
    }
    const paragraphShade = /<w:shd\s[^>]*w:fill="([0-9A-Fa-f]{6})"/u
      .exec(pPr)?.[1]
      ?.toUpperCase();
    const ground = paragraphShade ?? cellShade(paragraph) ?? page;
    for (const run of blocks(paragraph, "w:r")) {
      const text = [...run.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/gu)]
        .map((match) => decode(match[1] ?? ""))
        .join("");
      if (text.trim() === "") continue;
      const rPr = first(run, "w:rPr") ?? "";
      const runStyle = /<w:rStyle\s[^>]*w:val="([^"]*)"/u.exec(rPr)?.[1];
      const inherited = [...styleChain(styles, runStyle), ...chain];
      const color =
        /<w:color\s[^>]*w:val="([0-9A-Fa-f]{6})"/u
          .exec(rPr)?.[1]
          ?.toUpperCase() ??
        inherited.find((s) => s.color)?.color ??
        "000000";
      const sz = num(/<w:sz\s[^>]*w:val="(\d+)"/u.exec(rPr)?.[1]);
      const runShade = /<w:shd\s[^>]*w:fill="([0-9A-Fa-f]{6})"/u
        .exec(rPr)?.[1]
        ?.toUpperCase();
      runs.push({
        text,
        color,
        ground: runShade ?? ground,
        sizePt:
          sz !== undefined
            ? sz / 2
            : (inherited.find((s) => s.sizePt)?.sizePt ??
              (defaultSize === undefined ? undefined : defaultSize / 2)),
        bold: /<w:b\/>|<w:b\s+w:val="(?:1|true)"/u.test(rPr),
      });
    }
  }
  const percentWidths = (
    body.match(/<w:(?:tblW|tcW)\s[^>]*w:type="pct"/gu) ?? []
  ).length;
  return { format: "docx", headings, runs, leftRules, percentWidths };
}

// Workbooks -------------------------------------------------------------------------------------

function argb(value: string | undefined) {
  if (!value) return undefined;
  const hex = value.length === 8 ? value.slice(2) : value;
  return /^[0-9A-Fa-f]{6}$/u.test(hex) ? hex.toUpperCase() : undefined;
}

export function xlsxLayout(
  xml: ReadonlyMap<string, string>,
  sheets: readonly { readonly name: string; readonly path: string }[]
): DesignLayout {
  const styles = xml.get("xl/styles.xml") ?? "";
  const fonts = blocks(first(styles, "fonts") ?? "", "font").map((font) => ({
    color: argb(/<color\s[^>]*rgb="([0-9A-Fa-f]{6,8})"/u.exec(font)?.[1]),
    sizePt: num(/<sz\s[^>]*val="([\d.]+)"/u.exec(font)?.[1]),
    bold: /<b\/>/u.test(font),
  }));
  const fills = blocks(first(styles, "fills") ?? "", "fill").map((fill) =>
    /patternType="solid"/u.test(fill)
      ? argb(/<fgColor\s[^>]*rgb="([0-9A-Fa-f]{6,8})"/u.exec(fill)?.[1])
      : undefined
  );
  const xfs = (first(styles, "cellXfs") ?? "").match(/<xf\s[^>]*\/?>/gu) ?? [];
  const styleOf = xfs.map((xf) => ({
    font: fonts[num(attr(xf, "fontId")) ?? 0],
    fill: fills[num(attr(xf, "fillId")) ?? 0],
  }));
  const cells: (LaidRun & { where: string })[] = [];
  const seen = new Set<number>();
  for (const sheet of sheets) {
    const body = xml.get(sheet.path) ?? "";
    for (const cell of body.match(/<c\s[^>]*\bs="\d+"[^>]*>[\s\S]*?<\/c>/gu) ??
      []) {
      const index = num(attr(cell, "s")) ?? 0;
      if (seen.has(index)) continue;
      const style = styleOf[index];
      if (!style) continue;
      if (!/<v>[^<]+<\/v>|<t(?:\s[^>]*)?>[^<]+<\/t>/u.test(cell)) continue;
      seen.add(index);
      cells.push({
        where: `sheet ${sheet.name}, ${attr(cell, "r") ?? ""}`,
        text: "this cell",
        color: style.font?.color ?? "000000",
        ground: style.fill ?? "FFFFFF",
        sizePt: style.font?.sizePt,
        bold: style.font?.bold,
      });
    }
  }
  return { format: "xlsx", cells };
}
