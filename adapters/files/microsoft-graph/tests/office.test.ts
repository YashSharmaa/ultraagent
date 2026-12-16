/**
 * Adding words to a Word file inflates under the same one budget as reading one (finding 172):
 * a package whose parts unpack past it is refused before anything is written back.
 */
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { wordWithText } from "../office";

describe("adding words to a Word file", () => {
  it("refuses a package that unpacks past the budget", () => {
    const bytes = zipSync({
      "word/document.xml": strToU8(
        "<w:document><w:body><w:p/></w:body></w:document>"
      ),
      // Small on the wire, 65 MB inflated: a bomb's shape.
      "word/media/padding.bin": new Uint8Array(65 * 1024 * 1024),
    });
    expect(() => wordWithText(bytes, "one more line")).toThrow(
      expect.objectContaining({ code: "connector.too_large" })
    );
  });

  it("still adds a line to an ordinary file", () => {
    const bytes = zipSync({
      "word/document.xml": strToU8(
        "<w:document><w:body><w:p/><w:sectPr/></w:body></w:document>"
      ),
    });
    expect(wordWithText(bytes, "one more line").byteLength).toBeGreaterThan(0);
  });
});
