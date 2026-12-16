/**
 * What the sign-up page asks our server as someone types (decision TV1), and the QR codes its
 * computer view draws (TV2): the number read here as the page once read it in the browser, every
 * gate state's own line, the route by device, and each code read back by our own reader from the
 * very path the page draws. Made-up numbers and links.
 */
import { describe, expect, it } from "vitest";
import { readQrCode } from "@core/commerce/qr/decode";
import { portalCopySchema } from "../copy";
import { dialCodeOf, readTypedNumber } from "../number";
import { qrPictureOf } from "../qr";
import { smsQrText, telegramStartLink } from "../routing";
import { portalAnswer } from "../view";
import type { MarketView, ViewAsk } from "../view";

/** The page's own words as the schema gives them, with a made-up product's name in them. */
const words = portalCopySchema.parse(
  JSON.parse(
    JSON.stringify(portalCopySchema.parse({})).replaceAll("{{name}}", "Agent")
  )
);

const both = ["imessage", "telegram"] as const;
const views = {
  US: {
    market: "us",
    state: "open",
    apps: both,
    capFull: false,
    attest: false,
    noTraining: true,
  },
  AU: {
    market: "au",
    state: "invite_only",
    apps: ["telegram"],
    capFull: false,
    attest: false,
    noTraining: true,
  },
  IN: {
    market: "in",
    state: "invite_only",
    apps: both,
    capFull: true,
    attest: true,
    noTraining: true,
  },
  GB: {
    market: "uk",
    state: "held",
    apps: [],
    capFull: false,
    attest: false,
    noTraining: false,
  },
} satisfies Readonly<Record<string, MarketView>>;

const none = { state: "none" } as const;

function answer(
  ask: Partial<ViewAsk>,
  invite: Parameters<typeof portalAnswer>[0]["invite"] = none
) {
  return portalAnswer({
    words,
    views,
    invite,
    teamPass: false,
    inApp: false,
    ask: { device: "ios", ...ask },
  });
}

/** Our own path, back to modules, then to pixels with a quiet zone, as a camera would see it. */
function readPath(picture: { readonly size: number; readonly path: string }) {
  const dark = Array.from({ length: picture.size }, () =>
    Array.from({ length: picture.size }, () => false)
  );
  for (const run of picture.path.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/gu)) {
    const [, x = "0", y = "0", width = "0"] = run;
    for (let at = 0; at < Number(width); at += 1) {
      const row = dark[Number(y)];
      if (row) row[Number(x) + at] = true;
    }
  }
  const scale = 3;
  const quiet = 4;
  const side = (picture.size + quiet * 2) * scale;
  return readQrCode({
    width: side,
    height: side,
    dark: (x, y) =>
      dark[Math.floor(y / scale) - quiet]?.[Math.floor(x / scale) - quiet] ===
      true,
  });
}

describe("a number typed on the page, read on our server (TV1)", () => {
  it("reads a number in full, or in the country the page shows, and nothing else", () => {
    expect(readTypedNumber("+1 202 555 0143", undefined)).toEqual({
      valid: true,
      e164: "+12025550143",
      country: "US",
    });
    expect(readTypedNumber("0412 345 678", "AU")).toEqual({
      valid: true,
      e164: "+61412345678",
      country: "AU",
    });
    expect(readTypedNumber("+1555", "US")).toEqual({ valid: false });
    expect(readTypedNumber("98765 43210", undefined)).toEqual({ valid: false });
    expect(readTypedNumber("+9".repeat(13), undefined)).toEqual({
      valid: false,
    });
    expect(readTypedNumber("   ", "US")).toBeUndefined();
    expect(readTypedNumber(undefined, "US")).toBeUndefined();
  });

  it("gives each country the list names its calling code", () => {
    expect(dialCodeOf("IN")).toBe("+91");
    expect(dialCodeOf("AU")).toBe("+61");
    expect(dialCodeOf("ZZ")).toBeUndefined();
  });
});

