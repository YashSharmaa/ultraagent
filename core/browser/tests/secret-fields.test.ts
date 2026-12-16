/**
 * A password, card or code is never typed by a model. Two in-page readers say
 * whether a field is secret: `readPage`, which marks what a reading shows, and `readTarget`, which
 * every typing gate reads. They run inside the page, from their own source, so each writes the
 * pattern out; they must say the same thing. A PIN, a `cc-number` named field and a field whose
 * autocomplete names a password were secret to the first and not to the second (cold audit 118).
 */
import { describe, expect, it } from "vitest";
import { readPage, readTarget } from "@core/ports/browser-page";

/** The name-and-id pattern a reader's source tests a field with. */
function namePatternOf(source: string) {
  return /\/card\.\?number[^/]*\/iu/u.exec(source)?.[0];
}

describe("the secret-field readers", () => {
  it("test a field's name and id with the same pattern", () => {
    const page = namePatternOf(readPage.toString());
    const target = namePatternOf(readTarget.toString());
    expect(page).toBeDefined();
    expect(target).toBe(page);
    expect(target).toContain("pin\\b");
    expect(target).toContain("cc-?num");
  });

  it("both read an autocomplete that names a password as secret", () => {
    expect(readPage.toString()).toMatch(/includes\("password"\)/u);
    expect(readTarget.toString()).toMatch(/includes\("password"\)/u);
  });
});
