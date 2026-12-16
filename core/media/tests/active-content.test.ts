import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FileInspection } from "../../ports/media";
import {
  handBackFormOf,
  handBackVerdict,
  handBackWords,
  linkIsPassive,
} from "../active-content";
import type { HandBackForm } from "../active-content";
import { showsAsPicture } from "../active-content";
import { sniffMedia } from "../sniff";

const text = (value: string) => new TextEncoder().encode(value);
const png = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13,
]);
const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);

function form(bytes: Uint8Array, name: string): HandBackForm {
  const formed = handBackFormOf(sniffMedia(bytes), name);
  if (!formed.ok) throw new Error(`refused: ${formed.why}`);
  return formed.form;
}

const clean = (overrides: Partial<FileInspection> = {}): FileInspection => ({
  format: "xlsx",
  active: [],
  formulas: [],
  sheets: ["Data"],
  names: [],
  links: [],
  entries: [],
  ...overrides,
});

describe("what kind of made file goes back", () => {
  it("takes a picture, a PDF, Office files, plain text and a zip, each under its own extension", () => {
    expect(form(png, "chart.png")).toMatchObject({
      family: "image",
      picture: true,
      inspected: false,
    });
    expect(form(text("%PDF-1.7\n"), "report.pdf")).toMatchObject({
      family: "pdf",
      inspected: true,
    });
    expect(form(zip, "budget.xlsx")).toMatchObject({
      family: "office",
      inspected: true,
    });
    expect(form(zip, "outputs.zip")).toMatchObject({
      family: "archive",
      inspected: true,
    });
    expect(form(text("a,b\n1,2\n"), "totals.csv")).toMatchObject({
      family: "text",
      extension: "csv",
    });
  });

  it.each([
    [
      text("<!doctype html><html><body>x</body></html>"),
      "page.html",
      "format_not_allowed",
    ],
    [zip, "macros.xlsm", "format_not_allowed"],
    [
      new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      "old.xls",
      "format_not_allowed",
    ],
    [
      new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03]),
      "tool.exe",
      "format_not_allowed",
    ],
    [png, "chart.pdf", "name_mismatch"],
    [text("plain"), "run.sh", "format_not_allowed"],
    [png, "noextension", "name_mismatch"],
  ])("refuses %#", (bytes, name, why) => {
    expect(handBackFormOf(sniffMedia(bytes), name)).toEqual({
      ok: false,
      why,
    });
  });
});

describe("the verdict on a made file (HX16)", () => {
  const xlsx = form(zip, "budget.xlsx");

  it("refuses a file that should have been read but was not", () => {
    expect(handBackVerdict({ form: xlsx })).toEqual({
      ok: false,
      why: "not_inspected",
    });
  });

  it("refuses whatever the reader found that runs or reaches out", () => {
    expect(
      handBackVerdict({ form: xlsx, inspection: clean({ active: ["macro"] }) })
    ).toEqual({
      ok: false,
      why: "macro",
    });
  });

  it("passes safe formulas that hold their values, and counts them", () => {
    const verdict = handBackVerdict({
      form: xlsx,
      inspection: clean({
        formulas: [{ where: "Data!C2", text: "SUM(A2:B2)", cached: "value" }],
      }),
    });
    expect(verdict).toEqual({ ok: true, formulas: 1, links: [] });
  });

  it("refuses a formula it cannot prove, and keeps one that was theirs word for word", () => {
    const inspection = clean({
      formulas: [
        { where: "Data!C2", text: 'INDIRECT("A"&B1)', cached: "value" },
      ],
    });
    expect(handBackVerdict({ form: xlsx, inspection })).toMatchObject({
      ok: false,
      why: "formula_not_proved",
    });
    expect(
      handBackVerdict({
        form: xlsx,
        inspection,
        theirFormulas: ['INDIRECT("A"&B1)'],
      })
    ).toMatchObject({ ok: true, formulas: 1 });
  });

  it("refuses formulas with no calculated value, or an error for one", () => {
    expect(
      handBackVerdict({
        form: xlsx,
        inspection: clean({
          formulas: [{ where: "Data!C2", text: "1+1", cached: "none" }],
        }),
      })
    ).toMatchObject({ ok: false, why: "formula_not_calculated" });
    expect(
      handBackVerdict({
        form: xlsx,
        inspection: clean({
          formulas: [{ where: "Data!C2", text: "1/0", cached: "error" }],
        }),
      })
    ).toMatchObject({ ok: false, why: "formula_error_value" });
  });

  it("passes a link to a page or a mail, and refuses one that opens a file or runs", () => {
    expect(linkIsPassive("https://example.com/a")).toBe(true);
    expect(linkIsPassive("mailto:a@example.com")).toBe(true);
    expect(linkIsPassive("#Sheet2!A1")).toBe(true);
    expect(linkIsPassive("file:///C:/x.exe")).toBe(false);
    expect(linkIsPassive("javascript:alert(1)")).toBe(false);
    expect(
      handBackVerdict({
        form: xlsx,
        inspection: clean({ links: ["file:///etc/passwd"] }),
      })
    ).toEqual({ ok: false, why: "unsafe_link" });
  });

  it("refuses a semicolon CSV with a cell a spreadsheet would run (finding 112)", () => {
    const csv = form(text("a;b\n"), "totals.csv");
    expect(
      handBackVerdict({ form: csv, text: "name;link\nBob;=1+1\n" })
    ).toMatchObject({
      ok: false,
      why: "csv_formula",
      detail:
        "read by semicolons, as a spreadsheet set to a decimal comma opens a CSV, row 2, column 2 is a cell that starts with =, @, a tab or a line break",
    });
  });

  it("refuses a CSV with a cell a spreadsheet would run", () => {
    const csv = form(text("a,b\n"), "totals.csv");
    expect(
      handBackVerdict({ form: csv, text: "name,amount\nAcme,=1+1\n" })
    ).toMatchObject({
      ok: false,
      why: "csv_formula",
      detail: "row 2, column 2",
    });
    expect(
      handBackVerdict({ form: csv, text: "name,amount\nAcme,-12.50\n" })
    ).toEqual({
      ok: true,
      formulas: 0,
      links: [],
    });
  });

  it("refuses a zip holding a web page, or a CSV that would go unchecked", () => {
    const archive = form(zip, "outputs.zip");
    expect(
      handBackVerdict({
        form: archive,
        inspection: clean({
          format: "zip",
          entries: [{ name: "index.html", bytes: 10 }],
        }),
      })
    ).toMatchObject({ ok: false, why: "format_not_allowed" });
    expect(
      handBackVerdict({
        form: archive,
        inspection: clean({
          format: "zip",
          entries: [{ name: "data.csv", bytes: 10 }],
        }),
      })
    ).toMatchObject({ ok: false, why: "format_not_allowed" });
    expect(
      handBackVerdict({
        form: archive,
        inspection: clean({
          format: "zip",
          entries: [{ name: "chart.png", bytes: 10 }],
        }),
      })
    ).toMatchObject({ ok: true });
  });

  it("reads each entry of a zip as it would read the file on its own (finding 295)", () => {
    const archive = form(zip, "outputs.zip");
    // A program named as text: its bytes are an ELF.
    const elf = new Uint8Array([
      0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0, 0, 0, 0,
    ]);
    expect(
      handBackVerdict({
        form: archive,
        inspection: clean({
          format: "zip",
          entries: [{ name: "tool.txt", bytes: elf.byteLength, head: elf }],
        }),
      }),
      "a program named tool.txt went back inside a zip"
    ).toMatchObject({ ok: false, detail: "tool.txt" });
    // A photo that still carries its camera's EXIF.
    const tagged = new Uint8Array(
      readFileSync("tests/fixtures/media/photo-tagged.jpg")
    );
    expect(
      handBackVerdict({
        form: archive,
        inspection: clean({
          format: "zip",
          entries: [
            { name: "photo.jpg", bytes: tagged.byteLength, head: tagged },
          ],
        }),
      }),
      "a picture with its camera data went back inside a zip"
    ).toMatchObject({
      ok: false,
      why: "picture_metadata",
      detail: "photo.jpg",
    });
    // A clean picture and plain words still go.
    const words = text("total spend by month");
    expect(
      handBackVerdict({
        form: archive,
        inspection: clean({
          format: "zip",
          entries: [
            { name: "chart.png", bytes: png.byteLength, head: png },
            { name: "notes.txt", bytes: words.byteLength, head: words },
          ],
        }),
      })
    ).toMatchObject({ ok: true });
  });

  it("refuses a reading of some other kind of file than the one handed back", () => {
    expect(
      handBackVerdict({ form: xlsx, inspection: clean({ format: "docx" }) })
    ).toEqual({
      ok: false,
      why: "inspection_mismatch",
    });
  });
});

