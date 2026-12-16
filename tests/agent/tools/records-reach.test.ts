/**
 * OWN2, OWN3 and the step's two cold checks: a line our code writes from their records stands with
 * no model asked, so it must be true of their mailbox or calendar and never of a listing that a
 * cap, a failed read or a full page cut short. On our real mail adapters behind a fake Gmail and a
 * fake relay, and a fake calendar port: a busy sent folder, a busy Outlook Sent Items, a busy
 * calendar and a Gmail read with messages it could not open each say only what was read whole,
 * and the read line's counts are the mailbox's own over the days it names. Days are their own
 * clock's; two calls side by side never share a row id; and a job's relayed calls hold to their
 * cap across mail and calendar. Made-up people and domains only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { records as recordsCaps } from "@config/settings";
import { outlookMailRelayDefinition } from "@adapters/mail/outlook-mail/definition";
import { createGoogleMailPort } from "@adapters/mail/google-mail/port";
import type { CalendarEvent, CalendarPort } from "@core/ports/calendar";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess, ConnectorProvider } from "@core/ports/connector";
import type { MailPort } from "@core/ports/mail";
import { recordLinesOf, recordsSource } from "@core/records/evidence";
import { providersFrom } from "@core/work/providers";
import type { Providers } from "@core/work/providers";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Worker from "@agent/lib/orchestration/worker";
import type * as Screen from "@agent/lib/messaging/screen";
import type * as Tasks from "@db/services/tasks";
import { recordingRelay } from "@tests/helpers/outlook-calls";
import type { SeenRequest } from "@tests/helpers/outlook-calls";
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
  zone: string;
  /** How long the job has left when a call reads its row, as a connector job is given (6 minutes). */
  jobLeftMs: number;
}

const state = vi.hoisted((): State => ({
  providers: undefined,
  stacks: {},
  access: {},
  kept: [],
  calls: [],
  zone: "Australia/Sydney",
  jobLeftMs: 6 * 60_000,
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
      deadlineAt: new Date(Date.now() + state.jobLeftMs),
    }),
  evidenceOfTask: () => Promise.resolve(state.kept),
  // The job's own lock, as the real one holds it: each call takes the next place, under the caps.
  reserveRecordsCall: (
    ...[, , input]: Parameters<typeof Tasks.reserveRecordsCall>
  ) => {
    if (state.calls.length >= input.calls) {
      return Promise.resolve({ refused: "calls" });
    }
    const spent = state.calls.reduce((sum, call) => sum + call.relayCalls, 0);
    const relayCalls = Math.max(
      0,
      Math.min(input.relayWanted, input.relayMost - spent)
    );
    if (relayCalls < input.relayLeast) {
      return Promise.resolve({ refused: "relay" });
    }
    const place = state.calls.length + 1;
    state.calls.push({ place, relayCalls });
    return Promise.resolve({ place, relayCalls });
  },
  settleRecordsCall: (
    ...[, , input]: Parameters<typeof Tasks.settleRecordsCall>
  ) => {
    const call = state.calls.find(({ place }) => place === input.place);
    if (call !== undefined && call.relayCalls > input.relayCalls) {
      call.relayCalls = input.relayCalls;
    }
    return Promise.resolve();
  },
  noteRecordsRelayed: () => Promise.resolve(),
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
    // The call's own stop reaches the adapter, as the real one hands it on (`ctl(ctx.abortSignal)`).
    return execute(stack, state.access[provider] ?? { accessToken: "t" }, {
      market: "au",
      signal: context.abortSignal,
    });
  },
  lapsedProviderOf: () => undefined,
  heldLimitOf: () => false,
  answerTooLarge: () => false,
  connectionWordsOf: () => undefined,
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
  pageZoneOf: () => Promise.resolve(state.zone),
}));
vi.mock("@compose/production", async () => {
  const { seedRegistry } = await import("@tests/helpers/prompts");
  return {
    productionComposition: {
      get prompts() {
        return seedRegistry;
      },
      source: { effective: () => Promise.resolve({ plane: controlPlane }) },
      telemetry: { metric: () => undefined },
    },
  };
});

