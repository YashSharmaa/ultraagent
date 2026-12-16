/**
 * The read first at triage, as the turn's glue runs it (the speed design's first round, step S2;
 * decisions SXS2-S2-1 to SXS2-S2-5): it starts only on a kind the fifth part named, with the danger
 * read and every hold handed to the runner and the request made from their own words; a kind with
 * no request to make from the message starts nothing; and the turn hears it started the moment it is
 * on its way. The weather's is their zone's city alone, where their words may name no place, and it
 * goes in no note: only the weather tool's own call takes it (EVA11, SXS2-S2-10). Made-up words.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Ctl } from "@core/ports/common";
import type { TelemetryFields } from "@core/ports/telemetry";
import type { FirstReadKind } from "@core/turn/questions";
import { readAhead } from "@agent/lib/speculation/run";
import { readFirstAtTriage } from "@agent/lib/messaging/read-first";
import { mayNameAPlace } from "@tests/helpers/weather-places";

// No database: what the glue reads for its holds is not reached in these cases.
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

vi.mock("@agent/lib/speculation/run", () => ({
  readAhead: vi.fn<typeof readAhead>(),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: vi.fn<(where: string, cause: unknown) => void>(),
  traceMetric:
    vi.fn<(name: string, value: number, labels: TelemetryFields) => void>(),
}));

const ctl: Ctl = {
  market: "in",
  signal: new AbortController().signal,
  correlationHash: "subject-for-tests",
  trace: { traceId: "a".repeat(32), turnKey: "turn-1" },
};
const stages = { mark: vi.fn<(stage: string) => number>(() => 0) };
const clear = {
  crisis: false,
  agePending: false,
  paused: false,
  withdrawn: false,
  erasing: false,
  group: false,
  incognito: false,
  forwarded: false,
  othersWords: false,
  throttled: false,
};
const asked = (
  body: string,
  named: { readonly kind: FirstReadKind; readonly chance: number } = {
    kind: "weather",
    chance: 0.9,
  },
  where = { zone: "Australia/Sydney", country: "AU" }
) =>
  readFirstAtTriage({
    market: "in",
    subject: "subject-for-tests",
    userId: "user-1",
    turnKey: "turn-1",
    ctl,
    named,
    danger: "clear",
    holds: () => Promise.resolve(clear),
    message: {
      body,
      attachments: [],
      ...where,
      searchCountry: "IN",
      now: Date.UTC(2026, 10, 27, 7, 30),
    },
    stages,
  });

beforeEach(() => {
  vi.mocked(readAhead).mockReset();
});

describe("the read first at triage", () => {
  it("starts the named kind's read, from their own words, with the danger read and every hold", async () => {
    vi.mocked(readAhead).mockImplementation(async (input) => {
      input.onStart?.();
      return { outcome: "started" };
    });
    const first = await asked("will it rain today?");
    expect(first).toEqual({
      outcome: "started",
      read: { kind: "weather", query: { place: "Sydney", country: "AU" } },
      chance: 0.9,
    });
    expect(vi.mocked(readAhead).mock.calls[0]?.[0]).toMatchObject({
      trigger: "triage",
      chance: 0.9,
      holds: { ...clear, danger: "clear" },
      read: { kind: "weather", query: { place: "Sydney", country: "AU" } },
    });
    expect(stages.mark).toHaveBeenCalledWith("speculation_started");
  });

  it("tells the turn it started as soon as it is on its way, not once it has landed", async () => {
    const landed = Promise.withResolvers<{ outcome: "started" }>();
    vi.mocked(readAhead).mockImplementation((input) => {
      input.onStart?.();
      return landed.promise;
    });
    await expect(asked("weather now?")).resolves.toMatchObject({
      outcome: "started",
    });
    landed.resolve({ outcome: "started" });
  });

  it("starts nothing where the runner refused it, or the message has no request to make", async () => {
    vi.mocked(readAhead).mockResolvedValue({
      outcome: "refused",
      reason: "below_bar",
    });
    await expect(asked("weather now?")).resolves.toEqual({
      outcome: "none",
    });
    vi.mocked(readAhead).mockClear();
    // A public lookup on words about them has nothing it may send, so the runner is never asked.
    await expect(
      asked("what did my boss say about the launch", {
        kind: "public_lookup",
        chance: 0.95,
      })
    ).resolves.toEqual({ outcome: "none" });
    expect(readAhead).not.toHaveBeenCalled();
  });
});

// BU-9's cold checks (EVA6, EVA11): what the reader caught went to the forecast source as a place,
// and into the turn's note as one their words named. Now a message that may name a place reads
// nothing ahead in any zone, and the model reads the place for the weather tool.
describe("the weather's read ahead (EVA11)", () => {
  const everyZone = [
    { zone: "Asia/Kolkata", country: "IN" },
    { zone: "Australia/Sydney", country: "AU" },
    { zone: "America/Chicago", country: "US" },
    { zone: "Asia/Singapore", country: "SG" },
  ];

  it.each(mayNameAPlace)(
    "reads nothing ahead for %j, in any zone",
    async (words) => {
      vi.mocked(readAhead).mockImplementation(async (input) => {
        input.onStart?.();
        return { outcome: "started" };
      });
      const firsts = await Promise.all(
        everyZone.map(async (where) => asked(words, undefined, where))
      );
      expect(firsts).toEqual(everyZone.map(() => ({ outcome: "none" })));
      expect(readAhead).not.toHaveBeenCalled();
    }
  );

  it.each([
    "will it rain today?",
    "weather?",
    "is it going to be hot tomorrow?",
  ])(
    "reads %j ahead for Sydney, Chicago and Singapore, and nothing in India",
    async (words) => {
      vi.mocked(readAhead).mockImplementation(async (input) => {
        input.onStart?.();
        return { outcome: "started" };
      });
      const firsts = await Promise.all(
        everyZone.map(async (where) => asked(words, undefined, where))
      );
      expect(firsts.map((first) => first.outcome)).toEqual([
        "none",
        "started",
        "started",
        "started",
      ]);
      expect(
        vi.mocked(readAhead).mock.calls.map(([input]) => input.read)
      ).toEqual([
        { kind: "weather", query: { place: "Sydney", country: "AU" } },
        { kind: "weather", query: { place: "Chicago", country: "US" } },
        { kind: "weather", query: { place: "Singapore", country: "SG" } },
      ]);
    }
  );
});
