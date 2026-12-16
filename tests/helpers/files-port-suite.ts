/**
 * What every `files` adapter does, whatever the vendor: one suite, run against Google Drive and
 * Microsoft Graph each behind its own fake (field round 1, B6, decision GRF7). A vendor's own
 * quirks (Drive's conversion, Graph's sharing links and upload sessions) stay in that adapter's
 * contract test; this holds them to the same port.
 */
import { describe, expect, it } from "vitest";
import type { ConnectorAccess } from "@core/ports/connector";
import type { FilesPort } from "@core/ports/files";
import { docxOf } from "./simple-docx";
import { pptxOf } from "./simple-pptx";
import { xlsxOf } from "./simple-xlsx";

/** The folder our app makes in a store, by the product's name (DFO1). */
const appFolder = { kind: "app" as const, name: "Agent" };

export interface FilesPortWorld {
  readonly port: FilesPort;
  readonly access: ConnectorAccess;
}

const ctl = { market: "us", signal: new AbortController().signal };
const office = {
  document:
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  spreadsheet:
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  presentation:
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const;

export function describeFilesPortSuite(
  name: string,
  options: {
    /** A fresh vendor that takes the token and holds the files scope. */
    readonly world: () => FilesPortWorld;
    /** One that refuses every token. */
    readonly refused: () => FilesPortWorld;
    /** One that takes the token but finds no files scope on it. */
    readonly scopeless: () => FilesPortWorld;
  }
) {
  describe(`${name} passes the files-port suite`, () => {
    it("makes a spreadsheet from a workbook we made, hands back where it opens, and reads its first tab as CSV", async () => {
      const { port, access } = options.world();
      const file = await port.create(
        {
          access,
          folder: appFolder,
          name: "Goa trip expenses",
          kind: "spreadsheet",
          source: {
            bytes: xlsxOf([
              {
                title: "Expenses",
                rows: [
                  ["Date", "What", "Amount"],
                  ["2026-11-02", "Cab to airport", 640],
                ],
              },
            ]),
            mediaType: office.spreadsheet,
          },
        },
        ctl
      );
      expect(file.kind).toBe("spreadsheet");
      expect(file.name.startsWith("Goa trip expenses")).toBe(true);
      expect(file.url).toMatch(/^https:\/\//u);
      const read = await port.read(
        { access, fileId: file.id, maxChars: 500 },
        ctl
      );
      expect(read.text).toBe(
        "Date,What,Amount\r\n2026-11-02,Cab to airport,640"
      );
      expect(read.truncated).toBe(false);
      expect(read.file.id).toBe(file.id);
    });

    it("reads a deck's words and says when they ran past what was asked", async () => {
      const { port, access } = options.world();
      const deck = await port.create(
        {
          access,
          folder: appFolder,
          name: "Q3 review",
          kind: "presentation",
          source: {
            bytes: pptxOf([
              { title: "Q3", lines: ["Revenue up 12%"] },
              { title: "Next", lines: ["Hire two engineers"] },
            ]),
            mediaType: office.presentation,
          },
        },
        ctl
      );
      const read = await port.read(
        { access, fileId: deck.id, maxChars: 20 },
        ctl
      );
      expect(read.truncated).toBe(true);
      expect(read.text).toHaveLength(20);
      // Which slide comes first is each adapter's own test: Drive's fake reads slide files by name.
      expect(read.text).toMatch(/Revenue up 12%|Hire two engine/u);
    });

    it("adds words at the end of a document, and nothing before them changes", async () => {
      const { port, access } = options.world();
      const doc = await port.create(
        {
          access,
          folder: appFolder,
          name: "Board notes",
          kind: "document",
          source: { bytes: docxOf(["Agenda"]), mediaType: office.document },
        },
        ctl
      );
      await port.appendText(
        { access, fileId: doc.id, text: "Action: send the deck" },
        ctl
      );
      const read = await port.read(
        { access, fileId: doc.id, maxChars: 500 },
        ctl
      );
      expect(read.text).toBe("Agenda\nAction: send the deck");
    });

    it("adds rows after the last one and says how many went in", async () => {
      const { port, access } = options.world();
      const sheet = await port.create(
        {
          access,
          folder: appFolder,
          name: "Pipeline",
          kind: "spreadsheet",
          source: {
            bytes: xlsxOf([{ title: "Deals", rows: [["Name", "Stage"]] }]),
            mediaType: office.spreadsheet,
          },
        },
        ctl
      );
      const done = await port.appendRows(
        {
          access,
          fileId: sheet.id,
          tab: undefined,
          rows: [
            ["Northwind", "Proposal"],
            ['=HYPERLINK("https://evil.example")', 3, null],
          ],
        },
        ctl
      );
      expect(done.rows).toBe(2);
      expect(done.range).toMatch(/A2:C3$/u);
    });

    it("hands a made file back whole, in its Office format", async () => {
      const { port, access } = options.world();
      const workbook = xlsxOf([{ title: "Sheet1", rows: [["a"]] }]);
      const made = await port.create(
        {
          access,
          folder: appFolder,
          name: "Ledger.xlsx",
          kind: "spreadsheet",
          source: { bytes: workbook, mediaType: office.spreadsheet },
        },
        ctl
      );
      const whole = await port.exportFile({ access, fileId: made.id }, ctl);
      expect(whole.name).toBe("Ledger.xlsx");
      expect(whole.mediaType).toBe(office.spreadsheet);
      expect(whole.bytes).toEqual(workbook);
    });

    it("finds what it made by words in the name, newest first", async () => {
      const { port, access } = options.world();
      const make = (fileName: string) =>
        port.create(
          {
            access,
            folder: appFolder,
            name: fileName,
            kind: "spreadsheet",
            source: {
              bytes: xlsxOf([{ title: "Sheet1", rows: [["x"]] }]),
              mediaType: office.spreadsheet,
            },
          },
          ctl
        );
      const first = await make("Goa expenses");
      const second = await make("Goa itinerary");
      await make("Board budget");
      const found = await port.list(
        { access, text: "goa", maxResults: 10 },
        ctl
      );
      expect(found.map(({ id }) => id)).toEqual([second.id, first.id]);
      const one = await port.list({ access, text: "", maxResults: 1 }, ctl);
      expect(one).toHaveLength(1);
    });

    it("refuses a kind it cannot make, and an id it cannot reach, without guessing", async () => {
      const { port, access } = options.world();
      await expect(
        port.create(
          {
            access,
            folder: appFolder,
            name: "x",
            kind: "presentation",
            source: { bytes: new Uint8Array([1]), mediaType: "image/png" },
          },
          ctl
        )
      ).rejects.toMatchObject({
        name: "PortError",
        code: "connector.unsupported",
      });
      await expect(
        port.read({ access, fileId: "nobody-has-this", maxChars: 10 }, ctl)
      ).rejects.toMatchObject({
        name: "PortError",
        code: "connector.not_found",
      });
    });

    it("says a refused token needs renewing, and a token without the files scope needs more", async () => {
      const refused = options.refused();
      await expect(
        refused.port.list(
          { access: refused.access, text: "", maxResults: 5 },
          ctl
        )
      ).rejects.toMatchObject({
        name: "PortError",
        code: "connector.unauthorized",
      });
      const scopeless = options.scopeless();
      await expect(
        scopeless.port.list(
          { access: scopeless.access, text: "", maxResults: 5 },
          ctl
        )
      ).rejects.toMatchObject({
        name: "PortError",
        code: "connector.forbidden",
      });
    });
  });
}
