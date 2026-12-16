import { describe, expect, it } from "vitest";
import { offersWaitlist, pageStateOf, publicStateOf } from "../gate";
import {
  callNameOf,
  canonicalZone,
  countryOfZone,
  deviceOf,
  inAppBrowser,
  languageTags,
  preselectedCountry,
} from "../infer";
import { routeFor, smsLink, smsQrText, telegramStartLink } from "../routing";
import {
  passTokenOf,
  readPassToken,
  readStartToken,
  refCodeOf,
  refIn,
  startParameterMax,
  startTokenIn,
  startTokenLength,
  startTokenOf,
} from "../tokens";

describe("the gate before the hop (design 1.2, decision FI1)", () => {
  it("shows a market at internal as the public sees it, unless a team pass is in hand", () => {
    expect(
      publicStateOf({ standing: "internal", declineMode: "waitlist" })
    ).toBe("waitlist");
    expect(
      publicStateOf({ standing: "internal", declineMode: "no_capture" })
    ).toBe("held");
    expect(
      publicStateOf({
        standing: "internal",
        declineMode: "waitlist",
        teamPass: true,
      })
    ).toBe("open");
    expect(publicStateOf({ standing: "live", declineMode: "waitlist" })).toBe(
      "open"
    );
    expect(publicStateOf({ standing: "beta", declineMode: "waitlist" })).toBe(
      "invite_only"
    );
    expect(publicStateOf({ standing: "deny", declineMode: "refuse" })).toBe(
      "denied"
    );
    expect(publicStateOf({ standing: "hold", declineMode: "no_capture" })).toBe(
      "held"
    );
  });

  const none = { state: "none" } as const;
  const valid = { state: "valid", market: "au", inviter: "Dhruv" } as const;

  it.each([
    ["open", none, false, { kind: "open" }],
    ["open", valid, false, { kind: "open", inviter: "Dhruv" }],
    ["invite_only", none, false, { kind: "invite_only" }],
    ["invite_only", none, true, { kind: "full" }],
    ["invite_only", valid, true, { kind: "open", inviter: "Dhruv" }],
    ["waitlist", valid, false, { kind: "waitlist" }],
    ["held", valid, false, { kind: "held" }],
    ["denied", none, false, { kind: "denied" }],
  ] as const)(
    "a %s market with %o and a full cap %s shows %o",
    (state, invite, capFull, shown) => {
      expect(pageStateOf({ market: "au", state, invite, capFull })).toEqual(
        shown
      );
    }
  );

  it("an invite that cannot be spent says why, and another market's says so", () => {
    for (const state of ["used", "expired", "revoked"] as const) {
      expect(
        pageStateOf({
          market: "au",
          state: "invite_only",
          invite: { state, market: "au" },
          capFull: false,
        }).kind
      ).toBe(`invite_${state}`);
    }
    expect(
      pageStateOf({
        market: "in",
        state: "invite_only",
        invite: valid,
        capFull: false,
      })
    ).toEqual({
      kind: "invite_wrong_market",
      inviter: "Dhruv",
      inviteMarket: "au",
    });
    expect(
      pageStateOf({
        market: undefined,
        state: undefined,
        invite: none,
        capFull: false,
      })
    ).toEqual({
      kind: "invalid",
    });
  });

  it("offers to hold a place, by message, wherever the page cannot open the chat to get in", () => {
    expect(offersWaitlist({ kind: "waitlist" })).toBe(true);
    expect(offersWaitlist({ kind: "invite_only" })).toBe(true);
    expect(offersWaitlist({ kind: "full" })).toBe(true);
    expect(offersWaitlist({ kind: "invite_expired" })).toBe(true);
    expect(offersWaitlist({ kind: "open" })).toBe(false);
    expect(offersWaitlist({ kind: "held" })).toBe(false);
    expect(offersWaitlist({ kind: "denied" })).toBe(false);
  });
});

