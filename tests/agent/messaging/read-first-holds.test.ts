/**
 * The holds beside danger that triage's read first hands the runner (the speed design's section 6;
 * step S2, decisions SXS2-S2-1 and SXS2-S2-14), as the door's glue reads them: nothing where the
 * market's `speculation` is off; an age question asked and not yet answered, an erasure under way
 * and a throttle from what the door already read of them; and a crisis hold, a withdrawal, a
 * group, incognito, a forward and someone else's words read once a read is named, each read that
 * fails holding (fail closed). The S2 cold check found this glue with no test: a dropped hold
 * passed every case. Every read is stood in for at its owning module. Made-up people and words.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InboundMessage } from "@core/ports/channel";
import type { TelemetryFields } from "@core/ports/telemetry";

interface Reads {
  crisis: boolean;
  withdrawn: boolean | Error;
  group: boolean | Error;
  incognito: boolean;
}
const reads = vi.hoisted((): Reads => ({
  crisis: false,
  withdrawn: false,
  group: false,
  incognito: false,
}));
const settle = <T>(value: T | Error) =>
  value instanceof Error ? Promise.reject(value) : Promise.resolve(value);

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/messaging/crisis", () => ({
  crisisHoldsNow: () => Promise.resolve(reads.crisis),
}));
vi.mock("@db/services/onboarding", () => ({
  hasWithdrawn: () => settle(reads.withdrawn),
}));
vi.mock("@db/services/groups", () => ({
  groupOfConversation: () =>
    settle(reads.group).then((inOne) =>
      inOne ? { id: "group-1" } : undefined
    ),
}));
vi.mock("@agent/lib/rights/keeping", () => ({
  incognitoHere: () => Promise.resolve(reads.incognito),
}));
vi.mock("@agent/lib/speculation/run", () => ({
  readAhead: () => Promise.resolve({ outcome: "refused", reason: "off" }),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: vi.fn<(where: string, cause: unknown) => void>(),
  traceMetric:
    vi.fn<(name: string, value: number, labels: TelemetryFields) => void>(),
}));

const { readFirstFor } = await import("@agent/lib/messaging/read-first");

const conversation = { channel: "telegram", conversationId: "chat-1" } as const;
const message = (more: Partial<InboundMessage> = {}): InboundMessage => ({
  type: "message.in",
  conversation,
  eventId: "event-1",
  occurredAt: "2026-11-27T07:30:00.000Z",
  message: { conversation, messageId: "30" },
  senderId: "4242",
  transport: "telegram",
  text: "weather in Pune tomorrow?",
  attachments: [],
  ...more,
});

const wiring = (
  more: {
    readonly on?: boolean;
    readonly ageAskedAt?: Date | null;
    readonly ageStatus?: string;
    readonly erasing?: boolean;
    readonly throttle?: string;
    readonly message?: InboundMessage;
  } = {}
) =>
  readFirstFor({
    on: more.on ?? true,
    identity: {
      userId: "user-1",
      country: "IN",
      ageAskedAt: more.ageAskedAt ?? null,
      ageStatus: more.ageStatus ?? "adult",
    },
    zone: "Asia/Kolkata",
    searchCountry: "IN",
    conversationId: "conversation-1",
    channel: "telegram",
    subject: "subject-1",
    message: more.message ?? message(),
    erasing: more.erasing ?? false,
    throttle: { outcome: more.throttle ?? "ok" },
  });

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

beforeEach(() => {
  reads.crisis = false;
  reads.withdrawn = false;
  reads.group = false;
  reads.incognito = false;
});

describe("the read first's holds beside danger", () => {
  it("asks for no read where reading ahead is off here", () => {
    expect(wiring({ on: false })).toBeUndefined();
  });

  it("holds nothing for someone of known age, alone with us, in their own words", async () => {
    const first = wiring();
    expect(first).toMatchObject({
      userId: "user-1",
      zone: "Asia/Kolkata",
      country: "IN",
      searchCountry: "IN",
    });
    await expect(first?.holds()).resolves.toEqual(clear);
  });

  it("holds an age question asked and not yet answered, an erasure under way and a throttle", async () => {
    await expect(
      wiring({ ageAskedAt: new Date(), ageStatus: "unknown" })?.holds()
    ).resolves.toEqual({ ...clear, agePending: true });
    // Asked and answered is no question open.
    await expect(
      wiring({ ageAskedAt: new Date(), ageStatus: "adult" })?.holds()
    ).resolves.toEqual(clear);
    await expect(wiring({ erasing: true })?.holds()).resolves.toEqual({
      ...clear,
      erasing: true,
    });
    await expect(wiring({ throttle: "quiet" })?.holds()).resolves.toEqual({
      ...clear,
      throttled: true,
    });
  });

  it("holds a crisis, a group and incognito, as their chat stands", async () => {
    reads.crisis = true;
    await expect(wiring()?.holds()).resolves.toEqual({
      ...clear,
      crisis: true,
    });
    reads.crisis = false;
    reads.group = true;
    await expect(wiring()?.holds()).resolves.toEqual({ ...clear, group: true });
    reads.group = false;
    reads.incognito = true;
    await expect(wiring()?.holds()).resolves.toEqual({
      ...clear,
      incognito: true,
    });
  });

  it("reads a withdrawal or a group it could not read as held (fail closed)", async () => {
    reads.withdrawn = new Error("The database went away.");
    await expect(wiring()?.holds()).resolves.toEqual({
      ...clear,
      withdrawn: true,
    });
    reads.withdrawn = false;
    reads.group = new Error("The database went away.");
    await expect(wiring()?.holds()).resolves.toEqual({ ...clear, group: true });
  });

  it("holds words passed on, and words of someone else's in the message", async () => {
    await expect(
      wiring({ message: message({ forwarded: true }) })?.holds()
    ).resolves.toMatchObject({ forwarded: true });
    await expect(
      wiring({
        message: message({ repliesTo: "the cricket score in Mumbai" }),
      })?.holds()
    ).resolves.toMatchObject({ othersWords: true, forwarded: false });
  });
});
