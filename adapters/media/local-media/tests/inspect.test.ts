/**
 * A file code made, read in place for anything that runs or reaches out (decision HX16): every kind
 * of active content an Office file, a PDF, an SVG or a zip can carry is found and named, and a clean
 * file of each kind passes with nothing found. These are QA checks on our own hand-back gate.
 */
import { deflateSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { Ctl } from "@core/ports/common";
import { simplePdf } from "@tests/helpers/simple-pdf";
import { localMediaDefinition } from "../definition";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };

const port = localMediaDefinition.create({
  env: {},
  fetch: () => Promise.reject(new Error("Reading a file needs no network.")),
  now: Date.now,
  routeFor: () => ({ model: "unused" }),
});

function inspect(bytes: Uint8Array) {
  if (!port.inspectFile)
    throw new Error("The local reader inspects made files.");
  return port.inspectFile(
    { bytes, maxInflatedBytes: 64 * 1024 * 1024, maxMs: 20_000 },
    ctl
  );
}

const contentTypes = (extra = "") =>
  `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>${extra}</Types>`;

function workbook(
  sheet: string,
  options: {
    readonly extraFiles?: Readonly<Record<string, Uint8Array>>;
    readonly names?: string;
    readonly types?: string;
  } = {}
) {
  return zipSync({
    "[Content_Types].xml": strToU8(contentTypes(options.types)),
    "_rels/.rels": strToU8(
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Summary" sheetId="2" r:id="rId2"/></sheets>${options.names ?? ""}</workbook>`
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>'
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>2</v></c><c r="B1"><v>3</v></c></row></sheetData></worksheet>'
    ),
    "xl/worksheets/sheet2.xml": strToU8(
      `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet}</sheetData></worksheet>`
    ),
    ...options.extraFiles,
  });
}

function wordDocument(
  body: string,
  extraFiles: Readonly<Record<string, Uint8Array>> = {}
) {
  return zipSync({
    "[Content_Types].xml": strToU8(contentTypes()),
    "word/document.xml": strToU8(
      `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`
    ),
    ...extraFiles,
  });
}

function deck(slide: string) {
  return zipSync({
    "[Content_Types].xml": strToU8(contentTypes()),
    "ppt/presentation.xml": strToU8(
      '<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>'
    ),
    "ppt/slides/slide1.xml": strToU8(
      `<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${slide}</p:sld>`
    ),
  });
}

/** A PDF of hand-written objects, its catalog first, with a real cross-reference table. */
function pdfOf(objects: readonly string[]) {
  let body = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
  });
  const start = body.length;
  body += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(start)}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, "latin1"));
}

const page = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>";
const pages = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";

