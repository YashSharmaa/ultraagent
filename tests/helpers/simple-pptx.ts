/**
 * A real PowerPoint file, written part by part, so a test can hand the media pipeline a deck with
 * known words on known slides and in their speaker's notes, in the order the deck lists them and
 * not the order the files sit in the package.
 */
import { deflateRawSync } from "node:zlib";

interface DeckSlide {
  readonly title: string;
  readonly lines: readonly string[];
  readonly notes?: string | undefined;
}

/** A ZIP of these files, deflated, as an Office package is (shared with `simple-xlsx.ts`). */
export function zipOf(
  files: readonly { readonly name: string; readonly data: string }[]
) {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const raw = Buffer.from(file.data);
    const body = deflateRawSync(raw);
    const name = Buffer.from(file.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    directory.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const tableOfContents = Buffer.concat(directory);
  const footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50, 0);
  footer.writeUInt16LE(files.length, 8);
  footer.writeUInt16LE(files.length, 10);
  footer.writeUInt32LE(tableOfContents.length, 12);
  footer.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, tableOfContents, footer]));
}

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const paragraphs = (lines: readonly string[]) =>
  lines
    .map((line) => `<a:p><a:r><a:t>${escaped(line)}</a:t></a:r></a:p>`)
    .join("");

const textBox = (lines: readonly string[]) =>
  `<p:sp><p:txBody><a:bodyPr/>${paragraphs(lines)}</p:txBody></p:sp>`;

/**
 * A deck of these slides. The slide files are stored in reverse, so a reader that goes by file
 * name gets the order wrong and a reader that goes by the deck's own list gets it right.
 */
export function pptxOf(slides: readonly DeckSlide[]) {
  const ns =
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const files: { name: string; data: string }[] = [
    {
      name: "[Content_Types].xml",
      data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    },
    {
      name: "ppt/presentation.xml",
      data: `<?xml version="1.0"?><p:presentation ${ns}><p:sldIdLst>${slides
        .map(
          (_, at) =>
            `<p:sldId id="${String(256 + at)}" r:id="rId${String(at + 2)}"/>`
        )
        .join("")}</p:sldIdLst></p:presentation>`,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slides
        .map(
          (_, at) =>
            // Slide files named against their order, so only the list says which is first.
            `<Relationship Id="rId${String(at + 2)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${String(slides.length - at)}.xml"/>`
        )
        .join("")}</Relationships>`,
    },
  ];
  slides.forEach((slide, at) => {
    const file = slides.length - at;
    files.push({
      name: `ppt/slides/slide${String(file)}.xml`,
      data: `<?xml version="1.0"?><p:sld ${ns}><p:cSld><p:spTree>${textBox([slide.title])}${textBox(slide.lines)}</p:spTree></p:cSld></p:sld>`,
    });
    if (slide.notes) {
      files.push({
        name: `ppt/slides/_rels/slide${String(file)}.xml.rels`,
        data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${String(file)}.xml"/></Relationships>`,
      });
      files.push({
        name: `ppt/notesSlides/notesSlide${String(file)}.xml`,
        data: `<?xml version="1.0"?><p:notes ${ns}><p:cSld><p:spTree>${textBox([slide.notes])}</p:spTree></p:cSld></p:notes>`,
      });
    }
  });
  return zipOf(files.toReversed());
}
