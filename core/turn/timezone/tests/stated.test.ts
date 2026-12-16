import { describe, expect, it } from "vitest";
import { alreadyAskedForZone, personZone, statedZone } from "../person";
import { acceptStatedZone, resolveZoneName, zoneForLetters } from "../stated";

const now = Date.parse("2026-11-05T07:38:00Z");

describe("letters", () => {
  it.each([
    ["IST", "IN", "Asia/Kolkata"],
    ["ist", "IN", "Asia/Kolkata"],
    ["IST", "IL", "Asia/Jerusalem"],
    ["IST", "IE", "Europe/Dublin"],
    ["IST", "SG", "Asia/Kolkata"],
    ["IST", undefined, "Asia/Kolkata"],
    ["PST", "US", "America/Los_Angeles"],
    ["PST", "PH", "Asia/Manila"],
    ["CST", "US", "America/Chicago"],
    ["CST", "CN", "Asia/Shanghai"],
    ["BST", "GB", "Europe/London"],
    ["BST", "BD", "Asia/Dhaka"],
    ["GMT", "GB", "Europe/London"],
    ["GMT", "GH", "Africa/Accra"],
    ["GMT", "IN", "UTC"],
    ["CET", "ES", "Europe/Madrid"],
    ["CET", "IN", "Europe/Berlin"],
    ["AST", "SA", "Asia/Riyadh"],
    ["AST", "KW", "Asia/Kuwait"],
    ["JST", "JP", "Asia/Tokyo"],
    ["UTC", "IN", "UTC"],
  ])("%s from %s is %s", (letters, country, zone) => {
    expect(zoneForLetters(letters, country, now)).toBe(zone);
  });

  it("does not take what is not letters for a zone", () => {
    expect(zoneForLetters("tokyo", "IN", now)).toBeUndefined();
  });

  it("reads a real name, and nothing else", () => {
    expect(resolveZoneName("Asia/Tokyo", "IN", now)).toBe("Asia/Tokyo");
    expect(resolveZoneName("IST", "IN", now)).toBe("Asia/Kolkata");
    expect(resolveZoneName("Tokyo", "IN", now)).toBeUndefined();
  });
});

describe("what they said", () => {
  const accept = (input: {
    zone: string;
    said: string;
    own: string;
    country?: string;
  }) => acceptStatedZone({ sharedLocations: [], now, ...input });

  it.each([
    ["Asia/Tokyo", "tokyo", "i'm in tokyo this week", "Asia/Tokyo"],
    ["Asia/Tokyo", "i'm in tokyo", "im in Tokyo this week", "Asia/Tokyo"],
    ["Asia/Kolkata", "delhi", "back in delhi now", "Asia/Kolkata"],
    ["America/New_York", "new york", "moved to new york", "America/New_York"],
    ["Europe/Paris", "nice", "i'm in nice till friday", "Europe/Paris"],
  ])("takes %s from their own words", (zone, said, own, expected) => {
    expect(accept({ zone, said, own })).toEqual({ zone: expected });
  });

  it("takes letters they typed, and the letters decide", () => {
    expect(
      accept({ zone: "Asia/Calcutta", said: "IST", own: "IST", country: "IN" })
    ).toEqual({ zone: "Asia/Kolkata" });
    expect(
      accept({ zone: "Asia/Kolkata", said: "IST", own: "IST", country: "IL" })
    ).toEqual({ zone: "Asia/Jerusalem" });
    expect(accept({ zone: "PST", said: "pst", own: "i'm on pst" })).toEqual({
      zone: "America/Los_Angeles",
    });
  });

  it("does not hear a word that is also letters", () => {
    expect(
      accept({ zone: "Asia/Tokyo", said: "eat tokyo", own: "i eat in tokyo" })
    ).toEqual({ zone: "Asia/Tokyo" });
    expect(
      accept({ zone: "Africa/Nairobi", said: "EAT", own: "we're on EAT" })
    ).toEqual({ zone: "Africa/Nairobi" });
  });

  it.each([
    ["a forward's city", "Asia/Tokyo", "tokyo", "what does this say?"],
    ["a model's guess", "Asia/Tokyo", "user is in tokyo", "what time is it"],
    ["words anyone uses", "Asia/Tokyo", "i am in the", "i am in the office"],
    ["nothing at all", "Asia/Tokyo", "", "hello"],
  ])("refuses %s", (_label, zone, said, own) => {
    expect(accept({ zone, said, own })).toEqual({ refused: "not_said" });
  });

  it("refuses what is not a zone, though they did say something", () => {
    expect(accept({ zone: "Tokyo", said: "tokyo", own: "in tokyo" })).toEqual({
      refused: "not_a_zone",
    });
  });

  describe("a place they shared", () => {
    const delhi = { latitude: 28.61, longitude: 77.2 };

    it("sets a zone that fits it", () => {
      expect(
        acceptStatedZone({
          zone: "Asia/Kolkata",
          said: "28.61, 77.2",
          own: "",
          sharedLocations: [delhi],
          now,
        })
      ).toEqual({ zone: "Asia/Kolkata" });
    });

    it("does not set one on the far side of the world", () => {
      expect(
        acceptStatedZone({
          zone: "America/New_York",
          said: "28.61, 77.2",
          own: "",
          sharedLocations: [delhi],
          now,
        })
      ).toEqual({ refused: "not_there" });
    });

    it("does not take coordinates they did not share", () => {
      expect(
        acceptStatedZone({
          zone: "Asia/Tokyo",
          said: "35.68, 139.69",
          own: "",
          sharedLocations: [delhi],
          now,
        })
      ).toEqual({ refused: "not_said" });
    });

    it("copes with the places zones wander furthest from their longitude", () => {
      for (const [zone, longitude] of [
        ["Asia/Shanghai", 87.6],
        ["Pacific/Kiritimati", -157.4],
        ["Europe/Madrid", -3.7],
      ] as const) {
        expect(
          acceptStatedZone({
            zone,
            said: `10.0, ${String(longitude)}`,
            own: "",
            sharedLocations: [{ latitude: 10, longitude }],
            now,
          })
        ).toEqual({ zone });
      }
    });
  });
});

