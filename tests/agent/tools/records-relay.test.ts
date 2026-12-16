/**
 * RLY20 to RLY25: an Outlook held through the app-connection relay. A calendar count of the week ahead was told their account "could not be
 * read just now" after no read at all; a mail count asked the relay for a thousand a side at once,
 * ran beside a calendar read and two searches, and its process was killed for memory; and the count
 * after the restart was refused with nothing read. On our real Outlook adapter behind a fake relay
 * in Graph's wire format, with the job's record, the screen and the clock as the boundaries faked:
 * a window with no day up to today is refused before any place or relayed call is taken, for every
 * source; the relay is asked for the newest 250 a side first and one more listing after; a read the
 * relay will not list further says that only the newest were read; a relayed listing of more than
 * 250 waits its turn in the process; and a count that died in its job is not made again. Made-up
 * people and domains only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { records as recordsCaps } from "@config/settings";
import { outlookMailRelayDefinition } from "@adapters/mail/outlook-mail/definition";
import type { CalendarPort } from "@core/ports/calendar";
import type { Ctl } from "@core/ports/common";
import { AnswerTooLargeError } from "@core/ports/read-body";
import type {
  ConnectorAccess,
  ConnectorProvider,
  ConnectorRelay,
} from "@core/ports/connector";
import type { MailPort } from "@core/ports/mail";
import { providersFrom } from "@core/work/providers";
import type { Providers } from "@core/work/providers";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Screen from "@agent/lib/messaging/screen";
import type * as Worker from "@agent/lib/orchestration/worker";
import type * as Tasks from "@db/services/tasks";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Kept {
  readonly id: string;
  readonly kind: string;
  readonly source: string;
  readonly text: string;
}

interface FakeStack {
  readonly mail?: MailPort;
  readonly calendar?: Pick<CalendarPort, "listEvents">;
}

interface State {
  providers: Providers | undefined;
  stacks: Partial<Record<ConnectorProvider, FakeStack>>;
  access: Partial<Record<ConnectorProvider, ConnectorAccess>>;
  kept: Kept[];
  /** The job's records calls, as `reserveRecordsCall` keeps them: place and relayed calls. */
  calls: { place: number; relayCalls: number }[];
  /** Each job its own: calls side by side here are of different jobs, each with its relayed calls. */
  jobsApart: boolean;
  /** The same count died twice in this job (RLY24, RLY58). */
  rerun: boolean;
  /** The same count died once in this job, and is asked again (RLY58). */
  afterDeath: boolean;
  /** Each relayed call written on its place before it was made (RLY23). */
  begun: number[];
  /** Every telemetry point the count wrote, by name and its outcome label. */
  metrics: { name: string; outcome: string | undefined }[];
}