const { tally: records } = await import("@agent/tools/tally");

const deps = (fetch: typeof globalThis.fetch) => ({
  env: {},
  now: () => Date.now(),
  routeFor: () => ({ model: "none" as const }),
  fetch,
  vendorCalls: { inFlight: 8, attempts: 1, firstWaitMs: 0, longestWaitMs: 0 },
});

const own = "pat@ourco.example";
const day = 86_400_000;
/** Whole seconds, as a mailbox's Date header says them. */
const now = Math.floor(Date.now() / 1000) * 1000;

function reset() {
  state.kept = [];
  state.calls = [];
  state.stacks = {};
  state.access = {};
  state.zone = "Australia/Sydney";
  state.jobLeftMs = 6 * 60_000;
}

const context = () => toolContextFor({ toolName: "tally" });

/**
 * A count of mail or meetings names its window (QCN37): where a test names none, a year back from
 * today on their clock, the window a count read before it had to be named.
 */
function windowNamed(input: Parameters<typeof records.execute>[0]) {
  if (
    (input.source !== "mail" && input.source !== "calendar") ||
    input.from !== undefined ||
    (input.windows ?? []).length > 0
  ) {
    return input;
  }
  const from = new Intl.DateTimeFormat("en-CA", {
    timeZone: state.zone,
  }).format(Date.now() - 365 * 86_400_000);
  return { ...input, from };
}

async function read(input: Parameters<typeof records.execute>[0]) {
  const result = await records.execute(windowNamed(input), context());
  if (Symbol.asyncIterator in result) throw new Error("A stream came back.");
  return result;
}

/**
 * A read of a Gmail of a real size, on a clock of the test's own: the adapter keeps Google's quota
 * by waiting out its minute (LQC2), which this read waits through at once, its deadline and its
 * days on the same clock. What it finds is what a real read would, minutes faster.
 */
async function readThroughQuota(
  input: Parameters<typeof records.execute>[0],
  started?: (at: number) => void
) {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "Date"],
    now: Date.now(),
  });
  try {
    started?.(Date.now());
    const progress = { done: false };
    const pending = read(input).finally(() => {
      progress.done = true;
    });
    /* oxlint-disable eslint/no-await-in-loop -- The clock moves only while the read waits. */
    while (!progress.done) await vi.advanceTimersByTimeAsync(1000);
    /* oxlint-enable eslint/no-await-in-loop */
    return await pending;
  } finally {
    vi.useRealTimers();
  }
}

/** Each kept read's row lines, from its evidence. */
function linesKept() {
  return state.kept.flatMap(({ text }) =>
    recordLinesOf(text).map(({ line }) => line)
  );
}

/** The read line our code kept for the last records call. */
function readLineKept() {
  const kept = z
    .object({ read: z.object({ line: z.string() }) })
    .safeParse(JSON.parse(state.kept.at(-1)?.text ?? "{}"));
  return kept.success ? kept.data.read.line : "";
}

/** A day as the lines say it, on their clock. */
const said = (at: number, zone = state.zone) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(at);

/**
 * Where the day a line names began on their clock: its midnight, to the minute. The hour steps from
 * `now` find the hour it begins in, at `now`'s own minutes and seconds past it, so the minute it
 * began is then walked back to (every zone's offset is whole minutes). A start at that hour step,
 * as this once returned, left out what came in that day before `now`'s time past the hour.
 */
function dayStartOfSaid(words: string, zone = state.zone) {
  for (let at = now - 800 * day; at <= now; at += 3_600_000) {
    if (said(at, zone) === words && said(at - 3_600_000, zone) !== words) {
      let start = Math.ceil(at / 60_000) * 60_000;
      while (said(start - 60_000, zone) === words) start -= 60_000;
      return start;
    }
  }
  throw new Error(`no such day: ${words}`);
}

