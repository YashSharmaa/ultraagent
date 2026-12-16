/**
 * A small real PDF, written out by hand: pages of words, and optionally a title and a filled
 * form field. For a test that needs to say exactly what a file holds. A parser opens it
 * the way it opens any other, because it is one.
 */
export interface SimplePdf {
  readonly pages: readonly (readonly string[])[];
  readonly title?: string;
  readonly formValue?: string;
}

function literal(text: string) {
  return `(${text.replaceAll(/[()\\]/gu, "\\$&")})`;
}

export function simplePdf({ pages, title, formValue }: SimplePdf) {
  const firstPage = 5;
  const objectsPerPage = 2;
  const fieldObject = firstPage + pages.length * objectsPerPage;
  const infoObject = fieldObject + (formValue === undefined ? 0 : 1);
  const kids = pages
    .map((_page, index) => `${String(firstPage + index * objectsPerPage)} 0 R`)
    .join(" ");
  const objects: string[] = [
    `<< /Type /Catalog /Pages 2 0 R${
      formValue === undefined
        ? ""
        : ` /AcroForm << /Fields [${String(fieldObject)} 0 R] >>`
    } >>`,
    `<< /Type /Pages /Kids [${kids}] /Count ${String(pages.length)} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< >>",
  ];
  pages.forEach((lines, index) => {
    const stream = [
      "BT /F1 12 Tf 72 720 Td 14 TL",
      ...lines.map((line) => `${literal(line)} Tj T*`),
      "ET",
    ].join("\n");
    const annotations =
      formValue !== undefined && index === 0
        ? ` /Annots [${String(fieldObject)} 0 R]`
        : "";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${String(firstPage + index * objectsPerPage + 1)} 0 R${annotations} >>`,
      `<< /Length ${String(stream.length)} >>\nstream\n${stream}\nendstream`
    );
  });
  if (formValue !== undefined) {
    objects.push(
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T (field) /V ${literal(formValue)} /Rect [72 600 300 620] /P ${String(firstPage)} 0 R >>`
    );
  }
  if (title !== undefined) objects.push(`<< /Title ${literal(title)} >>`);

  let body = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
  });
  const start = body.length;
  body += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R${
    title === undefined ? "" : ` /Info ${String(infoObject)} 0 R`
  } >>\nstartxref\n${String(start)}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}
