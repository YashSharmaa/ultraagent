/**
 * What starts a read ahead, and what never lets one start (the speed design's section 6; decisions
 * SXS2-S1-1 and SXS2-S1-3): off means nothing starts; a kind turned off, a hold, a typed question
 * below its kind's bar, the spend ceiling's degrade point, and each cap stop it before any port is
 * asked; a calendar they have not connected, or one whose sign-in is due for renewal, is refused and
 * nothing is asked of them (SXS2-S1-6); and every call a read that starts makes goes to the gated
 * port as `speculation`, with its kind and what started it on its trace.
 * The composition root and the grant's reader are stood in for at their own boundaries; the caps
 * are made small so each is met in a few reads. Made-up people only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Settings from "@config/settings";
import type { CalendarPort } from "@core/ports/calendar";
import type { Ctl } from "@core/ports/common";
import { PortError } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import type { SearchPort, SearchResults } from "@core/ports/search";
import type { TelemetryFields } from "@core/ports/telemetry";
import type { SpeculationHoldFacts } from "@core/speed/speculation/holds";
import {
  readAheadRefused,
  readAheadRenewal,
} from "@core/speed/speculation/kinds";
import { testPlane } from "@tests/helpers/control-plane";

/** The gated stack the composition root hands over, stood in for: the reads a read ahead makes. */
interface StandIn {
  readonly search: Pick<SearchPort, "search">;
  readonly calendar: Pick<CalendarPort, "listEvents" | "freeBusy">;
}

interface World {
  on: boolean;
  kinds: Record<string, boolean>;
  spend: "ok" | "degrade" | "ceiling" | "unreadable";
  micros: number;
  connected: boolean;
  /** Their sign-in is due for renewal, which the grant's reader refuses a read ahead. */
  renewalDue: boolean;
  calls: { readonly method: string; readonly ctl: Ctl }[];
  answer: () => Promise<SearchResults>;
  metrics: { readonly name: string; readonly labels: TelemetryFields }[];
}

const world = vi.hoisted((): World => ({
  on: true,
  kinds: { public_lookup: true, calendar_day: true, calendar_free: true },
  spend: "ok",
  micros: 0,
  connected: true,
  renewalDue: false,
  calls: [],
  answer: () => Promise.resolve({ hits: [], latencyMs: 1 }),
  metrics: [],
}));

/** Small caps, so each is met in a read or two. */
vi.mock("@config/settings", async (importOriginal) => {
  const real = await importOriginal<typeof Settings>();
  return {
    ...real,
    speculation: {
      ...real.speculation,
      readsPerDay: 4,
      paidReadsPerDay: 2,
      microsPerDay: 10_000,
      atOncePerPerson: 1,
      atOncePerProcess: 2,
      readsPerTurn: 2,
      nextPagesPerTurn: 1,
      get kinds() {
        return world.kinds;
      },
    },
  };
});

vi.mock("@compose/production", () => {
  const stack: StandIn = {
    search: {
      search: (_query, ctl) => {
        world.calls.push({ method: "search", ctl });
        return world.answer();
      },
    },
    calendar: {
      listEvents: (_range, ctl) => {
        world.calls.push({ method: "listEvents", ctl });
        return Promise.resolve([]);
      },
      freeBusy: (_request, ctl) => {
        world.calls.push({ method: "freeBusy", ctl });
        return Promise.resolve([]);
      },
    },
  };
  return {
    productionComposition: {
      source: {
        effective: () =>
          Promise.resolve({
            plane: testPlane((input) => {
              const us = input.markets.us;
              if (us) us.features = { ...us.features, speculation: world.on };
              const nz = input.markets.nz;
              if (nz) nz.features = { ...nz.features, speculation: true };
            }),
          }),
      },
      stackFor: () => stack,
      meter: {
        spendState: () =>
          world.spend === "unreadable"
            ? Promise.reject(new Error("The ledger could not be read."))
            : Promise.resolve(world.spend),
        aheadMicros: () => world.micros,
      },
      telemetry: {
        metric: (name: string, _value: number, labels: TelemetryFields) => {
          world.metrics.push({ name, labels });
        },
      },
    },
  };
});

