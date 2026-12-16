/**
 * The proof that someone was told their own address (AMH19): words that say that exact address,
 * whole, and not a longer address that has it inside. Pure.
 */
import { describe, expect, it } from "vitest";
import { saysAddress } from "../address";

const address = "yash.ua@mail.example.com";

describe("words that say their address (AMH19)", () => {
  it("counts the whole address, in any case, wherever it stands in the words", () => {
    for (const words of [
      address,
      `Your own email is ${address}.`,
      `Your own email is ${address}, and it's yours.`,
      `Forward it to ${address}!`,
      `(${address})`,
      `<${address}>`,
      `Your own email:\n${address}\nForward anything to it.`,
      "Your own email is YASH.UA@MAIL.EXAMPLE.COM.",
      `mailto:${address}`,
    ]) {
      expect({ words, says: saysAddress(words, address) }).toEqual({
        words,
        says: true,
      });
    }
  });

  it("never counts a longer address that has it inside, a reply address, part of it, or nothing", () => {
    for (const words of [
      "",
      "Your own email is ready.",
      "yash.ua@mail.example",
      `ayash.ua@mail.example.com`,
      `x.yash.ua@mail.example.com`,
      `yash.ua@mail.example.com.au`,
      `yash.ua@mail.example.community`,
      `yash.ua@mail.example.com-mail.net`,
      "yash.ua+k3m9q2wz@mail.example.com",
      "yash.ua @mail.example.com",
    ]) {
      expect({ words, says: saysAddress(words, address) }).toEqual({
        words,
        says: false,
      });
    }
  });

  // am-close5 (AMH26): what follows a domain and cannot go on with one is punctuation, a dash
  // included, and the address said before it is said.
  it("counts it followed by any punctuation or a dash that cannot go on with a domain", () => {
    for (const end of [
      "_",
      "+",
      "%",
      "-",
      " - forward it there",
      "--",
      "-, then",
      "—",
      "–",
      "...",
      "?!",
      ":",
      ";",
      "'s inbox",
      "’s inbox",
      '"',
      "*",
      ".)",
      "]",
      "}",
      "/",
      "|",
      "~",
      "=",
      "#",
      "&",
    ]) {
      const words = `Your own email is ${address}${end}`;
      expect({ words, says: saysAddress(words, address) }).toEqual({
        words,
        says: true,
      });
    }
  });

  it("still never counts what goes on into a longer domain or another address after it", () => {
    for (const end of ["-mail.net", "-2", ".au", "a", "9", "@x.com"]) {
      const words = `Your own email is ${address}${end}`;
      expect({ words, says: saysAddress(words, address) }).toEqual({
        words,
        says: false,
      });
    }
  });

  it("counts one said whole beside a longer one", () => {
    expect(
      saysAddress(`not ayash.ua@mail.example.com but ${address}`, address)
    ).toBe(true);
  });

  it("says nothing for something that is not an address", () => {
    expect(saysAddress("yash.ua@", "yash.ua@")).toBe(false);
    expect(saysAddress("anything", "")).toBe(false);
  });
});