const state = vi.hoisted((): State => ({
  providers: undefined,
  stacks: {},
  access: {},
  kept: [],
  calls: [],
  jobsApart: false,
  rerun: false,
  afterDeath: false,
  begun: [],
  metrics: [],
}));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/orchestration/identity", () => ({
  taskWorkerIdentity: () => ({
    taskId: "task-1",
    rootId: "task-1",
    attempt: 1,
    market: "au",
    channel: "telegram",
    subjectHash: "subject",
    traceId: "trace",
    grantedTools: ["tally", "finish_task"],
    kind: "connector",
  }),
}));
vi.mock("@db/services/tasks", () => ({
  readTask: () =>
    Promise.resolve({
      id: "task-1",
      userId: "user-1",
      conversationId: "conversation-1",
      market: "au",
      request: "Who have I not written to in a while?",
      kind: "connector",
      deadlineAt: new Date(Date.now() + 6 * 60_000),
    }),
  evidenceOfTask: () => Promise.resolve(state.kept),
  // The job's own lock: each call the next place, under the caps, as the real one holds them.
  reserveRecordsCall: (
    ...[, , input]: Parameters<typeof Tasks.reserveRecordsCall>
  ) => {
    if (state.rerun) return Promise.resolve({ refused: "rerun" });
    if (state.calls.length >= input.calls) {
      return Promise.resolve({ refused: "calls" });
    }
    const spent = state.jobsApart
      ? 0
      : state.calls.reduce((sum, call) => sum + call.relayCalls, 0);
    const relayCalls = Math.max(
      0,
      Math.min(input.relayWanted, input.relayMost - spent)
    );
    if (relayCalls < input.relayLeast) {
      return Promise.resolve({ refused: "relay" });
    }
    const place = state.calls.length + 1;
    state.calls.push({ place, relayCalls });
    return Promise.resolve({ place, relayCalls, afterDeath: state.afterDeath });
  },
  settleRecordsCall: () => Promise.resolve(),
  noteRecordsRelayed: (
    ...[, , input]: Parameters<typeof Tasks.noteRecordsRelayed>
  ) => {
    state.begun.push(input.begun);
    return Promise.resolve();
  },
}));
vi.mock("@agent/lib/orchestration/worker", () => ({
  recordEvidence: (
    _context: Parameters<typeof Worker.recordEvidence>[0],
    item: Omit<Kept, "id">
  ) => {
    const id = `rec-${String(state.kept.length + 1)}`;
    state.kept.push({ ...item, id });
    return Promise.resolve(id);
  },
}));
vi.mock("@agent/lib/work/providers", () => ({
  providersOf: () => Promise.resolve(state.providers),
}));
vi.mock("@agent/lib/google-workspace/client", () => ({
  withConnectedAccount: <T>(
    context: Parameters<typeof Client.withConnectedAccount>[0],
    provider: ConnectorProvider,
    _port: string,
    _ability: string,
    execute: (stack: FakeStack, access: ConnectorAccess, ctl: Ctl) => Promise<T>
  ) => {
    const stack = state.stacks[provider];
    if (stack === undefined) {
      return Promise.reject(new Error(`No ${provider} here.`));
    }
    // As `onHeldOutlook` does: a relay's refusal comes back wrapped in the held account's line,
    // with its code kept (RLY51).
    return execute(stack, state.access[provider] ?? { accessToken: "t" }, {
      market: "au",
      signal: context.abortSignal,
    }).catch((cause: unknown) => {
      const code =
        cause instanceof Error && "code" in cause ? String(cause.code) : "";
      throw code.startsWith("apps.")
        ? Object.assign(new Error("held"), { held: code })
        : cause;
    });
  },
  lapsedProviderOf: () => undefined,
  heldLimitOf: () => false,
  // A held account's line reads as their connection's words, as the real one does.
  connectionWordsOf: (cause: unknown) =>
    cause instanceof Error && "held" in cause ? cause.message : undefined,
  answerTooLarge: (cause: unknown) =>
    cause instanceof Error &&
    "held" in cause &&
    cause.held === "apps.too_large",
}));
vi.mock("@agent/lib/messaging/screen", () => ({
  screenReachChars: 50_000,
  screenedRead: (...[, text]: Parameters<typeof Screen.screenedRead>) =>
    Promise.resolve({ status: "clean", text }),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  noteConnectorRead: () => Promise.resolve(),
  noteIfSmuggled: () => undefined,
}));
vi.mock("@agent/lib/pages/zone", () => ({
  pageZoneOf: () => Promise.resolve("Australia/Sydney"),
}));
vi.mock("@compose/production", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    productionComposition: {
      // The real registry on its deployed seeds: the notes as production words them.
      get prompts() {
        return seedRegistry;
      },
      source: { effective: () => Promise.resolve({ plane: controlPlane }) },
      telemetry: {
        metric: (
          name: string,
          _value: number,
          labels: { readonly outcome?: string }
        ) => {
          state.metrics.push({ name, outcome: labels.outcome });
        },
      },
    },
  };
});

const { tally } = await import("@agent/tools/tally");