describe("a workbook", () => {
  it("passes with nothing found, and gives its formulas, sheets and names", async () => {
    const found = await inspect(
      workbook(
        '<row r="1"><c r="A1"><f>SUM(Data!A1:B1)*Rate</f><v>5</v></c><c r="A2"><f t="shared" ref="A2:A3" si="0">A1+1</f><v>6</v></c><c r="A3"><f t="shared" si="0"/><v>7</v></c></row>',
        {
          names:
            '<definedNames><definedName name="Rate">Data!$B$1</definedName></definedNames>',
        }
      )
    );
    expect(found.format).toBe("xlsx");
    expect(found.active).toEqual([]);
    expect(found.sheets).toEqual(["Data", "Summary"]);
    expect(found.names).toEqual(["Rate"]);
    expect(found.formulas).toEqual([
      { where: "name Rate", text: "Data!$B$1", cached: "value" },
      { where: "Summary!A1", text: "SUM(Data!A1:B1)*Rate", cached: "value" },
      { where: "Summary!A2", text: "A1+1", cached: "value" },
      { where: "Summary!A3", text: "A1+1", cached: "value" },
    ]);
  });

  it("says when a formula holds no value, or an error", async () => {
    const found = await inspect(
      workbook(
        '<row r="1"><c r="A1"><f>1+1</f></c><c r="A2" t="e"><f>1/0</f><v>#DIV/0!</v></c></row>'
      )
    );
    expect(found.formulas.map((formula) => formula.cached)).toEqual([
      "none",
      "error",
    ]);
  });

  it("finds macros, by their parts and by their content types", async () => {
    const bin = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]);
    expect(
      (
        await inspect(
          workbook("", { extraFiles: { "xl/vbaProject.bin": bin } })
        )
      ).active
    ).toContain("macro");
    expect(
      (
        await inspect(
          workbook("", {
            types:
              '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/>',
          })
        )
      ).active
    ).toContain("macro");
  });

  it("finds a link to another workbook, a data connection and a rule's formula", async () => {
    const found = await inspect(
      workbook(
        '<row r="1"><c r="A1"><v>1</v></c></row></sheetData><conditionalFormatting sqref="A1"><cfRule type="expression"><formula>WEBSERVICE("https://x.example")</formula></cfRule></conditionalFormatting><sheetData>',
        {
          extraFiles: {
            "xl/externalLinks/externalLink1.xml": strToU8("<externalLink/>"),
            "xl/externalLinks/_rels/externalLink1.xml.rels": strToU8(
              '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLinkPath" Target="file:///C:/other.xlsx" TargetMode="External"/></Relationships>'
            ),
            "xl/connections.xml": strToU8("<connections/>"),
          },
        }
      )
    );
    expect(found.active).toEqual(
      expect.arrayContaining([
        "external_link",
        "remote_reference",
        "data_connection",
      ])
    );
    expect(found.formulas).toContainEqual({
      where: "Summary rule",
      text: 'WEBSERVICE("https://x.example")',
      cached: "value",
    });
  });

  it("reads a chart's own workbook inside a deck, and refuses any other embedded object", async () => {
    const inner = workbook('<row r="1"><c r="A1"><f>1+1</f><v>2</v></c></row>');
    const withChart = zipSync({
      "[Content_Types].xml": strToU8(contentTypes()),
      "ppt/presentation.xml": strToU8("<p:presentation/>"),
      "ppt/embeddings/Microsoft_Excel_Worksheet.xlsx": inner,
    });
    expect((await inspect(withChart)).active).toEqual([]);
    const withObject = zipSync({
      "[Content_Types].xml": strToU8(contentTypes()),
      "ppt/presentation.xml": strToU8("<p:presentation/>"),
      "ppt/embeddings/oleObject1.bin": new Uint8Array([1, 2, 3]),
    });
    expect((await inspect(withObject)).active).toContain("ole_object");
  });
});

describe("a Word document", () => {
  it("passes a page number and a link, and keeps the link's address", async () => {
    const found = await inspect(
      wordDocument(
        '<w:p><w:fldSimple w:instr=" PAGE "/><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>HYPERLINK "https://example.com/terms"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>terms</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
      )
    );
    expect(found.format).toBe("docx");
    expect(found.active).toEqual([]);
    expect(found.links).toEqual(["https://example.com/terms"]);
  });

  it("refuses DDE, a field split over runs that pulls in a picture, and a linked template", async () => {
    expect(
      (
        await inspect(
          wordDocument(
            '<w:p><w:fldSimple w:instr="DDEAUTO c:\\\\windows\\\\system32\\\\cmd.exe &quot;/k calc&quot;"/></w:p>'
          )
        )
      ).active
    ).toContain("launch_action");
    expect(
      (
        await inspect(
          wordDocument(
            '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>INCLUDE</w:instrText></w:r><w:r><w:instrText>PICTURE "https://x.example/a.png"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
          )
        )
      ).active
    ).toContain("remote_reference");
    expect(
      (
        await inspect(
          wordDocument("<w:p/>", {
            "word/_rels/settings.xml.rels": strToU8(
              '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="https://x.example/t.dotm" TargetMode="External"/></Relationships>'
            ),
          })
        )
      ).active
    ).toContain("remote_reference");
  });
});

describe("a deck", () => {
  it("passes a jump to another slide and refuses a click that starts a program", async () => {
    expect(
      (await inspect(deck('<a:hlinkClick action="ppaction://hlinksldjump"/>')))
        .active
    ).toEqual([]);
    expect(
      (await inspect(deck('<a:hlinkClick action="ppaction://program"/>')))
        .active
    ).toContain("launch_action");
  });
});