describe("a made GIF on a channel that plays one (MCH4)", () => {
  const gif = { picture: false, mediaType: "image/gif" };
  const still = { out: "native", in: "native" } as const;
  const media = { image: still, video: still, document: still, audio: still };

  it("counts as a picture where the channel carries animations, and a file where it does not", () => {
    expect(showsAsPicture(gif, { ...media, animation: still })).toBe(true);
    expect(
      showsAsPicture(gif, {
        ...media,
        animation: { out: "emulated", in: "none" },
      })
    ).toBe(true);
    expect(
      showsAsPicture(gif, { ...media, animation: { out: "none", in: "none" } })
    ).toBe(false);
    expect(showsAsPicture(gif, media)).toBe(false);
    expect(showsAsPicture(gif, undefined)).toBe(false);
  });

  it("leaves every other form as it was", () => {
    expect(
      showsAsPicture({ picture: true, mediaType: "image/png" }, undefined)
    ).toBe(true);
    expect(
      showsAsPicture(
        { picture: false, mediaType: "image/heic" },
        { ...media, animation: still }
      )
    ).toBe(false);
  });
});

describe("a CSV refused usefully (S1, decision B2S1)", () => {
  const csv = form(text("a,b\n"), "statement.csv");

  it("names the reading that refused it, and that the whole row is one cell", () => {
    expect(
      handBackVerdict({
        form: csv,
        text: "amount,description\n-12.50,Coffee (large)\n",
      })
    ).toEqual({
      ok: false,
      why: "csv_formula",
      detail:
        "read by semicolons, as a spreadsheet set to a decimal comma opens a CSV, row 2 is one cell that starts with a sign and has a word before a bracket, as a function call does",
    });
    expect(handBackVerdict({ form: csv, text: "a;b|+1'x'#y\n" })).toMatchObject(
      {
        detail:
          "read by bars, row 1, column 2 is a cell that starts with a sign and has a !, a [ or a quote then #, as a reference to another file does",
      }
    );
  });

  it("hands back an ordinary statement whose first column is a signed amount", () => {
    expect(
      handBackVerdict({
        form: csv,
        text: "amount,description\n-12.50,Groceries\n+200.00,Salary\n",
      })
    ).toEqual({ ok: true, formulas: 0, links: [] });
  });

  it("tells the code what to do when a reading by semicolons or bars refused it", () => {
    const words = handBackWords("csv_formula");
    expect(words).toContain("put a text column first");
    expect(words).toContain("hand back an xlsx");
    expect(words).not.toContain("a space");
  });
});