/** The grant's own reader: a connected calendar hands the gated stack over, else it says so. */
vi.mock("@agent/lib/google-workspace/client", () => {
  class NotConnected extends Error {}
  return {
    onGoogleAccount: <T>(input: {
      readonly stack: StandIn;
      readonly ctl: () => Ctl;
      readonly execute: (
        stack: StandIn,
        access: ConnectorAccess,
        ctl: Ctl
      ) => Promise<T>;
    }): Promise<T> => {
      if (!world.connected) {
        return Promise.reject(new NotConnected("Not connected."));
      }
      if (world.renewalDue) {
        return Promise.reject(new PortError(readAheadRenewal, "Due."));
      }
      return input.execute(
        input.stack,
        { accessToken: "made-up-token" },
        input.ctl()
      );
    },
    connectionWordsOf: (cause: unknown) =>
      cause instanceof NotConnected ? cause.message : undefined,
  };
});

const { readAhead } = await import("@agent/lib/speculation/run");

const clear: Omit<SpeculationHoldFacts, "marketStatus"> = {
  crisis: false,
  danger: "clear",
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

let people = 0;
/** A person of their own for each case, so one case's counts never reach another. */
function someone() {
  people += 1;
  return people.toString(16).padStart(16, "0");
}

function search(
  subject: string,
  options: {
    readonly turnKey?: string;
    readonly trigger?: "triage" | "next_page" | "offer";
    readonly chance?: number;
    readonly market?: string;
    readonly holds?: Partial<SpeculationHoldFacts>;
  } = {}
) {
  return readAhead({
    market: options.market ?? "us",
    subject,
    turnKey: options.turnKey ?? `turn-${subject}`,
    trace: { traceId: "a".repeat(32), turnKey: options.turnKey },
    trigger: options.trigger ?? "offer",
    chance: options.chance,
    holds: { ...clear, ...options.holds },
    read: { kind: "public_lookup", query: { text: "llc fees" } },
  });
}

const range = {
  calendarId: "primary",
  timeMin: "2026-11-27T00:00:00+05:30",
  timeMax: "2026-11-28T00:00:00+05:30",
  maxResults: 20,
};

beforeEach(() => {
  world.on = true;
  world.kinds = {
    public_lookup: true,
    calendar_day: true,
    calendar_free: true,
  };
  world.spend = "ok";
  world.micros = 0;
  world.connected = true;
  world.renewalDue = false;
  world.calls = [];
  world.answer = () => Promise.resolve({ hits: [], latencyMs: 1 });
  world.metrics = [];
});

describe("a read ahead that starts", () => {
  it("goes to the gated port as speculation, with its kind and what started it, and is counted", async () => {
    const subject = someone();
    expect(await search(subject)).toEqual({ outcome: "started" });
    expect(world.calls).toHaveLength(1);
    const ctl = world.calls[0]?.ctl;
    expect(ctl?.correlationHash).toBe(subject);
    expect(ctl?.market).toBe("us");
    expect(ctl?.deadlineAt).toBeTypeOf("number");
    expect(ctl?.trace).toMatchObject({
      traceId: "a".repeat(32),
      work: "speculation",
      ahead: { kind: "public_lookup", trigger: "offer" },
    });
    expect(world.metrics).toEqual([
      {
        name: "speculation.started",
        labels: { market: "us", kind: "public_lookup", trigger: "offer" },
      },
    ]);
  });

  it("reads a day of a connected calendar, and their free and busy times, through the grant", async () => {
    const subject = someone();
    const day = await readAhead({
      market: "us",
      subject,
      turnKey: "turn-calendar",
      trace: { traceId: "b".repeat(32) },
      trigger: "offer",
      holds: clear,
      read: { kind: "calendar_day", userId: "user-1", range },
    });
    const free = await readAhead({
      market: "us",
      subject,
      turnKey: "turn-calendar",
      trace: { traceId: "b".repeat(32) },
      trigger: "triage",
      chance: 0.75,
      holds: clear,
      read: {
        kind: "calendar_free",
        userId: "user-1",
        request: {
          calendars: ["primary"],
          timeMin: range.timeMin,
          timeMax: range.timeMax,
          timeZone: "Asia/Kolkata",
        },
      },
    });
    expect([day, free]).toEqual([
      { outcome: "started" },
      { outcome: "started" },
    ]);
    expect(world.calls.map(({ method }) => method)).toEqual([
      "listEvents",
      "freeBusy",
    ]);
    // Each call is written as a read ahead of its own kind, so the gate holds it to that read.
    expect(world.calls.map(({ ctl }) => ctl.trace)).toEqual([
      expect.objectContaining({
        work: "speculation",
        ahead: { kind: "calendar_day", trigger: "offer" },
      }),
      expect.objectContaining({
        work: "speculation",
        ahead: { kind: "calendar_free", trigger: "triage" },
      }),
    ]);
  });
});

describe("nothing starts", () => {
  it("where the switch is off, or the kind's own is", async () => {
    world.on = false;
    expect(await search(someone())).toEqual({
      outcome: "refused",
      reason: "off",
    });
    world.on = true;
    world.kinds = { ...world.kinds, public_lookup: false };
    expect(await search(someone())).toEqual({
      outcome: "refused",
      reason: "kind_off",
    });
    expect(world.calls).toEqual([]);
    expect(world.metrics.map(({ labels }) => labels.reason)).toEqual([
      "off",
      "kind_off",
    ]);
  });

  it("beside a hold, or in a market that serves nobody now", async () => {
    for (const [holds, reason] of [
      [{ crisis: true }, "crisis"],
      [{ danger: "flagged" }, "danger"],
      [{ agePending: true }, "age"],
      [{ incognito: true }, "incognito"],
      [{ throttled: true }, "throttled"],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One case after another.
      expect(await search(someone(), { holds })).toEqual({
        outcome: "refused",
        reason,
      });
    }
    expect(await search(someone(), { market: "nz" })).toEqual({
      outcome: "refused",
      reason: "market",
    });
    expect(world.calls).toEqual([]);
  });

  it("on a typed question below its kind's bar: a paid read's, or a free one's", async () => {
    expect(
      await search(someone(), { trigger: "triage", chance: 0.75 })
    ).toEqual({ outcome: "refused", reason: "below_bar" });
    expect(await search(someone(), { trigger: "triage" })).toEqual({
      outcome: "refused",
      reason: "below_bar",
    });
    expect(
      await readAhead({
        market: "us",
        subject: someone(),
        turnKey: "turn-free",
        trace: { traceId: "c".repeat(32) },
        trigger: "triage",
        chance: 0.65,
        holds: clear,
        read: { kind: "calendar_day", userId: "user-1", range },
      })
    ).toEqual({ outcome: "refused", reason: "below_bar" });
    expect(world.calls).toEqual([]);
    expect(
      await search(someone(), { trigger: "triage", chance: 0.85 })
    ).toEqual({ outcome: "started" });
  });

  it("near the spend ceiling, at it, or where nobody can say how far along they are", async () => {
    for (const spend of ["degrade", "ceiling", "unreadable"] as const) {
      world.spend = spend;
      // oxlint-disable-next-line eslint/no-await-in-loop -- One case after another.
      expect(await search(someone())).toEqual({
        outcome: "refused",
        reason: "spend",
      });
    }
    expect(world.calls).toEqual([]);
  });

  it("past a person's day, their paid reads, the day's spend, or a turn's reads and pages", async () => {
    const busy = someone();
    expect(await search(busy, { turnKey: "a" })).toEqual({
      outcome: "started",
    });
    expect(await search(busy, { turnKey: "b" })).toEqual({
      outcome: "started",
    });
    expect(await search(busy, { turnKey: "c" })).toEqual({
      outcome: "refused",
      reason: "paid_day",
    });
    const priced = someone();
    world.micros = 10_000;
    expect(await search(priced)).toEqual({
      outcome: "refused",
      reason: "micros_day",
    });
    world.micros = 0;
    const turnly = someone();
    const free = (turnKey: string, trigger: "offer" | "next_page" = "offer") =>
      readAhead({
        market: "us",
        subject: turnly,
        turnKey,
        trace: { traceId: "d".repeat(32) },
        trigger,
        holds: clear,
        read: { kind: "calendar_day", userId: "user-1", range },
      });
    expect(await free("one")).toEqual({ outcome: "started" });
    expect(await free("one")).toEqual({ outcome: "started" });
    expect(await free("one")).toEqual({
      outcome: "refused",
      reason: "turn_reads",
    });
    expect(await free("one", "next_page")).toEqual({ outcome: "started" });
    expect(await free("one", "next_page")).toEqual({
      outcome: "refused",
      reason: "turn_pages",
    });
    expect(await free("two")).toEqual({ outcome: "started" });
    expect(await free("three")).toEqual({
      outcome: "refused",
      reason: "reads_day",
    });
  });

  it("past what a person and the process may have at once, until they land", async () => {
    const landers: (() => void)[] = [];
    world.answer = () =>
      new Promise((resolve) => {
        landers.push(() => {
          resolve({ hits: [], latencyMs: 1 });
        });
      });
    const waiting = someone();
    const first = search(waiting, { turnKey: "x" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await search(waiting, { turnKey: "y" })).toEqual({
      outcome: "refused",
      reason: "person_at_once",
    });
    const second = search(someone());
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await search(someone())).toEqual({
      outcome: "refused",
      reason: "process_at_once",
    });
    for (const land of landers) land();
    expect(await Promise.all([first, second])).toEqual([
      { outcome: "started" },
      { outcome: "started" },
    ]);
    world.answer = () => Promise.resolve({ hits: [], latencyMs: 1 });
    // Once theirs has landed, the person may start one again.
    expect(await search(waiting, { turnKey: "z" })).toEqual({
      outcome: "started",
    });
  });
});

describe("a read ahead that cannot read", () => {
  it("is refused, and asks nothing, where they have not connected the account", async () => {
    world.connected = false;
    const outcome = await readAhead({
      market: "us",
      subject: someone(),
      turnKey: "turn-not-connected",
      trace: { traceId: "e".repeat(32) },
      trigger: "offer",
      holds: clear,
      read: { kind: "calendar_day", userId: "user-1", range },
    });
    expect(outcome).toEqual({ outcome: "refused", reason: "not_connected" });
    expect(world.calls).toEqual([]);
  });

  it("is refused, and renews nothing, where their sign-in is due for renewal", async () => {
    world.renewalDue = true;
    const outcome = await readAhead({
      market: "us",
      subject: someone(),
      turnKey: "turn-renewal",
      trace: { traceId: "f".repeat(32) },
      trigger: "triage",
      chance: 0.75,
      holds: clear,
      read: { kind: "calendar_day", userId: "user-1", range },
    });
    expect(outcome).toEqual({ outcome: "refused", reason: "renewal" });
    expect(world.calls).toEqual([]);
    expect(
      world.metrics
        .filter(({ name }) => name === "speculation.outcome")
        .map(({ labels }) => labels.reason)
    ).toEqual(["renewal"]);
  });

  it("says the port refused it, and counts a read that failed as failed", async () => {
    world.answer = () =>
      Promise.reject(new PortError(readAheadRefused, "Off here."));
    expect(await search(someone())).toEqual({
      outcome: "refused",
      reason: "port",
    });
    world.answer = () => Promise.reject(new Error("The vendor fell over."));
    expect(await search(someone())).toEqual({ outcome: "failed" });
    expect(
      world.metrics
        .filter(({ name }) => name === "speculation.outcome")
        .map(({ labels }) => labels.outcome)
    ).toEqual(["refused", "failed"]);
  });
});