/** The window a mail read line names and the counts it gives. */
function mailReadOf(line: string) {
  const found =
    /^From your [^:]+: (\d+) messages you wrote and (\d+) that came in, (.+?) to [^.]+\./u.exec(
      line
    );
  if (found === null) throw new Error(`not a mail read line: ${line}`);
  return {
    wrote: Number(found[1]),
    came: Number(found[2]),
    from: dayStartOfSaid(found[3] ?? ""),
  };
}

interface Message {
  readonly id: string;
  readonly thread: string;
  readonly at: number;
  readonly from: string;
  readonly to: string;
  readonly sent: boolean;
}

/** A message as Gmail's metadata read hands it back. */
const asGmail = (message: Message | undefined, id: string) => ({
  id,
  threadId: message?.thread ?? id,
  labelIds: message?.sent === true ? ["SENT"] : ["INBOX"],
  internalDate: String(message?.at ?? 0),
  snippet: "Planted snippet words",
  payload: {
    headers: [
      { name: "From", value: message?.from },
      { name: "To", value: message?.to },
      {
        name: "Date",
        value: new Date(message?.at ?? 0).toUTCString(),
      },
    ],
  },
});

/** A made-up Gmail: listed newest first, `after:` and `before:` its own, gets that fail where told. */
function fakeGmail(
  messages: readonly Message[],
  failing: ReadonlySet<string> = new Set(),
  /** Each read made, by its path: a message's or a thread's. */
  reads: string[] = []
) {
  const byId = new Map(messages.map((message) => [message.id, message]));
  return createGoogleMailPort(
    deps((input) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString()
      );
      if (url.pathname.includes("/threads/")) {
        // A thread read whole: every message of it, on both sides, as Gmail's metadata read does.
        const thread = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
        reads.push(`/threads/${thread}`);
        return Promise.resolve(
          Response.json({
            id: thread,
            messages: messages
              .filter((one) => one.thread === thread)
              .toSorted((a, b) => a.at - b.at)
              .map((one) => asGmail(one, one.id)),
          })
        );
      }
      if (url.pathname.endsWith("/messages")) {
        const q = url.searchParams.get("q") ?? "";
        const most = Number(url.searchParams.get("maxResults") ?? "100");
        const sent = /(?:^|\s)in:sent\b/u.test(q);
        const bound = (word: string) => {
          const value = new RegExp(String.raw`${word}:(\S+)`, "u").exec(q)?.[1];
          if (value === undefined) return undefined;
          return /^\d+$/u.test(value)
            ? Number(value) * 1000
            : Date.parse(`${value.replaceAll("/", "-")}T00:00:00Z`);
        };
        const after = bound("after");
        const before = bound("before");
        const matching = messages
          .filter(
            (message) =>
              message.sent === sent &&
              (after === undefined || message.at >= after) &&
              (before === undefined || message.at < before)
          )
          .toSorted((a, b) => b.at - a.at);
        const page = matching
          .slice(0, most)
          .map(({ id, thread }) => ({ id, threadId: thread }));
        return Promise.resolve(
          Response.json(
            matching.length > most
              ? { messages: page, nextPageToken: "more" }
              : { messages: page }
          )
        );
      }
      const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      reads.push(`/messages/${id}`);
      if (failing.has(id)) {
        return Promise.resolve(new Response("busy", { status: 503 }));
      }
      return Promise.resolve(Response.json(asGmail(byId.get(id), id)));
    })
  );
}

/** Graph's listing of one folder, newest first, as many as `$top` asks, and more said. */
function graphListing(mailbox: {
  readonly sent: readonly Message[];
  readonly inbox: readonly Message[];
}) {
  return (request: SeenRequest) => {
    const url = new URL(request.url);
    const top = Number(url.searchParams.get("$top") ?? "10");
    const folder = url.pathname.includes("sentitems")
      ? mailbox.sent
      : mailbox.inbox;
    const listed = folder.toSorted((a, b) => b.at - a.at);
    const value = listed.slice(0, top).map((message) => ({
      id: message.id,
      conversationId: message.thread,
      from: {
        emailAddress: { address: message.from.replace(/^.*<|>$/gu, "") },
      },
      toRecipients: [
        { emailAddress: { address: message.to.replace(/^.*<|>$/gu, "") } },
      ],
      subject: "Planted subject words",
      receivedDateTime: new Date(message.at).toISOString(),
      internetMessageId: `<${message.id}@mail.example>`,
      bodyPreview: "Planted preview words",
      categories: [],
      isRead: true,
      flag: { flagStatus: "notFlagged" },
    }));
    return Response.json(
      listed.length > top
        ? {
            value,
            "@odata.nextLink": `${url.origin}${url.pathname}?$skiptoken=next`,
          }
        : { value }
    );
  };
}

