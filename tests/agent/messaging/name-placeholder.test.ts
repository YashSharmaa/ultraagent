/**
 * A letter's name slot (OS-3, ruling E4). The replay's S26 sent a note signed "[Your name]" to a
 * person whose name we held, as the last of four bubbles. Code fills the slot where the name under
 * a sign-off stands, found by where it stands and never by what the brackets say; with no name it
 * goes with its line. Made-up people, and two far variants: Devanagari, and a sign-off with the slot
 * on its own line in Spanish.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  composeBubbles,
  hasNameSlot,
  withSenderName,
} from "@core/turn/style-guard";

const note = [
  "Dear Mr. Raghav Mehta,",
  "We would be delighted if you could join us for dinner at our home this Saturday at 8 pm. Please let us know if you can attend.",
  "Warm regards,",
  "[Your name]",
].join("\n");

describe("a letter's name slot", () => {
  it("becomes the name they go by, and the letter goes as one bubble (the replay's S26)", () => {
    expect(hasNameSlot(note)).toBe(true);
    const signed = withSenderName(note, "Kabir");
    expect(signed.split("\n").at(-1)).toBe("Kabir");
    expect(signed).not.toContain("[");
    expect(composeBubbles(signed, "depth").bubbles).toEqual([signed]);
  });

  it("goes with its line where no name is known, never shown", () => {
    const unsigned = withSenderName(note, undefined);
    expect(unsigned.split("\n").at(-1)).toBe("Warm regards,");
    expect(unsigned).not.toContain("[");
  });

  it("is the same case in Devanagari, whatever the brackets say", () => {
    const letter =
      "प्रिय सुनीता जी,\nशनिवार शाम सात बजे हमारे घर खाने पर आइए।\nसादर,\n[आपका नाम]";
    expect(withSenderName(letter, "अनन्या")).toBe(
      "प्रिय सुनीता जी,\nशनिवार शाम सात बजे हमारे घर खाने पर आइए।\nसादर,\nअनन्या"
    );
  });

  it("fills a slot after a sign-off on the same line, and one in bold", () => {
    expect(
      withSenderName(
        "Hola Marta,\nNos vemos el viernes.\nUn abrazo, [Tu nombre]",
        "Lucía"
      )
    ).toBe("Hola Marta,\nNos vemos el viernes.\nUn abrazo,\nLucía");
    expect(
      withSenderName("Hi Ben,\nSee you at 6.\nThanks,\n**[Name]**", "Ama")
    ).toBe("Hi Ben,\nSee you at 6.\nThanks,\nAma");
  });

  it("is only the slot that ends a letter, never one under its greeting or in its body (OX5)", () => {
    // A slot under the greeting is the body the model left open, not a name.
    expect(
      withSenderName(
        "Hi Sam,\n[Paste the meeting notes here]\nThanks,\n[Your name]",
        "Kabir"
      )
    ).toBe("Hi Sam,\n[Paste the meeting notes here]\nThanks,\nKabir");
    // With no name known, a slot in the body is never dropped.
    const invite = "Dear team,\n[Event details]\nSee you there,";
    expect(hasNameSlot(invite)).toBe(false);
    expect(withSenderName(invite, undefined)).toBe(invite);
    expect(
      withSenderName(
        "प्रिय टीम,\n[कार्यक्रम का विवरण]\nधन्यवाद,\n[आपका नाम]",
        undefined
      )
    ).toBe("प्रिय टीम,\n[कार्यक्रम का विवरण]\nधन्यवाद,");
  });

  it("leaves every slot as written where the reply holds more than one letter (OG7)", () => {
    // Their own letter and one their sister sends: one yes to "do they sign it" cannot say whose
    // name goes under which, so neither slot is filled or dropped, and nothing asks.
    const two = [
      "Here is yours:",
      "",
      "Dear Mr Okonkwo,",
      "Thank you for fixing the boiler so quickly.",
      "Regards,",
      "[Your name]",
      "",
      "And one for your sister:",
      "",
      "Dear Mr Okonkwo,",
      "Thank you from flat 4 as well.",
      "Regards,",
      "[Your sister's name]",
    ].join("\n");
    expect(withSenderName(two, "Adaeze")).toBe(two);
    expect(withSenderName(two, undefined)).toBe(two);
    expect(hasNameSlot(two)).toBe(false);
    const hindi =
      "प्रिय मकान मालिक जी,\nकिराया कल भेज दूँगी।\nसादर, [आपका नाम]\n\nप्रिय मकान मालिक जी,\nमेरा किराया भी कल आएगा।\nसादर, [आपकी माँ का नाम]";
    expect(withSenderName(hindi, "मीरा")).toBe(hindi);
  });

  it("fills the name in a signature block and leaves its other slots for them", () => {
    expect(
      withSenderName(
        "Dear Ms Okafor,\nThe report is attached.\nKind regards,\n[Your name]\n[Your phone number]\n\nWant it shorter?",
        "Chidi"
      )
    ).toBe(
      "Dear Ms Okafor,\nThe report is attached.\nKind regards,\nChidi\n[Your phone number]\n\nWant it shorter?"
    );
  });

  it("leaves every other bracket as it is", () => {
    for (const text of [
      "[Attachment: invoice.pdf]\nHere is the invoice.",
      "Pay [amount] by Friday.",
      "Total:\n[to be confirmed]",
      "The plan is ready.\n[Open the page]",
      "Here are both,\n[1]",
      "See you then,\n[https://example.org/map]",
    ]) {
      expect(hasNameSlot(text)).toBe(false);
      expect(withSenderName(text, "Kabir")).toBe(text);
    }
  });

  it("is filled on the reply path before the reply is cut into bubbles", () => {
    const source = readFileSync("agent/lib/messaging/outbound.ts", "utf8");
    const filled = source.indexOf("await signedAsThem(turn, shown)");
    expect(filled).toBeGreaterThan(-1);
    expect(filled).toBeLessThan(source.indexOf("decideReplyDelivery({"));
  });
});
