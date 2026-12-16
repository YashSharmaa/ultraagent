/**
 * PDF forms on the reader we ship (decision FN9): a form made with PDFKit's own AcroForm fields is
 * read field by field, filled, and what the filled file holds is read back by a fresh parse. A
 * read-only field and a signature are never written, and a file with no form reads as none.
 */
import PdfWriter from "pdfkit";
import { describe, expect, it } from "vitest";
import { fillForm, readForm } from "../form";

/** A made-up rental application, as a landlord's portal might send it. */
export async function rentalForm(withForm = true): Promise<Uint8Array> {
  const doc = new PdfWriter({ size: "A4" });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve) => doc.on("end", resolve));
  doc.text("Rental application", 50, 20);
  if (withForm) {
    doc.initForm();
    doc.text("Full name", 50, 60);
    doc.formText("applicant_full_name", 200, 55, 300, 20);
    doc.text("Email", 50, 100);
    doc.formText("email_address", 200, 95, 300, 20);
    doc.text("Postcode", 50, 140);
    doc.formText("postcode", 200, 135, 100, 20);
    doc.text("Office use", 50, 180);
    doc.formText("office_ref", 200, 175, 100, 20, { readOnly: true });
    doc.text("I agree", 50, 220);
    doc.formCheckbox("agree_terms", 200, 215, 15, 15);
  }
  doc.end();
  await done;
  return new Uint8Array(Buffer.concat(chunks));
}

describe("a PDF form, read and filled", () => {
  it("reads each field with what it takes", async () => {
    const fields = await readForm(await rentalForm());
    expect(fields.map(({ name, kind }) => [name, kind])).toEqual([
      ["applicant_full_name", "text"],
      ["email_address", "text"],
      ["postcode", "text"],
      ["office_ref", "text"],
      ["agree_terms", "checkbox"],
    ]);
    expect(fields.find(({ name }) => name === "office_ref")?.readOnly).toBe(
      true
    );
  });

  it("fills them and reads back what the saved file holds", async () => {
    const filled = await fillForm(
      await rentalForm(),
      new Map([
        ["applicant_full_name", "Asha Rao"],
        ["email_address", "asha.rao@example.org"],
        ["postcode", "560001"],
        ["office_ref", "WRITTEN"],
        ["agree_terms", "on"],
      ])
    );
    expect(Object.fromEntries(filled.holds)).toMatchObject({
      applicant_full_name: "Asha Rao",
      email_address: "asha.rao@example.org",
      postcode: "560001",
      agree_terms: "on",
    });
    // A read-only field is never written.
    expect(filled.holds.get("office_ref")).not.toBe("WRITTEN");
    // A fresh read of the saved bytes agrees.
    const again = await readForm(filled.bytes);
    expect(
      again.find(({ name }) => name === "applicant_full_name")?.value
    ).toBe("Asha Rao");
  });

  it("reads a PDF with no form as no fields, and refuses what is no PDF", async () => {
    expect(await readForm(await rentalForm(false))).toEqual([]);
    await expect(readForm(new TextEncoder().encode("hello"))).rejects.toThrow(
      /could not be read/u
    );
  });
});