function heldOutlook(mailbox: {
  readonly sent: readonly Message[];
  readonly inbox: readonly Message[];
}) {
  state.providers = providersFrom({
    accounts: [],
    heldOutlook: "active",
    microsoftFiles: false,
  });
  const relayed = recordingRelay(graphListing(mailbox));
  state.stacks.microsoft = {
    mail: outlookMailRelayDefinition.create(
      deps(() => Promise.reject(new Error("no fetch")))
    ),
  };
  state.access.microsoft = {
    accessToken: "",
    provider: "microsoft",
    relay: relayed.relay,
  };
  return relayed;
}

function gmailOnly(port: MailPort) {
  state.providers = providersFrom({
    accounts: [
      { provider: "google", status: "active", abilities: ["mail.read"] },
    ],
    microsoftFiles: false,
  });
  state.stacks.google = { mail: port };
}

let counter = 0;
function mail(input: Omit<Message, "id">): Message {
  counter += 1;
  return { ...input, id: `m${String(counter)}` };
}

const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10);

describe("a records line is true of their mailbox or calendar, never of a cut listing (OWN2, OWN3)", () => {
  beforeEach(reset);

  it("says no 'none since' and no unanswered mail for Gmail past where a busy sent folder was read whole", async () => {
    const split = now - 150 * day;
    const messages: Message[] = [];
    // Ten mails a day since the split, to people at a crowd of made-up firms.
    for (let at = 0; at < 1500; at += 1) {
      const when = now - Math.floor(at / 10) * day - (at % 10) * 3_600_000;
      messages.push(
        mail({
          thread: `bulk-${String(at)}`,
          at: when - day / 2,
          from: `Pat Doe <${own}>`,
          to: `Client ${String(at % 40)} <c${String(at % 40)}@crowd${String(at % 40)}.example>`,
          sent: true,
        })
      );
    }
    // Rhea: six two-way threads well before the split, and one mail to her after it.
    for (let at = 0; at < 6; at += 1) {
      const when = now - (220 + at * 5) * day;
      messages.push(
        mail({
          thread: `rhea-${String(at)}`,
          at: when,
          from: "Rhea Lind <rhea@saltpan.example>",
          to: own,
          sent: false,
        }),
        mail({
          thread: `rhea-${String(at)}`,
          at: when + 3_600_000,
          from: `Pat Doe <${own}>`,
          to: "Rhea Lind <rhea@saltpan.example>",
          sent: true,
        })
      );
    }
    const rheaLast = now - 130 * day;
    messages.push(
      mail({
        thread: "rhea-late",
        at: rheaLast,
        from: `Pat Doe <${own}>`,
        to: "Rhea Lind <rhea@saltpan.example>",
        sent: true,
      })
    );
    // Quinn wrote 110 days ago, and was answered the next day.
    messages.push(
      mail({
        thread: "quinn",
        at: now - 110 * day,
        from: "Quinn Abara <quinn@harbour-co.example>",
        to: own,
        sent: false,
      }),
      mail({
        thread: "quinn",
        at: now - 109 * day,
        from: `Pat Doe <${own}>`,
        to: "Quinn Abara <quinn@harbour-co.example>",
        sent: true,
      })
    );
    gmailOnly(fakeGmail(messages));
    await readThroughQuota({
      source: "mail",
      from: isoDay(now - 365 * day),
      split: isoDay(split),
      group: "person",
    });
    const lines = linesKept();
    const rhea = lines.find((line) => line.includes("saltpan.example"));
    expect(rhea ?? "").not.toContain("and none since");
    // Where a last mail to her is said, it is the one they sent her after the split.
    expect(rhea ?? "").not.toMatch(
      new RegExp(`your last mail to them is dated (?!${said(rheaLast)})`, "u")
    );
    expect(
      lines.find((line) => line.includes("harbour-co.example")) ?? ""
    ).not.toContain("still has no answer from you");
    // The read line's counts are the mailbox's own over the days it names.
    const line = readLineKept();
    const stated = mailReadOf(line);
    const inside = messages.filter((one) => one.at >= stated.from);
    expect(stated.wrote).toBe(inside.filter((one) => one.sent).length);
    expect(stated.came).toBe(inside.filter((one) => !one.sent).length);
  });

  it("reads a conversation that stands across two Gmail listings once, and counts it whole (QCN30)", async () => {
    const messages: Message[] = [];
    // 300 that came in, an hour apart, each its own thread: more than the first listing's 250.
    for (let at = 0; at < 300; at += 1) {
      messages.push(
        mail({
          thread: `crowd-${String(at)}`,
          at: now - (at + 1) * 3_600_000,
          from: `Client ${String(at % 40)} <c${String(at % 40)}@crowd${String(at % 40)}.example>`,
          to: own,
          sent: false,
        })
      );
    }
    // Rhea's thread: two in the first listing, three past it, and one reply of theirs.
    const rhea = [10, 120, 260, 270, 280].map((hours) =>
      mail({
        thread: "rhea",
        at: now - hours * 3_600_000 - 1_800_000,
        from: "Rhea Lind <rhea@saltpan.example>",
        to: own,
        sent: false,
      })
    );
    messages.push(
      ...rhea,
      mail({
        thread: "rhea",
        at: now - 5 * 3_600_000,
        from: `Pat Doe <${own}>`,
        to: "Rhea Lind <rhea@saltpan.example>",
        sent: true,
      })
    );
    const reads: string[] = [];
    gmailOnly(fakeGmail(messages, new Set(), reads));
    await readThroughQuota({
      source: "mail",
      from: isoDay(now - 30 * day),
      group: "person",
    });
    // The thread was read whole once; none of its messages was read again on its own.
    expect(reads.filter((path) => path === "/threads/rhea")).toHaveLength(1);
    expect(
      reads.filter((path) => rhea.some((one) => path === `/messages/${one.id}`))
    ).toEqual([]);
    // And the count holds every message, those the thread read brought in too.
    const stated = mailReadOf(readLineKept());
    const inside = messages.filter((one) => one.at >= stated.from);
    expect(stated.came).toBe(inside.filter((one) => !one.sent).length);
    expect(stated.wrote).toBe(inside.filter((one) => one.sent).length);
  });

  it("says no unanswered mail for Outlook past where a busy Sent Items was read whole", async () => {
    const sent: Message[] = [];
    const inbox: Message[] = [];
    // Fifteen sent a day for 80 days: more than the 1,000 one listing reads.
    for (let at = 0; at < 1200; at += 1) {
      sent.push(
        mail({
          thread: `bulk-${String(at)}`,
          at: now - Math.floor(at / 15) * day - (at % 15) * 1_800_000 - 600_000,
          from: `Pat Doe <${own}>`,
          to: `c${String(at % 30)}@crowd${String(at % 30)}.example`,
          sent: true,
        })
      );
    }
    // Quinn wrote 100 days ago, answered the same day: the answer is past the listing's reach.
    inbox.push(
      mail({
        thread: "quinn",
        at: now - 100 * day,
        from: "quinn@harbour-co.example",
        to: own,
        sent: false,
      })
    );
    sent.push(
      mail({
        thread: "quinn",
        at: now - 100 * day + 3_600_000,
        from: own,
        to: "quinn@harbour-co.example",
        sent: true,
      })
    );
    for (let at = 0; at < 20; at += 1) {
      inbox.push(
        mail({
          thread: `bulk-${String(at * 7)}`,
          at: now - at * 3 * day - 7_200_000,
          from: `c${String((at * 7) % 30)}@crowd${String((at * 7) % 30)}.example`,
          to: own,
          sent: false,
        })
      );
    }
    heldOutlook({ sent, inbox });
    await read({ source: "mail", group: "person" });
    expect(
      linesKept().find((line) => line.includes("harbour-co.example")) ?? ""
    ).not.toContain("still has no answer from you");
    const stated = mailReadOf(readLineKept());
    expect(stated.wrote).toBe(
      sent.filter((one) => one.at >= stated.from).length
    );
    expect(stated.came).toBe(
      inbox.filter((one) => one.at >= stated.from).length
    );
  });

  it("reads a busy calendar newest first, and says its last meeting with a customer met last week", async () => {
    const events: CalendarEvent[] = [];
    // Five meetings a working day for 400 days, each with someone outside.
    for (let back = 0; back < 400; back += 1) {
      const date = new Date(now - back * day);
      const weekday = date.getUTCDay();
      if (weekday === 0 || weekday === 6) continue;
      const midnight = Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate()
      );
      for (const hour of [0, 1, 2, 3, 4]) {
        const start = midnight + hour * 3_600_000;
        if (start > now - 3_600_000) continue;
        const customer =
          weekday === 2 && hour === 1
            ? "ops@fallow-foods.example"
            : `p${String(hour)}@steady${String(back % 25)}.example`;
        events.push({
          id: `e-${String(start)}`,
          summary: "",
          start: new Date(start).toISOString(),
          end: new Date(start + 1_800_000).toISOString(),
          location: undefined,
          description: undefined,
          attendees: [own, customer],
          organizer: own,
          organizerIsSelf: true,
          status: "confirmed",
        });
      }
    }
    const listed: { from: number; until: number }[] = [];
    state.providers = providersFrom({
      accounts: [
        { provider: "google", status: "active", abilities: ["calendar.read"] },
      ],
      microsoftFiles: false,
    });
    state.stacks.google = {
      calendar: {
        listEvents: ({ timeMin, timeMax, maxResults }) => {
          const from = Date.parse(timeMin);
          const until = Date.parse(timeMax);
          listed.push({ from, until });
          return Promise.resolve(
            events
              .filter(
                (event) =>
                  Date.parse(event.end) > from &&
                  Date.parse(event.start) < until
              )
              .toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start))
              .slice(0, maxResults)
          );
        },
      },
    };
    await read({ source: "calendar", group: "domain" });
    const fallow = linesKept().find((line) =>
      line.startsWith("fallow-foods.example")
    );
    const lastFallow = Math.max(
      ...events
        .filter((event) => event.attendees.includes("ops@fallow-foods.example"))
        .map((event) => Date.parse(event.start))
    );
    expect(lastFallow).toBeGreaterThan(now - 8 * day);
    expect(fallow).toContain(`the last meeting on ${said(lastFallow)}`);
    expect(listed.length).toBeLessThanOrEqual(recordsCaps.callsPerJob);
    const line = readLineKept();
    const found =
      /^From your [^:]+: (\d+) meetings, (.+?) to [^.]+\./u.exec(line) ?? [];
    const from = dayStartOfSaid(found[2] ?? "");
    expect(Number(found[1])).toBe(
      events.filter((event) => Date.parse(event.start) >= from).length
    );
  });

  it("says nothing past the first Gmail message it could not open", async () => {
    const messages: Message[] = [];
    for (let at = 0; at < 300; at += 1) {
      messages.push(
        mail({
          thread: `bulk-${String(at)}`,
          at: now - Math.floor(at / 2) * day - 3_600_000,
          from: `Pat Doe <${own}>`,
          to: `c${String(at % 20)}@crowd${String(at % 20)}.example`,
          sent: true,
        })
      );
    }
    for (let at = 0; at < 4; at += 1) {
      const when = now - (170 + at * 3) * day;
      messages.push(
        mail({
          thread: `rhea-${String(at)}`,
          at: when,
          from: "Rhea Lind <rhea@saltpan.example>",
          to: own,
          sent: false,
        }),
        mail({
          thread: `rhea-${String(at)}`,
          at: when + 3_600_000,
          from: `Pat Doe <${own}>`,
          to: "Rhea Lind <rhea@saltpan.example>",
          sent: true,
        })
      );
    }
    // Their latest mail to Rhea is one the mailbox would not hand over.
    const unopened = mail({
      thread: "rhea-late",
      at: now - 20 * day,
      from: `Pat Doe <${own}>`,
      to: "Rhea Lind <rhea@saltpan.example>",
      sent: true,
    });
    messages.push(unopened);
    gmailOnly(fakeGmail(messages, new Set([unopened.id])));
    await readThroughQuota({ source: "mail", group: "person" });
    const rhea = linesKept().find((line) => line.includes("saltpan.example"));
    // Where a last mail to her is said at all, it is the one the mailbox would not hand over.
    expect(rhea ?? "").not.toMatch(
      new RegExp(
        `your last mail to them is dated (?!${said(unopened.at)})`,
        "u"
      )
    );
    const stated = mailReadOf(readLineKept());
    expect(readLineKept()).toContain(
      "That is as far back as the read reached."
    );
    expect(stated.from).toBeGreaterThan(unopened.at);
    const inside = messages.filter((one) => one.at >= stated.from);
    expect(stated.wrote).toBe(inside.filter((one) => one.sent).length);
  });

  it("counts a split day from its start on their own clock, and says it as theirs", async () => {
    state.zone = "America/New_York";
    const splitDay = isoDay(now - 60 * day);
    // 10 pm on the evening before their split day, on their clock: after midnight in UTC.
    const parts = splitDay.split("-").map(Number);
    const theirMidnight = (() => {
      const wall = Date.UTC(parts[0] ?? 0, (parts[1] ?? 1) - 1, parts[2] ?? 1);
      for (let at = wall - day; at <= wall + day; at += 900_000) {
        const shown = new Intl.DateTimeFormat("en-CA", {
          timeZone: state.zone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        }).format(at);
        if (shown.startsWith(`${splitDay}, 00:00`)) return at;
      }
      throw new Error("no midnight");
    })();
    const evening = theirMidnight - 2 * 3_600_000;
    const sent: Message[] = [
      mail({
        thread: "x",
        at: evening + 1_800_000,
        from: own,
        to: "xu@lattice.example",
        sent: true,
      }),
    ];
    const inbox: Message[] = [
      mail({
        thread: "x",
        at: evening,
        from: "xu@lattice.example",
        to: own,
        sent: false,
      }),
    ];
    heldOutlook({ sent, inbox });
    await read({ source: "mail", group: "person", split: splitDay });
    expect(
      linesKept().find((line) => line.includes("lattice.example"))
    ).toContain(`1 email thread before ${said(theirMidnight)} and none since`);
  });

  it("never gives two calls of one step the same row ids", async () => {
    const sent: Message[] = [];
    const inbox: Message[] = [];
    for (let at = 0; at < 6; at += 1) {
      inbox.push(
        mail({
          thread: `t${String(at)}`,
          at: now - (10 + at) * day,
          from: `p${String(at)}@firm${String(at)}.example`,
          to: own,
          sent: false,
        })
      );
      sent.push(
        mail({
          thread: `t${String(at)}`,
          at: now - (10 + at) * day + 3_600_000,
          from: own,
          to: `p${String(at)}@firm${String(at)}.example`,
          sent: true,
        })
      );
    }
    heldOutlook({ sent, inbox });
    await Promise.all([
      read({ source: "mail", group: "person" }),
      read({ source: "mail", group: "domain" }),
    ]);
    const ids = state.kept.flatMap(({ text }) =>
      recordLinesOf(text).map(({ row }) => row)
    );
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("holds a held Outlook's relayed calls to the job's cap across its mail and its calendar", async () => {
    const relayed = heldOutlook({ sent: [], inbox: [] });
    const asked: number[] = [];
    state.stacks.microsoft = {
      ...state.stacks.microsoft,
      calendar: {
        listEvents: ({ maxResults }) => {
          asked.push(maxResults);
          // Always a full page: a calendar busier than any cap.
          return Promise.resolve(
            Array.from({ length: maxResults }, (_, at) => ({
              id: `c-${String(asked.length)}-${String(at)}`,
              summary: "",
              start: new Date(now - 300 * day + at * 60_000).toISOString(),
              end: new Date(
                now - 300 * day + at * 60_000 + 60_000
              ).toISOString(),
              location: undefined,
              description: undefined,
              attendees: [own, "a@busy.example"],
              organizer: own,
              status: "confirmed",
            }))
          );
        },
      },
    };
    await read({ source: "mail", group: "person" });
    await read({ source: "calendar", group: "domain" });
    const relayedCalls = relayed.handed.length + asked.length;
    expect(relayedCalls).toBeLessThanOrEqual(recordsCaps.relayCallsPerJob);
    expect(
      state.kept.filter(({ source }) => source === recordsSource).length
    ).toBe(2);
  });
});

