/**
 * A link is never rewritten (QC4): the cleaner that leaves a phone-length number or an email address
 * off a page's words wrote "[number left off]" inside the digits of a statute's address and a
 * circular's file name. A link is kept whole, as the page's own link rule cleans it, and only the
 * words around it are cleaned. Made-up pages and addresses, in several shapes.
 */
import { describe, expect, it } from "vitest";
import { pageText } from "../assemble";

const rules = {
  keepContacts: false,
  leftOff: { email: "[email left off]", number: "[number left off]" },
} as const;

describe("links in a page's words (QC4)", () => {
  it.each([
    "https://law.example.gov/bitstream/123456789/2251/1/A201713.pdf",
    "https://tax.example.in/pdf/Final_Master_Circular_20180321.pdf",
    "https://archive.example.org/details/report-2024-0034567890",
    "http://statistik.example.de/tabellen/12411-0001",
    "https://maps.example.com/place/@12.9716,77.5946,15z",
  ])("keeps %s whole", (link) => {
    const said = pageText(`The official text is here: ${link}.`, rules);
    expect(said).toBe(`The official text is here: ${link}.`);
  });

  it("leaves off a link whose path names a phone number (QZ8)", () => {
    expect(
      pageText(
        "Call the agent: https://homes.example/agents/+61-412-345-678/call today",
        rules
      )
    ).toBe("Call the agent:  today");
  });

  it("still leaves off a phone number and an email address in the words beside a link", () => {
    expect(
      pageText(
        "Call +44 20 7946 0958 or write to desk@clinic.example, see https://clinic.example/forms/20231107",
        rules
      )
    ).toBe(
      "Call [number left off] or write to [email left off], see https://clinic.example/forms/20231107"
    );
  });

  it("cleans a link by the link rule, never by a placeholder inside it", () => {
    const said =
      pageText(
        "Book at https://book.example.com/slot/4471?phone=9876543210&day=3",
        rules
      ) ?? "";
    expect(said).not.toContain("left off");
    expect(said).not.toContain("9876543210");
    expect(said).toContain("https://book.example.com/slot/4471");
  });

  it("drops a link that carries someone's address, rather than rewriting inside it", () => {
    const said =
      pageText(
        "Their profile: https://people.example.com/u/ravi.k@mail.example/cv",
        rules
      ) ?? "";
    expect(said).not.toContain("ravi.k@mail.example");
    expect(said).not.toMatch(/https:\/\/people\.example\.com\/u\/\[/u);
  });
});
