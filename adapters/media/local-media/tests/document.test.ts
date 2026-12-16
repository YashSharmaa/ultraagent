import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import type { ExtractTextRequest } from "@core/ports/media";
import { localMediaDefinition } from "../definition";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };
const fixture = (name: string) =>
  new Uint8Array(readFileSync(`tests/fixtures/media/${name}`));

function makePort(now: () => number = Date.now) {
  return localMediaDefinition.create({
    env: {},
    fetch: () => Promise.reject(new Error("Reading a file needs no network.")),
    now,
    routeFor: () => ({ model: "unused" }),
  });
}

const limits = {
  maxChars: 400_000,
  maxInflatedBytes: 8 * 1024 * 1024,
  maxMs: 10_000,
} satisfies Partial<ExtractTextRequest>;

function read(
  bytes: Uint8Array,
  format: ExtractTextRequest["format"],
  overrides: Partial<ExtractTextRequest> = {},
  port = makePort()
) {
  return port.extractText({ bytes, format, ...limits, ...overrides }, ctl);
}

async function failureOf(work: Promise<unknown>) {
  const outcome = await work.then(
    () => "read it",
    (cause: unknown) =>
      cause instanceof PortError ? cause.code : "other error"
  );
  return outcome;
}

interface ZipFile {
  readonly name: string;
  readonly data: Uint8Array | string;
  /** Lie in the table of contents about how big this is. */
  readonly declaredSize?: number;
  readonly stored?: boolean;
  readonly encrypted?: boolean;
}