const day = 86_400_000;
const now = Date.now();
const own = { name: "Pat Doe", address: "pat@ourco.example" };
/** A day as the call names one, on their clock. */
const dayOf = (at: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(at);

/** One message's headers as Graph lists them for a records read: who and when, no words. */
function header(id: string, at: number, sent: boolean, who: number) {
  const them = {
    name: `Client ${String(who)} of Harbour Partners`,
    address: `client.${String(who)}@harbour-partners-${String(who)}.example`,
  };
  return {
    // Graph's own ids are about 150 and 75 characters long.
    id: `AAMkAGI2THVSAAA${id.padStart(137, "0")}`,
    conversationId: `AAQkAGI2THVSAAA${id.padStart(60, "0")}`,
    from: { emailAddress: sent ? own : them },
    toRecipients: [{ emailAddress: sent ? them : own }],
    ccRecipients:
      who % 2 === 0
        ? [
            {
              emailAddress: {
                name: "Dana Marsh",
                address: "dana.marsh@keel-advisory.example",
              },
            },
          ]
        : [],
    receivedDateTime: new Date(at).toISOString(),
    sentDateTime: new Date(at).toISOString(),
  };
}

type Header = ReturnType<typeof header>;

/** A folder of `count` messages, newest first, one each `everyMs`, to a few dozen people. */
function folder(prefix: string, count: number, everyMs: number, sent: boolean) {
  return Array.from({ length: count }, (_, at) =>
    header(
      `${prefix}${String(at)}`,
      now - 3_600_000 - at * everyMs,
      sent,
      at % 40
    )
  );
}

interface Relayed {
  readonly top: number;
  readonly path: string;
}

/**
 * The relay, in Graph's wire format: a folder's newest `$top`, with `@odata.nextLink` where more
 * are left, after `waitMs`; a listing of more than `refuseOver` refused as the service refuses one.
 * It records every listing asked, the most listings of more than 250 in flight at once, and the
 * most bytes of such answers held at once.
 */
function relayOf(
  mailbox: {
    readonly sent: readonly Header[];
    readonly inbox: readonly Header[];
  },
  options: {
    readonly waitMs?: number;
    readonly refuseOver?: number;
    /** An inbox listing of more than this comes back past the read cap, as the wire refuses one (RLY9). */
    readonly tooLargeOver?: number;
  } = {}
) {
  const asked: Relayed[] = [];
  const large = { now: 0, most: 0, bytes: 0, mostBytes: 0 };
  const relay: ConnectorRelay = {
    send: async (request) => {
      const url = new URL(request.url);
      const top = Number(url.searchParams.get("$top") ?? "10");
      asked.push({ top, path: url.pathname });
      if (
        options.tooLargeOver !== undefined &&
        top > options.tooLargeOver &&
        !url.pathname.includes("sentitems")
      ) {
        throw new AnswerTooLargeError(
          "apps.too_large",
          "The answer was more than one read takes.",
          8 * 1024 * 1024
        );
      }
      const big = top > recordsCaps.largeRows;
      if (big) {
        large.now += 1;
        large.most = Math.max(large.most, large.now);
      }
      try {
        const listed = url.pathname.includes("sentitems")
          ? mailbox.sent
          : mailbox.inbox;
        const body =
          options.refuseOver !== undefined && top > options.refuseOver
            ? undefined
            : JSON.stringify(
                listed.length > top
                  ? {
                      value: listed.slice(0, top),
                      "@odata.nextLink": `${url.origin}${url.pathname}?$skiptoken=next`,
                    }
                  : { value: listed.slice(0, top) }
              );
        if (big && body !== undefined) {
          large.bytes += body.length;
          large.mostBytes = Math.max(large.mostBytes, large.bytes);
        }
        await new Promise((resolve) => {
          setTimeout(resolve, options.waitMs ?? 0);
        });
        if (big && body !== undefined) large.bytes -= body.length;
        return body === undefined
          ? Response.json(
              { error: { code: "ServiceUnavailable" } },
              { status: 503 }
            )
          : new Response(body, {
              headers: { "content-type": "application/json" },
            });
      } finally {
        if (big) large.now -= 1;
      }
    },
  };
  return { relay, asked, large };
}

function heldOutlook(relay: ConnectorRelay) {
  state.providers = providersFrom({
    accounts: [],
    heldOutlook: "active",
    microsoftFiles: false,
  });
  state.stacks.microsoft = {
    mail: outlookMailRelayDefinition.create({
      env: {},
      now: () => Date.now(),
      routeFor: () => ({ model: "none" as const }),
      fetch: () => Promise.reject(new Error("no fetch")),
      vendorCalls: {
        inFlight: 8,
        attempts: 1,
        firstWaitMs: 0,
        longestWaitMs: 0,
      },
    }),
  };
  state.access.microsoft = { accessToken: "", provider: "microsoft", relay };
}

function reset() {
  state.providers = undefined;
  state.stacks = {};
  state.access = {};
  state.kept = [];
  state.calls = [];
  state.jobsApart = false;
  state.rerun = false;
  state.afterDeath = false;
  state.begun = [];
  state.metrics = [];
}

let calls = 0;
async function askTally(input: Parameters<typeof tally.execute>[0]) {
  calls += 1;
  const result = await tally.execute(
    input,
    toolContextFor({ toolName: "tally", callId: `call_${String(calls)}` })
  );
  if (Symbol.asyncIterator in result) throw new Error("A stream came back.");
  return result;
}

const keptSchema = z.object({
  read: z.object({
    line: z.string(),
    complete: z.boolean(),
    failed: z.string().nullable(),
    newest: z.number().nullable(),
  }),
});

/** The read our code kept for the last count, as its evidence holds it. */
function keptRead() {
  return keptSchema.parse(JSON.parse(state.kept.at(-1)?.text ?? "{}")).read;
}

/** The outcomes the count wrote on `records.read`. */
const readOutcomes = () =>
  state.metrics
    .filter(({ name }) => name === "records.read")
    .map(({ outcome }) => outcome);

describe("a count of what already happened (RLY20)", () => {
  beforeEach(reset);

  it("refuses a window with no day up to today before it takes a place or a relayed call, for every source, and never says their account could not be read", async () => {
    const { relay, asked } = relayOf({ sent: [], inbox: [] });
    heldOutlook(relay);
    // As the live worker asked it, twice: the meetings of the week ahead.
    const ahead = await askTally({
      source: "calendar",
      from: dayOf(now + day),
      until: dayOf(now + 7 * day),
      group: "person",
    });
    // A window that ends before it starts, of their mail.
    const inverted = await askTally({
      source: "mail",
      from: dayOf(now - 10 * day),
      until: dayOf(now - 40 * day),
      group: "person",
    });
    // The same on Gmail and Google Calendar: no account's fault, and none is asked.
    state.providers = providersFrom({
      accounts: [
        {
          provider: "google",
          status: "active",
          abilities: ["mail.read", "calendar.read"],
        },
      ],
      microsoftFiles: false,
    });
    const gmail = await askTally({
      source: "mail",
      from: dayOf(now + 2 * day),
      group: "person",
    });
    const windows = await askTally({
      source: "calendar",
      windows: [
        {
          label: "next week",
          from: dayOf(now + 3 * day),
          until: dayOf(now + 9 * day),
        },
      ],
      group: "person",
    });
    for (const result of [ahead, inverted, gmail, windows]) {
      expect(result).toMatchObject({ read: false });
      const said = JSON.stringify(result);
      expect(said).toContain("tally counts only what already happened");
      expect(said).toContain("calendar's own listing tool");
      expect(said).not.toMatch(/could not be read/u);
    }
    // No place on the job, no relayed call, nothing kept that says it could not be read.
    expect(state.calls).toEqual([]);
    expect(asked).toEqual([]);
    expect(state.kept).toEqual([]);
    expect(readOutcomes()).toEqual([
      "no_window",
      "no_window",
      "no_window",
      "no_window",
    ]);
  });

  it("still counts a window that began before today and runs past it, up to today", async () => {
    const { relay, asked } = relayOf({
      sent: folder("s", 20, 2 * day, true),
      inbox: folder("i", 20, 2 * day, false),
    });
    heldOutlook(relay);
    const result = await askTally({
      source: "mail",
      from: dayOf(now - 30 * day),
      until: dayOf(now + 30 * day),
      group: "person",
    });
    expect(result).not.toMatchObject({ read: false });
    expect(asked.length).toBeGreaterThan(0);
    expect(keptRead().failed).toBeNull();
  });
});

describe("the relay asked for less, one large listing at a time (RLY21, RLY22)", () => {
  beforeEach(reset);

  it("lists the newest 250 a side first, then the newest thousand of the side whose read stops latest, within the job's relayed calls", async () => {
    // A busy inbox: 600 in the last 30 days, past what 250 reach; 50 sent over 200 days.
    const { relay, asked } = relayOf({
      sent: folder("s", 50, 4 * day, true),
      inbox: folder("i", 600, 70 * 60_000, false),
    });
    heldOutlook(relay);
    await askTally({
      source: "mail",
      from: dayOf(now - 365 * day),
      group: "person",
    });
    expect(asked.map(({ top }) => top)).toEqual([250, 250, 1000]);
    expect(asked.map(({ path }) => path.replace("/v1.0/me", ""))).toEqual([
      "/mailFolders/sentitems/messages",
      "/mailFolders/inbox/messages",
      "/mailFolders/inbox/messages",
    ]);
    expect(asked.length).toBeLessThanOrEqual(recordsCaps.relayCallsPerJob);
    // Each relayed call written on its place before it was made (RLY23).
    expect(state.begun).toEqual([1, 2, 3]);
    // The thousand reached back past the window's busy month: read whole, and said so.
    const read = keptRead();
    expect(read.complete).toBe(true);
    expect(read.newest).toBeNull();
    expect(read.line).not.toContain("lists only the newest");
  });

  it("says only the newest were read, and never a whole read, where the relay will not list more", async () => {
    // 1,200 a side, as the incident's mailbox, and a relay that refuses a listing past 250.
    const { relay, asked } = relayOf(
      {
        sent: folder("s", 1200, 60 * 60_000, true),
        inbox: folder("i", 1200, 20 * 60_000, false),
      },
      { refuseOver: 250 }
    );
    heldOutlook(relay);
    const result = await askTally({
      source: "mail",
      from: dayOf(now - 365 * day),
      group: "person",
    });
    expect(result).not.toMatchObject({ read: false });
    expect(asked.map(({ top }) => top)).toEqual([250, 250, 1000]);
    const read = keptRead();
    expect(read.failed).toBeNull();
    expect(read.complete).toBe(false);
    expect(read.newest).toBe(500);
    expect(read.line).toContain("That is as far back as the read reached.");
    expect(read.line).toContain(
      "This connection lists only the newest mail: 500 messages were read, and older ones are there."
    );
    expect(readOutcomes()).toEqual(["cut"]);
  });

  it("asks a side again smaller where its first listing failed, and reads on no further", async () => {
    const { relay, asked } = relayOf(
      {
        sent: folder("s", 300, 60 * 60_000, true),
        inbox: folder("i", 300, 20 * 60_000, false),
      },
      { refuseOver: recordsCaps.relayMail.smaller }
    );
    heldOutlook(relay);
    await askTally({
      source: "mail",
      from: dayOf(now - 365 * day),
      group: "person",
    });
    // The sent side's 250 failed and was asked at 100; the inbox's failed too, and the job's
    // relayed calls end the read there: no stretch was read on both sides, which is said.
    expect(asked.map(({ top }) => top)).toEqual([250, 100, 250]);
    expect(keptRead().failed).toBe("unavailable");
  });

  it("holds a relayed listing of more than 250 to one at a time in a process, and two counts of the incident's shape stay inside a stated memory", async () => {
    // Two jobs' counts side by side, each on a mailbox of 1,200 a side (the incident's two
    // listings of about 0.7 MB each, read on), on a relay that answers in 40 ms.
    state.jobsApart = true;
    const { relay, asked, large } = relayOf(
      {
        sent: folder("s", 1200, 60 * 60_000, true),
        inbox: folder("i", 1200, 20 * 60_000, false),
      },
      { waitMs: 40 }
    );
    heldOutlook(relay);
    const thousand = JSON.stringify({
      value: folder("i", 1000, 20 * 60_000, false),
    }).length;
    // The incident's shape: a thousand headers is about 0.56 to 0.7 MB on the wire.
    expect(thousand).toBeGreaterThan(500_000);
    const before = process.memoryUsage().heapUsed;
    let peak = before;
    const sampler = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    }, 2);
    try {
      const results = await Promise.all([
        askTally({
          source: "mail",
          from: dayOf(now - 365 * day),
          group: "person",
        }),
        askTally({
          source: "mail",
          from: dayOf(now - 365 * day),
          group: "domain",
        }),
      ]);
      for (const result of results) {
        expect(result).not.toMatchObject({ read: false });
      }
    } finally {
      clearInterval(sampler);
    }
    peak = Math.max(peak, process.memoryUsage().heapUsed);
    // Each count read on once at a thousand, one after the other, never side by side.
    expect(asked.filter(({ top }) => top > recordsCaps.largeRows)).toHaveLength(
      2
    );
    expect(large.most).toBe(1);
    // At most one thousand-row answer held at once: before RLY21 and RLY22, both counts' four
    // listings of a thousand ran two at a time.
    expect(large.mostBytes).toBeLessThanOrEqual(thousand * 1.05);
    // The heap the two counts grew at their peak, across both, on this made-up shape: measured at
    // 6 to 9 MB on 2026-12-04, held under 32 so a regression to listings side by side is seen.
    expect((peak - before) / 1_048_576).toBeLessThan(32);
  }, 30_000);
});