describe("what is known about someone", () => {
  const phone = "+919876543210";

  it("is what they said, over what their number suggests", () => {
    expect(
      personZone(
        { timezone: "Asia/Tokyo", timezoneSource: "stated", phoneE164: phone },
        now
      )
    ).toEqual({ zone: "Asia/Tokyo", basis: "stated" });
  });

  it("goes back to their number when a stated stay runs out", () => {
    const stay = {
      timezone: "Asia/Tokyo",
      timezoneSource: "stated",
      phoneE164: phone,
      country: "IN",
    };
    expect(
      personZone({ ...stay, timezoneUntil: new Date(now + 1000) }, now)
    ).toEqual({ zone: "Asia/Tokyo", basis: "stated" });
    expect(
      personZone({ ...stay, timezoneUntil: new Date(now - 1000) }, now)
    ).toEqual({ zone: "Asia/Kolkata", basis: "assumed" });
  });

  it("is what was stored at onboarding, as an assumption", () => {
    expect(
      personZone({ timezone: "Asia/Kolkata", timezoneSource: "assumed" }, now)
    ).toEqual({ zone: "Asia/Kolkata", basis: "assumed" });
  });

  it("works it out for someone who came before anything was stored", () => {
    expect(personZone({ phoneE164: phone, country: "IN" }, now)).toEqual({
      zone: "Asia/Kolkata",
      basis: "assumed",
    });
  });

  it("takes a row from before anyone said which as what a channel stated", () => {
    expect(personZone({ timezone: "Asia/Kolkata" }, now)).toEqual({
      zone: "Asia/Kolkata",
      basis: "stated",
    });
  });

  it("is nothing, not UTC, with nothing to go on", () => {
    expect(personZone({}, now)).toEqual({ basis: "unknown" });
    expect(personZone({ country: "AU" }, now)).toEqual({ basis: "unknown" });
    expect(personZone({ phoneE164: "+61412345678" }, now)).toEqual({
      basis: "unknown",
    });
  });

  it("does not trust a stored name that is not a zone", () => {
    expect(
      personZone({ timezone: "Mars/Olympus", timezoneSource: "stated" }, now)
    ).toEqual({ basis: "unknown" });
  });

  it("gives the daily notice a zone only when they said it", () => {
    expect(
      statedZone({ timezone: "Asia/Tokyo", timezoneSource: "stated" }, now)
    ).toBe("Asia/Tokyo");
    expect(
      statedZone(
        { timezone: "America/New_York", timezoneSource: "assumed" },
        now
      )
    ).toBeUndefined();
    expect(statedZone({ phoneE164: phone }, now)).toBeUndefined();
  });
});

describe("whether they were already asked", () => {
  it.each([
    "What time zone are you in?",
    "what's your timezone?",
    "Which city are you in?",
    "where are you right now?",
  ])("reads %j as asking", (line) => {
    expect(alreadyAskedForZone(["hi there", line])).toBe(true);
  });

  it.each([
    "What city and time tonight?",
    "it's 1:07 pm in your time zone.",
    "Where are you going tomorrow",
    "gif. hard g, like gift.",
  ])("does not read %j as asking", (line) => {
    expect(alreadyAskedForZone([line])).toBe(false);
  });
});