describe("what the page shows for where someone is (TV1)", () => {
  it("opens the way in where the market is open", () => {
    const open = answer({ number: "+12025550143" });
    expect(open).toMatchObject({
      kind: "open",
      country: "US",
      waitlist: false,
      route: { primary: "imessage", secondary: ["telegram"] },
    });
    expect(open.line).toBeUndefined();
  });

  it("says each closed state in its own line, and offers to hold a place only where it should", () => {
    expect(answer({ number: "+61412345678" })).toMatchObject({
      kind: "invite_only",
      line: words.inviteOnly.replace("{{country}}", "Australia"),
      waitlist: true,
    });
    expect(answer({ number: "+919876543210" })).toMatchObject({
      kind: "full",
      line: words.full,
      attest: true,
    });
    expect(answer({ number: "+442079460958" })).toMatchObject({
      kind: "held",
      line: words.held,
      waitlist: false,
    });
  });

  // The founders' private-window check (SMS1, OBW2): the page asks the number alone, so the
  // device's own guess at a market that is not open brings no box and no email; the number's
  // market does, once it is typed. The guess still preselects the country, and since OB-1 says no
  // not-yet line until a number is typed: the waitlist is told after details, never on arrival.
  it("offers the waitlist's box only for a number typed, never for the device's guess", () => {
    const guessed = answer({ zone: "Australia/Sydney" });
    expect(guessed).toMatchObject({
      country: "AU",
      kind: "invite_only",
      waitlist: false,
    });
    expect(guessed.line).toBeUndefined();
    expect(
      answer({ zone: "Australia/Sydney" }, { state: "expired", market: "au" })
    ).toMatchObject({ line: words.inviteExpired, waitlist: false });
    expect(answer({ zone: "Australia/Sydney", number: "0412" })).toMatchObject({
      kind: "invalid",
      waitlist: false,
    });
    expect(
      answer({ zone: "Australia/Sydney", number: "0412 345 678" })
    ).toMatchObject({ kind: "invite_only", waitlist: true });
    expect(
      answer({ zone: "America/New_York", number: "+61412345678" })
    ).toMatchObject({ country: "AU", waitlist: true });
    expect(
      answer({ zone: "Australia/Sydney", number: "+12025550143" })
    ).toMatchObject({ country: "US", kind: "open", waitlist: false });
  });

  // OB-1: on first paint, before anything is typed, no state the device's guess lands on says it
  // isn't open, is by invite or is full; held and denied, which no number changes, keep theirs.
  it("says no waitlist, invite-only or full line on first paint, and keeps held's", () => {
    for (const zone of ["Australia/Sydney", "Asia/Kolkata", "Asia/Calcutta"]) {
      const first = answer({ zone });
      expect(["invite_only", "full", "waitlist"]).toContain(first.kind);
      expect(first.line).toBeUndefined();
    }
    expect(answer({ zone: "Europe/London" })).toMatchObject({
      kind: "held",
      line: words.held,
    });
    // Typed, each says its own line as before.
    expect(
      answer({ zone: "Asia/Kolkata", number: "98765 43210" })
    ).toMatchObject({ kind: "full", line: words.full });
  });

  it("says a number is not one only once something was typed", () => {
    expect(answer({ number: "+1555" })).toMatchObject({
      kind: "invalid",
      line: words.invalid,
    });
    expect(answer({})).toMatchObject({ kind: "invalid", line: undefined });
  });

  it("preselects from the device's zone, then a language's region, and a chosen country wins", () => {
    expect(answer({ zone: "Asia/Calcutta" }).country).toBe("IN");
    expect(answer({ languages: ["en-AU"] }).country).toBe("AU");
    expect(answer({ zone: "Asia/Kolkata", country: "US" }).country).toBe("US");
    // A national number is read in the country the page shows.
    expect(
      answer({ zone: "Australia/Sydney", number: "0412 345 678" })
    ).toMatchObject({
      country: "AU",
      kind: "invite_only",
    });
  });

  it("names the inviter on a valid invite, and says why one cannot be spent", () => {
    const valid = { state: "valid", market: "au", inviter: "Dhruv" } as const;
    expect(answer({ number: "+61412345678" }, valid)).toMatchObject({
      kind: "open",
      line: words.invited.replace("{{inviter}}", "Dhruv"),
    });
    expect(answer({ number: "+919876543210" }, valid)).toMatchObject({
      kind: "invite_wrong_market",
      line: words.inviteWrongMarket
        .replace("{{inviteCountry}}", "AU")
        .replace("{{country}}", "India"),
    });
    expect(
      answer({ number: "+61412345678" }, { state: "expired", market: "au" })
        .line
    ).toBe(words.inviteExpired);
  });

  it("opens the chat app each device has, and on a computer the codes for the phone", () => {
    expect(
      answer({ device: "android", zone: "America/New_York" }).route
    ).toMatchObject({ primary: "telegram" });
    expect(
      answer({ device: "mac", zone: "America/New_York" }).route
    ).toMatchObject({
      primary: "qr",
      qrOrder: ["imessage", "telegram"],
    });
    expect(
      answer({ device: "windows", zone: "America/New_York" }).route
    ).toMatchObject({
      primary: "qr",
      qrOrder: ["telegram", "imessage"],
    });
  });
});

describe("the codes a computer shows the phone (TV2)", () => {
  it("draws a path that our own reader reads back as the visit's own link", () => {
    const texts = [
      smsQrText("+15555550123", "Hi Agent! (ref K7QF2M)"),
      telegramStartLink(
        "https://t.me/agent_test_bot",
        "go_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"
      ),
    ];
    for (const text of texts) {
      const picture = qrPictureOf(text);
      expect(picture).toBeDefined();
      if (!picture) continue;
      expect((picture.size - 17) % 4).toBe(0);
      expect(readPath(picture)).toBe(text);
      // A few kilobytes a code, so both fit in the page's budget many times over.
      expect(picture.path.length).toBeLessThan(12_000);
    }
  });

  it("has no code past what one can hold", () => {
    expect(qrPictureOf("z".repeat(3000))).toBeUndefined();
  });
});
