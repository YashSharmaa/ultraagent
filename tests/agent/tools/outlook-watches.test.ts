/**
 * Outlook in the watches and the automation step (F07, decision CWK7). A reply watch already read
 * the mailbox it was made on (WA13); a calendar watch, its sweep's read and an automation's
 * "put it on my calendar" step read and wrote Google's alone, so someone on Outlook was told their
 * Google account was missing. Each now goes to the account the person has: Google's where they
 * have it, else Microsoft's, and a watch made before this (no account named) stays on Google's.
 * The reads go to each account's own gated port through `onConnectedAccount`, stood in for here
 * at that boundary; the ledger and the run's rows are stand-ins at their service boundary.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "@core/ports/calendar";
import type { db } from "@db";
import type { AutomationRunRow } from "@db/services/automations";
import { monitorTargetSchema } from "@core/monitors/model";
import controlPlane from "@config/control-plane";

vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

interface World {
  /** The providers they have an active account at. */
  accounts: string[];
  /** Each call that reached an account: provider, ability and what it did. */
  calls: string[];
  events: CalendarEvent[];
  /** The run step's own state, as `settleRunStep` moves it. */
  step: "asked" | "done" | "declined";
}
const world = vi.hoisted((): World => ({
  accounts: [],
  calls: [],
  events: [],
  step: "asked",
}));

vi.mock("@db/services/connectors", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listConnectorAccounts: () =>
    Promise.resolve(
      world.accounts.map((provider) => ({ provider, status: "active" }))
    ),
}));
vi.mock("@agent/lib/google-workspace/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Each account's calendar and mail, as the call that reached it names them.
  onConnectedAccount: <T>(input: {
    readonly provider: string;
    readonly ability: string;
    readonly execute: (
      gated: {
        readonly calendar: {
          listEvents: () => Promise<CalendarEvent[]>;
          createEvent: (request: {
            readonly event: { readonly summary: string };
          }) => Promise<{ id: string }>;
        };
        readonly mail: {
          search: (request: { readonly text: string }) => Promise<never[]>;
        };
      },
      access: { readonly accessToken: string; readonly provider: string },
      ctl: { readonly market: string; readonly signal: AbortSignal }
    ) => Promise<T>;
  }) =>
    input.execute(
      {
        calendar: {
          listEvents: () => {
            world.calls.push(`${input.provider} ${input.ability} list`);
            return Promise.resolve(world.events);
          },
          createEvent: (request) => {
            world.calls.push(
              `${input.provider} ${input.ability} create ${request.event.summary}`
            );
            return Promise.resolve({ id: "made-1" });
          },
        },
        mail: {
          search: (request) => {
            world.calls.push(
              `${input.provider} ${input.ability} search ${request.text}`
            );
            return Promise.resolve([]);
          },
        },
      },
      { accessToken: "t", provider: input.provider },
      { market: "us", signal: new AbortController().signal }
    ),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
    ledger: { require: () => Promise.resolve() },
    stackFor: () => ({}),
    telemetry: {
      newTraceId: () => "c".repeat(32),
      metric: () => undefined,
      span: () => undefined,
    },
  },
}));
vi.mock("@db/services/automations", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readAutomation: () =>
    Promise.resolve({
      id: "auto-1",
      userId: "user-1",
      market: "us",
      label: "Weekend fares",
    }),
  settleRunStep: (
    _db: Handle,
    input: { from: World["step"]; to: World["step"] }
  ) => {
    if (world.step !== input.from) return Promise.resolve(false);
    world.step = input.to;
    return Promise.resolve(true);
  },
}));

type Handle = typeof db;

const { readWatchedCalendar, readWatchedMail } =
  await import("@agent/lib/monitors/read");
const { answerRunStep } = await import("@agent/lib/automations/commit");

afterEach(() => {
  world.accounts = [];
  world.calls = [];
  world.events = [];
  world.step = "asked";
});

const ctl = () => ({ market: "us", signal: new AbortController().signal });
// SAFETY: the stack is only handed to `onConnectedAccount`, which is stood in for above.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Never read past that stand-in.
const stack = {} as never;

/** A calendar watch, made on Outlook or, as every one before CWK7 was, naming no account. */
function calendarTarget(mailbox?: "microsoft") {
  const made = { kind: "calendar", eventId: "ev9" };
  const parsed = monitorTargetSchema.parse(
    mailbox === undefined ? made : { ...made, mailbox }
  );
  if (parsed.kind !== "calendar") throw new Error("Not a calendar watch.");
  return parsed;
}

describe("Outlook in the watches and the automation step (F07)", () => {
  it("reads a calendar watch made on Outlook in their Outlook calendar, and an older one in Google's", async () => {
    await readWatchedCalendar({
      stack,
      userId: "user-1",
      target: calendarTarget("microsoft"),
      around: Date.parse("2026-11-20T09:00:00Z"),
      now: Date.parse("2026-11-16T09:00:00Z"),
      ctl,
    });
    await readWatchedCalendar({
      stack,
      userId: "user-1",
      target: calendarTarget(),
      around: Date.parse("2026-11-20T09:00:00Z"),
      now: Date.parse("2026-11-16T09:00:00Z"),
      ctl,
    });
    expect(world.calls).toEqual([
      "microsoft calendar.read list",
      "google calendar.read list",
    ]);
  });

  it("reads a reply watch made on Outlook in their Outlook mail, by KQL", async () => {
    const target = monitorTargetSchema.parse({
      kind: "reply",
      from: "Priya",
      mailbox: "microsoft",
    });
    if (target.kind !== "reply") throw new Error("Not a reply watch.");
    await readWatchedMail({
      stack,
      userId: "user-1",
      target,
      since: Date.parse("2026-11-15T09:00:00Z"),
      ctl,
    });
    expect(world.calls).toEqual(["microsoft mail.read search from:Priya"]);
  });

  it("adds an automation's calendar step to their Outlook calendar where Outlook is what they have", async () => {
    world.accounts = ["microsoft"];
    const run: AutomationRunRow = {
      id: "run-1",
      automationId: "auto-1",
      conversationId: "conv-1",
      n: 1,
      trigger: "schedule",
      outcome: "offered",
      line: "A fare under your line",
      offerId: null,
      messageKey: null,
      step: {
        kind: "calendar",
        title: "Flight to Goa",
        day: "2026-11-28",
        departs: "07:40",
        zone: "Asia/Kolkata",
      },
      stepState: "asked",
      at: new Date("2026-11-16T09:00:00Z"),
    };
    const said = await answerRunStep({
      run,
      yes: true,
      subject: "a".repeat(32),
      channel: "telegram",
    });
    expect(world.calls).toEqual([
      "microsoft calendar.write create Flight to Goa",
    ]);
    expect(said).toContain("Flight to Goa");
    // Google's, where they have both, as every work read chooses (WA13).
    world.accounts = ["microsoft", "google"];
    world.step = "asked";
    world.calls = [];
    await answerRunStep({
      run,
      yes: true,
      subject: "a".repeat(32),
      channel: "telegram",
    });
    expect(world.calls).toEqual(["google calendar.write create Flight to Goa"]);
  });
});