describe("an answer past the read cap on a held Outlook is asked again smaller (RLY51)", () => {
  beforeEach(reset);

  it("asks a first listing that came back too large again at the smaller size, and counts what it read, never taking the refusal as their connection's", async () => {
    const { relay, asked } = relayOf(
      {
        sent: folder("s", 90, 60 * 60_000, true),
        inbox: folder("i", 90, 20 * 60_000, false),
      },
      { tooLargeOver: recordsCaps.relayMail.smaller }
    );
    heldOutlook(relay);
    const result = await askTally({
      source: "mail",
      from: dayOf(now - 30 * day),
      group: "person",
    });
    // The inbox's 250 came back past the cap and was asked again at 100, which read it whole.
    expect(asked.map(({ top }) => top)).toEqual([250, 250, 100]);
    expect(keptRead().failed).toBeNull();
    expect(JSON.stringify(result)).not.toMatch(/could not be (?:run|read)/u);
    expect(readOutcomes()).toEqual(["complete"]);
  });
});

describe("a count that died twice in its job is not made a third time (RLY24, RLY58)", () => {
  beforeEach(reset);

  it("says the count could not be made this time, reads nothing, and says why on its telemetry", async () => {
    const { relay, asked } = relayOf({ sent: [], inbox: [] });
    heldOutlook(relay);
    state.rerun = true;
    const result = await askTally({
      source: "mail",
      from: dayOf(now - 365 * day),
      group: "person",
    });
    expect(result).toMatchObject({ read: false });
    expect(JSON.stringify(result)).toContain(
      "say in one line that the count could not be made this time"
    );
    expect(asked).toEqual([]);
    expect(state.kept).toEqual([]);
    expect(readOutcomes()).toEqual(["refused_rerun"]);
  });
});

