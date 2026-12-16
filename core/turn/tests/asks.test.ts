import { describe, expect, it } from "vitest";
import { asksSomething } from "../asks";

describe("whether a reply of ours asks them something", () => {
  it.each([
    "Which country are you in?",
    "Tell me which country you're in",
    "Got it. Let me know your dates.",
    "Please confirm the date",
    "Σε ποια χώρα είσαι;",
    "Σε ποια χώρα είσαι;",
    "¿En qué país estás?",
    "Dites-moi votre pays.",
    "Sag mir dein Land.",
    "Dimmi il paese.",
    "kaun sa country? ",
    "Country batao",
    "Aap kaun se shehar mein ho, batao",
    "अपना शहर बताइए।",
    "Which one — fixed or variable",
    "في أي بلد أنت؟",
  ])("reads %j as asking", (text) => {
    expect(asksSomething(text)).toBe(true);
  });

  it.each([
    "Sure, here are today's rates.",
    "Here are today's rates. Let me know if you need anything else.",
    "Done; the rates are below.",
    "Maple Bank pays 4.10% on a one-year deposit.",
    "Η Νορβηγία δεν είναι στην ΕΕ.",
    "Booked for 8pm",
  ])("reads %j as asking nothing", (text) => {
    expect(asksSomething(text)).toBe(false);
  });
});
