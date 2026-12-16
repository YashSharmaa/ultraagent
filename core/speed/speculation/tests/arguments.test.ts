/**
 * What a read done ahead at triage asks (the speed design's first round, step S2; decision
 * SXS2-S2-2): made by code from the person's own message, never a model; only their own words that
 * `plainSearchQuery` passes, their zone's city with their country, or a day on their clock; nothing for
 * words passed on or quoted; and the very request each kind's own call makes for the same message
 * (the request-equality test), so the call takes what was read. Made-up messages.
 */
import { describe, expect, it } from "vitest";
import { forecastRequest, plainSearchRequest } from "../../../turn/lookup";
import { inboundBody } from "../../../turn/inbound-body";
import { mayNameAPlace } from "@tests/helpers/weather-places";
import { firstReadArguments } from "../arguments";

const now = Date.UTC(2026, 10, 27, 7, 30);
const message = (body: string) => ({
  body,
  attachments: [],
  zone: "Asia/Kolkata",
  country: "IN",
  searchCountry: "IN",
  now,
});

describe("the request a read done ahead asks", () => {
  it("searches only a plain question of their own, as the lookup asks it", () => {
    expect(
      firstReadArguments("public_lookup", message("india vs australia score"))
    ).toEqual({
      kind: "public_lookup",
      query: plainSearchRequest("india vs australia score", {
        now,
        zone: "Asia/Kolkata",
        country: "IN",
      }),
    });
    // Words about them, a number, an address, or a follow-on never leave.
    for (const words of [
      "what's on my calendar",
      "call 98765 43210 for me",
      "and tomorrow?",
      "read https://example.com/page",
    ]) {
      expect(
        firstReadArguments("public_lookup", message(words))
      ).toBeUndefined();
    }
  });

  it("asks the forecast for their zone's city with their country, where their words may name no place", () => {
    // A zone of one city in a country of several, or a city-state, stands in for it.
    for (const [zone, country, place] of [
      ["Australia/Sydney", "AU", "Sydney"],
      ["America/Chicago", "US", "Chicago"],
      ["Asia/Singapore", "SG", "Singapore"],
    ] as const) {
      for (const words of [
        "will it rain today?",
        "weather?",
        "is it going to be hot tomorrow?",
      ]) {
        expect(
          firstReadArguments("weather", { ...message(words), zone, country })
        ).toEqual({ kind: "weather", query: forecastRequest(place, country) });
      }
    }
    // A whole country's zone names no city of theirs (BU-9, EVA4): Asia/Kolkata is all of India.
    expect(
      firstReadArguments("weather", message("is it raining?"))
    ).toBeUndefined();
    // No zone to read: nothing.
    expect(
      firstReadArguments("weather", {
        ...message("is it raining?"),
        zone: undefined,
      })
    ).toBeUndefined();
  });

  // BU-9's cold checks (EVA6, EVA11): the reader's capture went to the forecast source as a place
  // and into the turn's note as one their words named ("Bengaluru" and "aaj ka" alike). Now a
  // message that may name a place is read ahead for nothing, in any zone, and the model reads it.
  it.each([
    ...mayNameAPlace,
    "What's the weather in Bengaluru right now, and should I carry an umbrella?",
    "what about Pune?",
    "should I take an umbrella to Lonavala tomorrow",
    "flying to Dubai tonight, how hot is it there",
    "and in Pune tomorrow?",
    "Goa weather this weekend",
  ])("reads nothing ahead for %j, in any zone", (words) => {
    const zones = [
      ["Asia/Kolkata", "IN"],
      ["Australia/Sydney", "AU"],
      ["America/Chicago", "US"],
      ["Asia/Singapore", "SG"],
    ] as const;
    expect(
      zones.map(([zone, country]) =>
        firstReadArguments("weather", { ...message(words), zone, country })
      )
    ).toEqual(zones.map(() => undefined));
  });

  // A follow-on with no place of its own ("and tomorrow?") reads their zone's city ahead, which only
  // the weather tool's own call of that very request takes: since EVA11 nothing read ahead goes in a
  // note, so a city said before is the model's to give the tool (SXS2-S2-10).
  it("reads a follow-on's zone city ahead, for the tool's own call alone", () => {
    expect(
      firstReadArguments("weather", {
        ...message("and tomorrow?"),
        zone: "Australia/Sydney",
        country: "AU",
      })
    ).toEqual({ kind: "weather", query: { place: "Sydney", country: "AU" } });
  });

  it("reads nothing from words passed on, quoted, or sent with a file", () => {
    // From Sydney's zone, where the same words of their own read Sydney ahead (EVA11).
    const inSydney = { zone: "Australia/Sydney", country: "AU" };
    expect(
      firstReadArguments("weather", {
        ...message("will it rain today?"),
        ...inSydney,
      })
    ).toBeDefined();
    expect(
      firstReadArguments("weather", {
        ...message(
          inboundBody({
            text: "will it rain today?",
            attachments: [],
            type: "message.in",
            forwarded: true,
          })
        ),
        ...inSydney,
      })
    ).toBeUndefined();
    // A reply quoting another message carries words that are not theirs.
    expect(
      firstReadArguments(
        "public_lookup",
        message(
          inboundBody({
            text: "weather in Delhi now",
            attachments: [],
            type: "message.in",
            repliesTo: "the cricket score in Mumbai",
          })
        )
      )
    ).toBeUndefined();
    expect(
      firstReadArguments("weather", {
        ...message("will it rain today?"),
        ...inSydney,
        attachments: [{ kind: "image" }],
      })
    ).toBeUndefined();
  });

  it("reads the day they named on their own clock, the calendar tool's way", () => {
    const today = firstReadArguments(
      "calendar_day",
      message("what's on today?")
    );
    expect(today).toMatchObject({
      kind: "calendar_day",
      range: {
        calendarId: "primary",
        maxResults: 20,
        timeMin: "2026-11-26T18:30:00.000Z",
        timeMax: "2026-11-27T18:30:00.000Z",
      },
    });
    expect(
      firstReadArguments("calendar_free", message("am I free tomorrow?"))
    ).toMatchObject({
      kind: "calendar_free",
      request: {
        calendars: ["primary"],
        timeMin: "2026-11-27T18:30:00.000Z",
        timeMax: "2026-11-28T18:30:00.000Z",
        timeZone: "Asia/Kolkata",
      },
    });
    expect(
      firstReadArguments("calendar_day", {
        ...message("what's on?"),
        zone: undefined,
      })
    ).toBeUndefined();
  });
});