describe("a count whose process died once is read again, smaller (RLY58)", () => {
  beforeEach(reset);

  // The cold check of RLY24: a deploy's restart, a crash or another job's memory kill ended a
  // count, and the same count asked again was refused for the rest of the job. On v0.33.27 it read.
  it("lists each side of a held Outlook at the newest 250 with no read-on, and says the read was cut", async () => {
    const { relay, asked } = relayOf({
      sent: folder("s", 1200, 60 * 60_000, true),
      inbox: folder("i", 1200, 20 * 60_000, false),
    });
    heldOutlook(relay);
    state.afterDeath = true;
    const result = await askTally({
      source: "mail",
      from: dayOf(now - 365 * day),
      group: "person",
    });
    // No thousand: the read-on that may have taken the process down is not asked again.
    expect(asked.map(({ top }) => top)).toEqual([
      recordsCaps.relayMail.first,
      recordsCaps.relayMail.first,
    ]);
    expect(result).not.toMatchObject({ read: false });
    expect(JSON.stringify(result)).not.toMatch(/could not be (?:made|read)/u);
    // Cut, and said so: the newest 500 were read, and older ones are there.
    expect(keptRead()).toMatchObject({
      failed: null,
      complete: false,
      newest: 2 * recordsCaps.relayMail.first,
    });
    expect(readOutcomes()).toEqual(["cut"]);
  });
});