describe("a PDF", () => {
  it("passes a plain one with nothing found", async () => {
    const found = await inspect(simplePdf({ pages: [["A plain page."]] }));
    expect(found).toMatchObject({ format: "pdf", active: [] });
  });

  it("finds a script that runs on opening", async () => {
    const found = await inspect(
      pdfOf([
        "<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>",
        pages,
        page,
        "<< /S /JavaScript /JS (app.alert\\(1\\)) >>",
      ])
    );
    expect(found.active).toContain("pdf_javascript");
  });

  it("finds a script whose name is written in escapes", async () => {
    const found = await inspect(
      pdfOf([
        "<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>",
        pages,
        page,
        "<< /S /J#61vaScript /JS (1) >>",
      ])
    );
    expect(found.active).toContain("pdf_javascript");
  });

  it("finds a script hidden in a compressed object stream", async () => {
    const objects = "4 0 << /S /JavaScript /JS (1) >>";
    const compressed = deflateSync(Buffer.from(objects, "latin1")).toString(
      "latin1"
    );
    const found = await inspect(
      pdfOf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        pages,
        page,
        `<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${String(compressed.length)} >>\nstream\n${compressed}\nendstream`,
      ])
    );
    expect(found.active).toContain("pdf_javascript");
  });

  it("finds an attached file and a link that launches a program", async () => {
    const attached = await inspect(
      pdfOf([
        "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(a.exe) 4 0 R] >> >> >>",
        pages,
        page,
        "<< /Type /Filespec /F (a.exe) /EF << /F 5 0 R >> >>",
        "<< /Type /EmbeddedFile /Length 2 >>\nstream\nMZ\nendstream",
      ])
    );
    expect(attached.active).toContain("pdf_embedded_file");
    const launching = await inspect(
      pdfOf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        pages,
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [4 0 R] >>",
        "<< /Type /Annot /Subtype /Link /Rect [0 0 50 50] /A << /S /Launch /F (calc.exe) >> >>",
      ])
    );
    expect(launching.active).toContain("launch_action");
  });

  it("cannot vouch for an encrypted one", async () => {
    const found = await inspect(
      new Uint8Array(
        Buffer.from(
          "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R /Encrypt 2 0 R >>\n%%EOF\n",
          "latin1"
        )
      )
    );
    expect(found.active).toContain("encrypted");
  });
});

/** An SVG holding these elements. */
function svg(inner: string) {
  return strToU8(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${inner}</svg>`
  );
}

describe("an SVG", () => {
  it("passes shapes, text and a picture drawn inside it", async () => {
    const found = await inspect(
      svg(
        '<rect width="10" height="10" fill="url(#g)"/><text>Total</text><use href="#a"/><image href="data:image/png;base64,iVBORw0KGgo="/>'
      )
    );
    expect(found).toMatchObject({ format: "svg", active: [] });
  });

  it.each([
    ["<script>alert(1)</script>", "script"],
    ['<rect onload="alert(1)"/>', "event_handler"],
    ['<image href="https://x.example/a.png"/>', "external_resource"],
    ['<a xlink:href="javascript:alert(1)"><text>x</text></a>', "script"],
    ["<foreignObject><div/></foreignObject>", "foreign_object"],
    [
      "<style>@import url(https://x.example/a.css);</style>",
      "external_resource",
    ],
  ])("refuses %s", async (inner, code) => {
    expect((await inspect(svg(inner))).active).toContain(code);
  });
});

describe("a zip of made files", () => {
  it("lists each file and reads each one for itself", async () => {
    const found = await inspect(
      zipSync({
        "report.pdf": simplePdf({ pages: [["Report"]] }),
        "data/notes.txt": strToU8("plain"),
      })
    );
    expect(found.format).toBe("zip");
    expect(found.active).toEqual([]);
    expect(found.entries.map((entry) => entry.name).toSorted()).toEqual([
      "data/notes.txt",
      "report.pdf",
    ]);
    // Each with its first bytes, for the verdict to read as the file on its own (finding 295).
    const notes = found.entries.find(
      (entry) => entry.name === "data/notes.txt"
    );
    expect(
      notes?.head && new TextDecoder().decode(notes.head),
      "the verdict would read the entry by its name alone"
    ).toBe("plain");
  });

  it("refuses a name that leaves the folder, a zip inside it and a web page", async () => {
    expect(
      (await inspect(zipSync({ "../evil.txt": strToU8("x") }))).active
    ).toContain("unsafe_entry");
    expect(
      (
        await inspect(
          zipSync({ "inner.zip": zipSync({ "a.txt": strToU8("x") }) })
        )
      ).active
    ).toContain("nested_archive");
    expect(
      (
        await inspect(
          zipSync({ "page.html": strToU8("<html><script>x</script></html>") })
        )
      ).active
    ).toContain("script");
  });
});
