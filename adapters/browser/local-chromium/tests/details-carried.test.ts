/**
 * Whether a request carries one of their sealed details (decision BW53): compared by value, a whole
 * value as words of its own, never a word that is only a part of one. What a form writes (plus for a
 * space, percent-encoding) is undone before this is asked, in `requests.ts`.
 */
import { describe, expect, it } from "vitest";
import { PersonTrail } from "../scrub";

describe("a sealed detail, found whole in what a request carries (BW53)", () => {
  const trail = new PersonTrail();
  trail.typed(0, "Ann Lee");
  trail.typed(0, "ann@example.com");
  trail.typed(0, "12 Market Street, Sydney");
  trail.seal();

  it("finds each value whole, however it is cased or framed by spaces", () => {
    expect(trail.carries("email=x\nann@example.com\n")).toBe(true);
    expect(trail.carries("ANN@EXAMPLE.COM")).toBe(true);
    expect(trail.carries("name: Ann Lee please")).toBe(true);
    expect(trail.carries("to 12 Market Street, Sydney")).toBe(true);
  });

  it("finds no part of one: a first name, a street's word, a city", () => {
    expect(trail.carries("Ann")).toBe(false);
    expect(trail.carries("Market")).toBe(false);
    expect(trail.carries("Sydney hotels")).toBe(false);
    expect(trail.carries("q=Market+Street")).toBe(false);
  });

  it("finds nothing where nothing is sealed", () => {
    expect(new PersonTrail().carries("ann@example.com")).toBe(false);
  });
});
