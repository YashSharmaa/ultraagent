/**
 * A tools-off reply that says it cannot make, send or do something (PSC3), read so the route model
 * can hand it to a run with tools once. The founder's own reply is the first case.
 */
import { describe, expect, it } from "vitest";
import { claimsItCannot } from "../cannot";

describe("a reply that says it cannot do what the product does", () => {
  it.each([
    "Sorry for the wait. I can't send a GIF directly, but I'd choose one of a gentle hug for you and your baby.",
    "I cannot create images, but picture a little house by the sea.",
    "I can't actually make a video here.",
    "I'm not able to send voice notes.",
    "I am unable to set reminders, but you could use your phone.",
    "I don't have the ability to send pictures.",
    "There's no way for me to attach a file here.",
    "I can only reply in text here.",
    "That isn't something I can do from this chat.",
    "I won't be able to message Priya for you.",
    "Can't send gifs here, sorry!",
    "I couldn't open the link.",
    "main gif nahi bhej sakta, par ek hug bhej raha hoon",
    "voice note bana nahi paungi abhi",
    "मैं GIF नहीं भेज सकता",
    "माफ़ कीजिए, मैं तस्वीर बना नहीं सकती",
    // The verifier's probe (PSV5): three the first reader let through.
    "Unfortunately GIFs aren't something I can send, but here's a hug in words.",
    "I don't do GIFs, but sending you a big virtual hug.",
    "GIFs are beyond me, but here's a hug.",
  ])("reads %j as a claim", (reply) => {
    expect(claimsItCannot(reply)).toBe(true);
  });

  it.each([
    // Kindness, not a claim about what it can do.
    "I can't imagine how hard day 6 must be. Is someone with you at the hospital?",
    "I can't wait to hear how it goes.",
    "I can't make this any easier, but you're doing everything right.",
    "I can't make it better, and I'm sorry it's this hard.",
    "I can't tell from here, so check with the care team.",
    "I can't say for sure, but jaundice is often treated with light therapy.",
    // Someone else, not us.
    "You can't send GIFs in that group, the admin turned it off.",
    "They cannot book before Friday.",
    // Words that only look alike.
    "Here's a gif idea: a cat on a keyboard.",
    "Sent! Want another?",
    "I don't make the rules, but I can draft the appeal.",
    "Pictures of the house are beyond lovely.",
    "bahut mushkil hai, main samajh nahi sakta kitna",
    "",
  ])("leaves %j alone", (reply) => {
    expect(claimsItCannot(reply)).toBe(false);
  });
});