/** A real ZIP, written byte by byte, so a test can make one a real writer never would. */
function zipOf(files: readonly ZipFile[]) {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const raw = Buffer.from(file.data);
    const body = file.stored ? raw : deflateRawSync(raw);
    const name = Buffer.from(file.name);
    const flags = file.encrypted ? 1 : 0;
    const method = file.stored ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(file.declaredSize ?? raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(file.declaredSize ?? raw.length, 24);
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

const wordBody = (text: string) =>
  `<?xml version="1.0"?><w:document xmlns:w="w"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;

describe("real documents", () => {
  it("reads a Word file written by macOS", async () => {
    const result = await read(fixture("lease.docx"), "zip");
    expect(result.kind).toBe("docx");
    expect(result.truncated).toBe(false);
    expect(result.text).toContain("Lease summary");
    expect(result.text).toContain("2,450 dollars");
    expect(result.text).toContain("31 August 2027");
    expect(result.text).toMatch(/Deposit\s+4,900 dollars/u);
  });

  it("reads a spreadsheet: every sheet, shared strings, formulas and dates", async () => {
    const result = await read(fixture("budget.xlsx"), "zip");
    expect(result.kind).toBe("xlsx");
    expect(result.text).toContain("Sheet: Budget");
    expect(result.text).toContain("Item\tCost\tDue");
    expect(result.text).toContain("Rent\t2450\t2026-12-01");
    expect(result.text).toContain("Internet\t60\t2026-12-15");
    expect(result.text).toContain("Total\t2510");
    expect(result.text).toContain("Sheet: Notes");
    expect(result.text).toContain("Landlord\tMaple Court Management");
  });

  it("does not mistake a number for a date, or a date for a number", async () => {
    const result = await read(fixture("budget.xlsx"), "zip");
    expect(result.text).not.toContain("46357");
    expect(result.text).not.toMatch(/Rent\t\d{4}-\d{2}-\d{2}/u);
  });
});

const encode = (text: string) => new TextEncoder().encode(text);

describe("plain text and web pages", () => {
  it("reads CSV as it stands, line by line", async () => {
    const csv = "name,total\nAda,12\nGrace,30\n";
    const result = await read(encode(csv), "text");
    expect(result).toEqual({ kind: "text", text: csv, truncated: false });
  });

  it("reads UTF-8 with a byte order mark, and UTF-16 in both orders", async () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...encode("héllo")]);
    expect((await read(bom, "text")).text).toBe("héllo");
    const little = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("héllo", "utf16le"),
    ]);
    expect((await read(new Uint8Array(little), "text")).text).toBe("héllo");
    const big = Buffer.from(little);
    big.swap16();
    expect((await read(new Uint8Array(big), "text")).text).toBe("héllo");
  });

  it("reads a file that is not Unicode as the old Windows encoding", async () => {
    const legacy = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
    expect((await read(legacy, "text")).text).toBe("café");
  });

  it("reads each line of an export in both encodings in the one it is written in (FIO2)", async () => {
    const mixed = new Uint8Array(
      Buffer.concat([
        Buffer.from("﻿Name,City,Amount\nRenée,Zürich,12\n", "utf8"),
        Buffer.from("Hélène,Besançon,30\r\n", "latin1"),
        Buffer.from("Ana,São Paulo,7", "utf8"),
      ])
    );
    expect((await read(mixed, "text")).text).toBe(
      "Name,City,Amount\nRenée,Zürich,12\nHélène,Besançon,30\r\nAna,São Paulo,7"
    );
  });

  it("takes the words out of a web page and leaves the code behind", async () => {
    const html =
      encode(`<!doctype html><html><head><title>Menu &amp; hours</title>
      <style>body { color: red }</style><script>alert("stolen")</script></head>
      <body><h1>Open daily</h1><p>From 9&nbsp;to&nbsp;5 &#8212; closed &lt;Mondays&gt;.</p>
      <table><tr><td>Tea</td><td>3</td></tr></table>
      <!-- a comment nobody should see --><noscript>turn on scripts</noscript></body></html>`);
    const result = await read(html, "html");
    expect(result.kind).toBe("html");
    expect(result.text).toContain("Menu & hours");
    expect(result.text).toContain("Open daily");
    expect(result.text).toContain("closed <Mondays>");
    expect(result.text).toMatch(/Tea\s+3/u);
    for (const hidden of [
      "alert",
      "color: red",
      "a comment",
      "turn on scripts",
    ]) {
      expect(result.text).not.toContain(hidden);
    }
  });

  it("is not slowed down by a page of shouting scripts", async () => {
    const page = encode(
      `<html><body>${"<SCRIPT>x</SCRIPT>".repeat(200_000)}<p>still here</p></body></html>`
    );
    const started = Date.now();
    const result = await read(page, "html", { maxMs: 20_000 });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result.text).toContain("still here");
    expect(result.text).not.toContain("x");
  });

  it("stops at the limit it was given and says it stopped", async () => {
    const result = await read(encode("x".repeat(5000)), "text", {
      maxChars: 100,
    });
    expect(result.text).toHaveLength(100);
    expect(result.truncated).toBe(true);
  });
});

describe("files built to hurt", () => {
  it("stops a zip bomb at the limit, whatever its headers say", async () => {
    const bomb = zipOf([
      {
        name: "word/document.xml",
        data: Buffer.alloc(200 * 1024 * 1024, 0x20),
        // Claims to be tiny, so only the real limit on inflation can catch it.
        declaredSize: 512,
      },
    ]);
    // About 200 KB on the wire, and 200 MB if it were opened.
    expect(bomb.length).toBeLessThan(400 * 1024);
    const started = Date.now();
    expect(await failureOf(read(bomb, "zip"))).toBe(mediaFailureCodes.tooLarge);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("refuses at once when the table of contents admits to being a bomb", async () => {
    const bomb = zipOf([
      {
        name: "word/document.xml",
        data: "<w:t>small</w:t>",
        declaredSize: 4 * 1024 * 1024 * 1024 - 2,
      },
    ]);
    expect(await failureOf(read(bomb, "zip"))).toBe(mediaFailureCodes.tooLarge);
  });

  it("adds up what a spreadsheet inflates to across all its parts", async () => {
    const five = Buffer.alloc(5 * 1024 * 1024, 0x20);
    const bomb = zipOf([
      { name: "xl/workbook.xml", data: five },
      { name: "xl/_rels/workbook.xml.rels", data: five },
      { name: "xl/sharedStrings.xml", data: five },
    ]);
    // Each part alone is under the limit, and together they are not.
    expect(await failureOf(read(bomb, "zip"))).toBe(mediaFailureCodes.tooLarge);
  });

  it("refuses more entries than any document has", async () => {
    const many = zipOf(
      Array.from({ length: 20_001 }, (_, index) => ({
        name: `f${String(index)}`,
        data: "",
        stored: true,
      }))
    );
    expect(await failureOf(read(many, "zip"))).toBe(mediaFailureCodes.tooLarge);
  });

  it("never opens a zip inside a zip", async () => {
    const inner = zipOf([
      { name: "word/document.xml", data: wordBody("inner") },
    ]);
    const nested = zipOf([{ name: "inner.docx", data: inner }]);
    expect(await failureOf(read(nested, "zip"))).toBe(
      mediaFailureCodes.unsupported
    );
  });

  /** Past what a string can hold, so a row that joined all of it would throw and not stop. */
  function joinBomb(references: number) {
    return zipOf([
      {
        name: "xl/workbook.xml",
        data: '<workbook><sheets><sheet name="a" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: "xl/sharedStrings.xml",
        data: `<sst><si><t>${"a".repeat(390_000)}</t></si></sst>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<worksheet><sheetData><row>${'<c t="s"><v>0</v></c>'.repeat(references)}</row></sheetData></worksheet>`,
      },
    ]);
  }

  it("counts what a row of references expands to, and stops before it is built", async () => {
    const bomb = joinBomb(1500);
    expect(bomb.length).toBeLessThan(4096);
    const result = await read(bomb, "zip");
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(limits.maxChars);
  });

  it("still reads a row of references that fits, whole", async () => {
    const result = await read(joinBomb(1), "zip");
    expect(result.truncated).toBe(false);
    expect(result.text).toContain("a".repeat(390_000));
  });

  it("stops at a row with more cells than a spreadsheet can have", async () => {
    const zip = zipOf([
      {
        name: "xl/workbook.xml",
        data: '<workbook><sheets><sheet name="a" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<worksheet><sheetData><row>${"<c/>".repeat(16_385)}<c t="str"><v>after</v></c></row></sheetData></worksheet>`,
      },
    ]);
    const result = await read(zip, "zip", { maxChars: 400_000 });
    expect(result.truncated).toBe(true);
    expect(result.text).not.toContain("after");
  });

  it("is not stalled by a row of a million empty cells", async () => {
    const started = Date.now();
    const zip = zipOf([
      {
        name: "xl/workbook.xml",
        data: '<workbook><sheets><sheet name="a" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<worksheet><sheetData><row>${"<c/>".repeat(1_000_000)}</row></sheetData></worksheet>`,
      },
    ]);
    const result = await read(zip, "zip");
    expect(result.truncated).toBe(true);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("does not resolve an XML bomb's entities, in any size", async () => {
    const laughs = [
      '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">',
      ...Array.from({ length: 9 }, (_, index) => {
        const inner = index === 0 ? "lol" : `lol${String(index)}`;
        return `<!ENTITY lol${String(index + 1)} "${`&${inner};`.repeat(10)}">`;
      }),
      "]>",
      '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>&lol9; and hello</w:t></w:r></w:p></w:body></w:document>',
    ].join("");
    const bomb = zipOf([{ name: "word/document.xml", data: laughs }]);
    const started = Date.now();
    const result = await read(bomb, "zip");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result.text.length).toBeLessThan(100);
    expect(result.text).toContain("and hello");
  });

  it("stops at its time limit on a file that takes too long", async () => {
    // Plenty to walk, and a clock that says the limit has passed once it starts.
    const big = wordBody("word ".repeat(400_000));
    let clock = 0;
    const result = read(
      zipOf([{ name: "word/document.xml", data: big }]),
      "zip",
      { maxMs: 50 },
      makePort(() => {
        clock += 40;
        return clock;
      })
    );
    expect(await failureOf(result)).toBe(mediaFailureCodes.timedOut);
  });

  it("keeps the rest of the process moving while it reads", async () => {
    const big = zipOf([
      { name: "word/document.xml", data: wordBody("word ".repeat(1_000_000)) },
    ]);
    let longestStall = 0;
    let last = Date.now();
    const ticker = setInterval(() => {
      longestStall = Math.max(longestStall, Date.now() - last);
      last = Date.now();
    }, 1);
    await read(big, "zip", { maxChars: 8_000_000 });
    clearInterval(ticker);
    expect(longestStall).toBeLessThan(250);
  });

  it("names what it could not read, with a code and no contents", async () => {
    const cases: readonly (readonly [string, Uint8Array, string])[] = [
      [
        "no footer",
        new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
        mediaFailureCodes.unreadable,
      ],
      ["empty", new Uint8Array(), mediaFailureCodes.unreadable],
      [
        "a plain archive",
        zipOf([{ name: "holiday.txt", data: "hello" }]),
        mediaFailureCodes.unsupported,
      ],
      [
        "a password",
        zipOf([
          { name: "word/document.xml", data: wordBody("x"), encrypted: true },
        ]),
        mediaFailureCodes.encrypted,
      ],
    ];
    for (const [, bytes, code] of cases) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One at a time keeps a failure readable.
      expect(await failureOf(read(bytes, "zip"))).toBe(code);
    }
  });

  it("survives a torn Word file, with whatever a broken body gives", async () => {
    const real = fixture("lease.docx");
    const torn = real.subarray(0, Math.floor(real.length / 2));
    expect(await failureOf(read(torn, "zip"))).toBe(
      mediaFailureCodes.unreadable
    );
  });

  it("does not run a formula, a macro or a script. They are not even read", async () => {
    const doc = zipOf([
      {
        name: "word/document.xml",
        data: `<w:document xmlns:w="w"><w:body><w:p><w:r><w:instrText>DDEAUTO cmd /c calc</w:instrText><w:t>visible</w:t></w:r></w:p></w:body></w:document>`,
      },
      { name: "word/vbaProject.bin", data: "macro bytes" },
    ]);
    const result = await read(doc, "zip");
    expect(result.text.trim()).toBe("visible");
  });
});