describe("the large-listing turn is never lost (cold check, RLY22)", () => {
  beforeEach(reset);

  it("gives no turn away when a count waiting for one is cancelled, or when a large listing fails, so the next count still reads on", async () => {
    state.jobsApart = true;
    const { relay, asked, large } = relayOf(
      {
        sent: folder("s", 1200, 60 * 60_000, true),
        inbox: folder("i", 1200, 20 * 60_000, false),
      },
      { waitMs: 150 }
    );
    heldOutlook(relay);
    const year = { source: "mail", from: dayOf(now - 365 * day) } as const;
    const cancelled = new AbortController();
    calls += 1;
    const first = askTally({ ...year, group: "person" });
    // The second starts a little later, so it is the one that waits for the turn, and its call is
    // cancelled while it waits.
    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });
    const second = tally.execute(
      { ...year, group: "domain" },
      toolContextFor({
        toolName: "tally",
        callId: "call_cancelled",
        abortSignal: cancelled.signal,
      })
    );
    setTimeout(() => {
      cancelled.abort();
    }, 380);
    await Promise.allSettled([first, second]);
    expect(large.most).toBe(1);
    // A relay that now refuses every listing over 250: the third count's large listing fails.
    const refusing = relayOf(
      {
        sent: folder("s", 1200, 60 * 60_000, true),
        inbox: folder("i", 1200, 20 * 60_000, false),
      },
      { refuseOver: 250 }
    );
    heldOutlook(refusing.relay);
    await askTally({ ...year, group: "person" });
    expect(refusing.asked.map(({ top }) => top)).toEqual([250, 250, 1000]);
    // And a fourth, alone, still gets its turn at once: none was kept by a cancelled wait or a
    // failed listing (a lost turn would hold it until its own time ran out).
    const fresh = relayOf({
      sent: folder("s", 1200, 60 * 60_000, true),
      inbox: folder("i", 1200, 20 * 60_000, false),
    });
    heldOutlook(fresh.relay);
    const started = Date.now();
    await askTally({ ...year, group: "person" });
    expect(fresh.asked.map(({ top }) => top)).toEqual([250, 250, 1000]);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(
      asked.filter(({ top }) => top > recordsCaps.largeRows).length
    ).toBeGreaterThanOrEqual(1);
  }, 20_000);

  it("never says a read the relay listed only the newest of as whole when the read-on comes back no further than the first listing", async () => {
    // A service that answers a listing of 1,000 with the same newest 250 and no word of more: the
    // read cannot be told from a mailbox of 250, so the 250 must at least have said there were more.
    // Their sent mail fits in one listing; their inbox does not.
    const sent = folder("s", 100, 60 * 60_000, true);
    const inbox = folder("i", 1200, 20 * 60_000, false);
    const asked: number[] = [];
    const relay: ConnectorRelay = {
      send: (request) => {
        const url = new URL(request.url);
        const top = Number(url.searchParams.get("$top") ?? "10");
        asked.push(top);
        const listed = url.pathname.includes("sentitems") ? sent : inbox;
        const shown = Math.min(top, 250);
        return Promise.resolve(
          Response.json(
            top <= 250 && listed.length > top
              ? {
                  value: listed.slice(0, shown),
                  "@odata.nextLink": `${url.origin}${url.pathname}?$skiptoken=next`,
                }
              : { value: listed.slice(0, shown) }
          )
        );
      },
    };
    heldOutlook(relay);
    await askTally({
      source: "mail",
      from: dayOf(now - 365 * day),
      group: "person",
    });
    expect(asked).toEqual([250, 250, 1000]);
    const read = keptRead();
    expect(read.complete).toBe(false);
  });
});
