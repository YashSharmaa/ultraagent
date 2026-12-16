/**
 * A made-up team's deck and Word file for the brand kit tests (field round 2, B9): an Office-shaped
 * theme part with two system colours and ten hex ones, a heading and a body font, a small logo on
 * the slide master (or the page header), and a larger photo on one slide only, which is not a logo.
 * Built at run time; no real company's colours, fonts or marks.
 */
import { deflateSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";

/** The team's twelve colours as their file writes them, and what each slot should read as. */
export const fixtureScheme = {
  dk1: "000000",
  lt1: "FFFFFF",
  dk2: "1B2A41",
  lt2: "EEF1F5",
  accent1: "C8553D",
  accent2: "2E86AB",
  accent3: "F6AE2D",
  accent4: "33658A",
  accent5: "86BBD8",
  accent6: "758E4F",
  hlink: "1F5F8B",
  folHlink: "6B4E71",
} as const;

export const fixtureFonts = {
  heading: "Playfair Display",
  body: "Lato",
} as const;

/** An Office theme part, as PowerPoint and Word write one, with these colours and fonts. */
export function themePart(
  colors: Readonly<Record<keyof typeof fixtureScheme, string>> = fixtureScheme,
  fonts: { readonly heading: string; readonly body: string } = fixtureFonts
) {
  const hex = (slot: keyof typeof fixtureScheme) =>
    `<a:${slot}><a:srgbClr val="${colors[slot]}"/></a:${slot}>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Kestrel and Wren">
<a:themeElements><a:clrScheme name="Kestrel and Wren">
<a:dk1><a:sysClr val="windowText" lastClr="${colors.dk1}"/></a:dk1>
<a:lt1><a:sysClr val="window" lastClr="${colors.lt1}"/></a:lt1>
${hex("dk2")}${hex("lt2")}${hex("accent1")}${hex("accent2")}${hex("accent3")}${hex("accent4")}${hex("accent5")}${hex("accent6")}${hex("hlink")}${hex("folHlink")}
</a:clrScheme>
<a:fontScheme name="Kestrel and Wren"><a:majorFont><a:latin typeface="${fonts.heading}" panose="00000500000000000000"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
<a:minorFont><a:latin typeface="${fonts.body}" panose="020F0502020204030204"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>
<a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}

function crc32(bytes: Uint8Array) {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xed_b8_83_20 : crc >>> 1;
    }
  }
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(strToU8(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** A real PNG of one colour, so pdfkit, docx and pptxgenjs can all draw it. */
function solidPng(
  width: number,
  height: number,
  rgb: readonly [number, number, number]
) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let row = 0; row < height; row += 1) {
    const start = row * (width * 3 + 1);
    for (let column = 0; column < width; column += 1) {
      raw.set(rgb, start + 1 + column * 3);
    }
  }
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(deflateSync(raw))),
    chunk("IEND", new Uint8Array()),
  ];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const png = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    png.set(part, at);
    at += part.length;
  }
  return png;
}

export const fixtureLogo = solidPng(120, 40, [200, 85, 61]);
const photo = solidPng(400, 300, [46, 134, 171]);

const imageRel = (id: string, target: string) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${target}"/>`;
const rels = (...inner: string[]) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner.join("")}</Relationships>`;

/** The team's own deck: its theme, its logo on the master, a photo on one slide. */
export function fixtureDeck(
  colors?: Readonly<Record<keyof typeof fixtureScheme, string>>
) {
  return zipSync({
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Default Extension="xml" ContentType="application/xml"/></Types>'
    ),
    "ppt/theme/theme1.xml": strToU8(themePart(colors)),
    "ppt/slideMasters/slideMaster1.xml": strToU8("<p:sldMaster/>"),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": strToU8(
      rels(
        imageRel("rId1", "../media/image1.png"),
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>'
      )
    ),
    "ppt/slides/slide1.xml": strToU8("<p:sld/>"),
    "ppt/slides/_rels/slide1.xml.rels": strToU8(
      rels(imageRel("rId2", "../media/image2.png"))
    ),
    "ppt/media/image1.png": fixtureLogo,
    "ppt/media/image2.png": photo,
  });
}

/** The team's own Word file: its theme and its logo in the header. */
export function fixtureWordFile() {
  return zipSync({
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
    ),
    "word/theme/theme1.xml": strToU8(themePart()),
    "word/header1.xml": strToU8("<w:hdr/>"),
    "word/_rels/header1.xml.rels": strToU8(
      rels(imageRel("rId1", "media/image1.png"))
    ),
    "word/media/image1.png": fixtureLogo,
  });
}
