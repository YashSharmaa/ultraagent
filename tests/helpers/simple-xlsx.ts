/**
 * A real Excel workbook, written part by part, so a test can hand a reader a workbook with known
 * tabs and known cells: words as inline strings, numbers as numbers. Wave 9 (9E): what a fake
 * Drive converts into a Sheet as Drive's import does.
 */
import { z } from "zod";
import { zipOf } from "./simple-pptx";

interface WorkbookTab {
  readonly title: string;
  readonly rows: readonly (readonly (string | number)[])[];
}

const escaped = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function columnName(index: number) {
  let name = "";
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

function sheetXml(rows: WorkbookTab["rows"]) {
  const body = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((cell, columnIndex) => {
          const reference = `${columnName(columnIndex)}${String(rowIndex + 1)}`;
          const number = z.number().safeParse(cell);
          return number.success
            ? `<c r="${reference}"><v>${String(number.data)}</v></c>`
            : `<c r="${reference}" t="inlineStr"><is><t>${escaped(String(cell))}</t></is></c>`;
        })
        .join("");
      return `<row r="${String(rowIndex + 1)}">${cells}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

export function xlsxOf(tabs: readonly WorkbookTab[]) {
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const relations =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  return zipOf([
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${tabs
        .map(
          (_, index) =>
            `<Override PartName="/xl/worksheets/sheet${String(index + 1)}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        )
        .join("")}</Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relations}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${main}" xmlns:r="${relations}"><sheets>${tabs
        .map(
          (tab, index) =>
            `<sheet name="${escaped(tab.title)}" sheetId="${String(index + 1)}" r:id="rId${String(index + 1)}"/>`
        )
        .join("")}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${tabs
        .map(
          (_, index) =>
            `<Relationship Id="rId${String(index + 1)}" Type="${relations}/worksheet" Target="worksheets/sheet${String(index + 1)}.xml"/>`
        )
        .join("")}</Relationships>`,
    },
    ...tabs.map((tab, index) => ({
      name: `xl/worksheets/sheet${String(index + 1)}.xml`,
      data: sheetXml(tab.rows),
    })),
  ]);
}