describe("a count ends in time for its job to hand it back (LQC9)", () => {
  beforeEach(reset);

  /** Ten sent a day for 150 days: far more than one call reads in half a minute. */
  function busySentFolder() {
    const messages: Message[] = [];
    for (let at = 0; at < 1500; at += 1) {
      messages.push(
        mail({
          thread: `late-${String(at)}`,
          at: now - Math.floor(at / 10) * day - (at % 10) * 3_600_000 - day / 2,
          from: `Pat Doe <${own}>`,
          to: `Client ${String(at % 40)} <c${String(at % 40)}@crowd${String(at % 40)}.example>`,
          sent: true,
        })
      );
    }
    return messages;
  }

  it("stops its reading where the job still has the wrap-up and one model step left, and says how far back it read", async () => {
    // Started late: 170 s before the job's deadline, which leaves the count 30 s of its own 150.
    state.jobLeftMs = 170_000;
    const port = fakeGmail(busySentFolder());
    // When each search the count made came back, on the read's own clock.
    const answered: number[] = [];
    gmailOnly({
      ...port,
      search: async (request, ctl) => {
        try {
          return await port.search(request, ctl);
        } finally {
          answered.push(Date.now());
        }
      },
    });
    // The call's own time (`tally`'s door, the one timer past a request's own 10 s) runs on the
    // read's clock too, as it would live; a request's own limit stays the runtime's.
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => {
        if (ms <= 10_000) return realTimeout(ms);
        const stop = new AbortController();
        setTimeout(() => {
          stop.abort(
            new DOMException("The call's time is up.", "TimeoutError")
          );
        }, ms);
        return stop.signal;
      });
    let startedAt = 0;
    const result = await readThroughQuota(
      {
        source: "mail",
        sides: "sent",
        from: isoDay(now - 365 * day),
        group: "person",
      },
      (at) => {
        startedAt = at;
      }
    ).finally(() => {
      timeout.mockRestore();
    });
    // Read, and said as read short of what was asked, never failed.
    expect(result).toMatchObject({ read: { complete: false, failed: null } });
    // Back inside the 30 s it had, with the deep route's step (120 s) and the wrap-up (20 s) to
    // spare: with its own 150 s it read on for two minutes more, past the job's own deadline.
    expect(answered.length).toBeGreaterThan(0);
    expect(Math.max(...answered) - startedAt).toBeLessThanOrEqual(31_000);
    // A read cut short says the day it read back to, never the year it was asked for.
    const line = readLineKept();
    expect(line).toContain("That is as far back as the read reached.");
    const back = /messages you wrote, (.+?) to /u.exec(line)?.[1] ?? "";
    expect(dayStartOfSaid(back)).toBeGreaterThan(now - 365 * day);
  });

  it("is not begun where the job has no room left to hand back what it would read", async () => {
    state.jobLeftMs = 100_000;
    gmailOnly(fakeGmail(busySentFolder()));
    const result = await read({
      source: "mail",
      sides: "sent",
      group: "person",
    });
    expect(result).toMatchObject({ read: false });
    expect(state.calls).toEqual([]);
  });
});
