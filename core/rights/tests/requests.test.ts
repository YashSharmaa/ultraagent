import { describe, expect, it } from "vitest";
import { asksForReceipt, confirmsErasure, rightsRequestIn } from "../requests";

describe("what the door reads as a rights request", () => {
  it.each([
    ["What do you know about me?", "remember"],
    ["what do you remember about me", "remember"],
    ["show me my memory", "remember"],
    ["what do you hold about me", "know"],
    ["what's stored about me", "know"],
    ["my full record", "know"],
    ["show me my full record", "know"],
    ["show me everything you know about me", "know"],
    ["What did you do?", "did"],
    ["what have you done for me", "did"],
    ["Export my data", "export"],
    ["download all my data", "export"],
    ["send me a copy of my data", "export"],
    ["Delete everything.", "erase"],
    ["erase my account", "erase"],
    ["forget me", "erase"],
  ])("reads %j as %s", (text, kind) => {
    expect(rightsRequestIn(text)).toBe(kind);
  });

  // Anything longer may be about something else. A model reads it, and it has a tool for each.
  it.each([
    "please delete everything in my downloads folder",
    "delete everything from that email",
    "can you tell me what you did with the flight",
    "what do you know about me and my brother",
    "export my data to a spreadsheet for the accountant",
    "forget me not is my favourite flower",
    "delete",
    "yes",
    "",
  ])("does not read %j as one", (text) => {
    expect(rightsRequestIn(text)).toBeUndefined();
  });
});

describe("what counts as a typed yes to a deletion", () => {
  it.each(["DELETE", "delete", "Delete.", "yes delete", "delete it"])(
    "takes %j",
    (text) => {
      expect(confirmsErasure(text)).toBe(true);
    }
  );

  // A yes that could answer anything must not delete anything.
  it.each([
    "yes",
    "ok",
    "go ahead",
    "do it",
    "sure",
    "delete that one",
    "dont delete",
    "no delete",
  ])("refuses %j", (text) => {
    expect(confirmsErasure(text)).toBe(false);
  });

  it("does not take the request itself as the yes to it", () => {
    // Saying it twice asks twice. Otherwise the second "delete everything" deletes everything.
    expect(rightsRequestIn("delete everything")).toBe("erase");
    expect(confirmsErasure("delete everything")).toBe(false);
  });
});

describe("asking for a deletion's receipt", () => {
  it.each([
    "send my receipt",
    "Send me my receipt",
    "my receipt",
    "where's my deletion receipt?",
    "can i have my signed receipt please",
  ])("reads %j", (text) => {
    expect(asksForReceipt(text)).toBe(true);
  });

  it.each(["send my receipt to ravi", "the receipt from amazon", "receipts"])(
    "leaves %j to a model",
    (text) => {
      expect(asksForReceipt(text)).toBe(false);
    }
  );
});