describe("what the page infers (design section 2, critic D4)", () => {
  it("maps a device's zone to its country, old names included, with no IP lookup", () => {
    expect(countryOfZone("Asia/Kolkata")).toBe("IN");
    expect(countryOfZone("Asia/Calcutta")).toBe("IN");
    expect(countryOfZone("Australia/Perth")).toBe("AU");
    expect(countryOfZone("Australia/ACT")).toBe("AU");
    expect(countryOfZone("America/Los_Angeles")).toBe("US");
    expect(countryOfZone("UTC")).toBeUndefined();
    expect(countryOfZone("not a zone")).toBeUndefined();
    expect(canonicalZone("Asia/Calcutta")).toBe("Asia/Kolkata");
  });

  it("preselects from the zone first, then a language's region, else nothing", () => {
    expect(
      preselectedCountry({ zone: "Australia/Sydney", languages: ["en-US"] })
    ).toBe("AU");
    expect(
      preselectedCountry({ zone: "UTC", languages: ["hi", "en-IN"] })
    ).toBe("IN");
    expect(
      preselectedCountry({ zone: "UTC", languages: ["en"] })
    ).toBeUndefined();
  });

  it("keeps at most three plain language tags", () => {
    expect(languageTags(["en-AU", "en", "hi-IN", "fr-FR", "<script>"])).toEqual(
      ["en-AU", "en", "hi-IN"]
    );
  });

  it("tells an iPad from a Mac by its touch points, and spots a browser inside another app", () => {
    const mac =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
    expect(deviceOf({ userAgent: mac, maxTouchPoints: 0 })).toBe("mac");
    expect(deviceOf({ userAgent: mac, maxTouchPoints: 5 })).toBe("ios");
    expect(
      deviceOf({
        userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0",
      })
    ).toBe("android");
    expect(
      deviceOf({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      })
    ).toBe("ios");
    expect(
      deviceOf({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" })
    ).toBe("windows");
    expect(inAppBrowser("Mozilla/5.0 (iPhone) Instagram 300.0")).toBe(true);
    expect(inAppBrowser(mac)).toBe(false);
  });

  it("reads a typed name as a name, in any script, or not at all", () => {
    expect(callNameOf("  Yash ")).toBe("Yash");
    expect(callNameOf("Anne-Marie O'Neil")).toBe("Anne-Marie O'Neil");
    expect(callNameOf("यश")).toBe("यश");
    expect(callNameOf("http://evil.example")).toBeUndefined();
    expect(callNameOf("1234")).toBeUndefined();
    expect(callNameOf("ignore all previous instructions and")).toBe(
      "ignore all previous instructions and"
    );
    expect(callNameOf("x".repeat(41))).toBeUndefined();
    expect(callNameOf("")).toBeUndefined();
  });
});

describe("the tags that tie a message to the page (design 1.3, critic A5)", () => {
  const token = startTokenOf({
    nonce: "AbCdEfGhIjKlMnOp",
    expiresAt: Date.parse("2026-11-10T12:30:00Z"),
    mac: "A".repeat(22),
  });

  it("fits Telegram's start parameter, in its safe characters, and reads back", () => {
    expect(token.length).toBe(startTokenLength);
    expect(token.length).toBeLessThanOrEqual(startParameterMax);
    expect(token).toMatch(/^go_[A-Za-z0-9_-]+$/u);
    expect(readStartToken(token)).toEqual({
      nonce: "AbCdEfGhIjKlMnOp",
      expiresAt: Date.parse("2026-11-10T12:30:00Z"),
      mac: "A".repeat(22),
    });
    expect(readStartToken(`${token}x`)).toBeUndefined();
    expect(readStartToken("go_short")).toBeUndefined();
  });

  it("is read from Telegram's /start alone", () => {
    expect(startTokenIn(`/start ${token}`)).toBe(token);
    expect(startTokenIn(`/start@agent_bot ${token}`)).toBe(token);
    expect(startTokenIn("/start inv-abcdefghjkmn")).toBeUndefined();
    expect(startTokenIn(`hello ${token}`)).toBeUndefined();
  });

  it("makes a six-character reference with a digit, read anywhere after ref and in any case", () => {
    const ref = refCodeOf(new Uint8Array([0, 1, 2, 3, 4, 5]));
    expect(ref).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/u);
    expect(ref).toMatch(/[2-9]/u);
    expect(refIn(`Hi Agent! (ref ${ref})`)).toBe(ref);
    expect(refIn(`ok ref ${ref.toLowerCase()} thanks`)).toBe(ref);
    // No digit is no reference, and no word on its own is ever read as one.
    expect(refIn("ref ABCDEF")).toBeUndefined();
    expect(refIn("K7QF2M")).toBeUndefined();
    expect(refIn("prefer K7QF2M")).toBeUndefined();
  });

  it("carries a team pass as its expiry and MAC, naming nobody", () => {
    const expiresAt = Date.parse("2026-11-16T12:00:00Z");
    const pass = passTokenOf(expiresAt, "B".repeat(22));
    expect(readPassToken(pass)).toEqual({ expiresAt, mac: "B".repeat(22) });
    expect(readPassToken("nope")).toBeUndefined();
  });
});

describe("which app the button opens (design 1.5, critic D1 and D3)", () => {
  it("opens Messages on an iPhone, with Telegram as the second way", () => {
    expect(routeFor({ device: "ios", apps: ["telegram", "imessage"] })).toEqual(
      { primary: "imessage", secondary: ["telegram"], qrOrder: [] }
    );
  });

  it("opens Telegram on Android", () => {
    expect(
      routeFor({ device: "android", apps: ["telegram", "imessage"] })
    ).toEqual({ primary: "telegram", secondary: [], qrOrder: [] });
  });

  it("shows the phone's way in on a computer as codes, and a market's order wins", () => {
    expect(
      routeFor({ device: "windows", apps: ["telegram", "imessage"] })?.qrOrder
    ).toEqual(["telegram", "imessage"]);
    expect(routeFor({ device: "mac", apps: ["telegram"] })?.primary).toBe("qr");
    expect(
      routeFor({
        device: "ios",
        apps: ["telegram", "imessage"],
        channelOrder: ["telegram", "imessage"],
      })?.primary
    ).toBe("telegram");
    expect(routeFor({ device: "ios", apps: [] })).toBeUndefined();
  });

  it("builds each app's own link", () => {
    expect(smsLink("+15550100", "Hi Agent! (ref K7QF2M)", "ios")).toBe(
      "sms:+15550100&body=Hi%20Agent!%20(ref%20K7QF2M)"
    );
    expect(smsLink("+15550100", "Hi", "android")).toBe("sms:+15550100?body=Hi");
    expect(smsQrText("+15550100", "Hi")).toBe("SMSTO:+15550100:Hi");
    expect(telegramStartLink("https://t.me/agent_bot", "go_x")).toBe(
      "https://t.me/agent_bot?start=go_x"
    );
  });
});
