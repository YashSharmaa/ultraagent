/**
 * QCN33 to QCN37, on the live count's shape (2026-12-03): "Who have I gone quiet with in the last
 * three months?" on a Gmail of about 1,400 messages that came in inside the window, read under
 * Google's quota, most of the first-time senders programs no header marks, and conversations that
 * began before the window. On b638a8e4 the read took the count's whole 210 s and the decision
 * layer's second read never began, so every first-time sender was said as not checked. Now the read
 * ends with the second read's time kept, the programs go to notices, the line says days inside the
 * window asked and counts nothing older, and the count chooses the rows the answer lists, both
 * kinds. On our real Gmail adapter behind a fake Gmail, the second read's answers planted by
 * address. Made-up people and domains only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { records as recordsCaps } from "@config/settings";
import { createGoogleMailPort } from "@adapters/mail/google-mail/port";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess, ConnectorProvider } from "@core/ports/connector";
import type { MailPort } from "@core/ports/mail";
import { listedRowsOf, recordLinesOf } from "@core/records/evidence";
import { providersFrom } from "@core/work/providers";
import type { Providers } from "@core/work/providers";
import type * as Client from "@agent/lib/google-workspace/client";
import type * as Worker from "@agent/lib/orchestration/worker";
import type * as Screen from "@agent/lib/messaging/screen";
import type * as Tasks from "@db/services/tasks";
import { longCallEndOf } from "@agent/lib/orchestration/room";
import { toolContextFor } from "@tests/helpers/tool-context";

interface Kept {
  readonly id: string;
  readonly kind: string;
  readonly source: string;
  readonly text: string;
}

interface State {
  providers: Providers | undefined;
  mail: MailPort | undefined;
  kept: Kept[];
  calls: { place: number; relayCalls: number }[];
  /** What each sender is, as the decision layer's planted answer gives it, by address. */
  planted: Record<string, string>;
  decided: number;
  /** The job's own end, where a test sets one; else 6 minutes from each read of it. */
  deadlineAt: number | undefined;
}

const state = vi.hoisted((): State => ({
  providers: undefined,
  mail: undefined,
  kept: [],
  calls: [],
  planted: {},
  decided: 0,
  deadlineAt: undefined,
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
      request: "Who have I gone quiet with in the last three months?",
      kind: "connector",
      // A connector job, just started: its whole 6 minutes ahead (LQC9).
      deadlineAt: new Date(state.deadlineAt ?? Date.now() + 6 * 60_000),
    }),
  evidenceOfTask: () => Promise.resolve(state.kept),
  reserveRecordsCall: (
    ...[, , input]: Parameters<typeof Tasks.reserveRecordsCall>
  ) => {
    const place = state.calls.length + 1;
    state.calls.push({ place, relayCalls: input.relayWanted });
    return Promise.resolve({ place, relayCalls: input.relayWanted });
  },
  settleRecordsCall: () => Promise.resolve(),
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
    _provider: ConnectorProvider,
    _port: string,
    _ability: string,
    execute: (
      stack: { readonly mail?: MailPort },
      access: ConnectorAccess,
      ctl: Ctl
    ) => Promise<T>
  ) =>
    execute(
      { mail: state.mail },
      { accessToken: "t" },
      {
        market: "au",
        signal: context.abortSignal,
      }
    ),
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
// The turn's own stack, for the decision layer's second read alone (QCN14): each kind question is
// answered by the kind planted for the one address it holds.
vi.mock("@agent/lib/turn-stack", () => ({
  turnStack: () =>
    Promise.resolve({
      routing: { market: "au", turnKey: undefined },
      ctl: (signal: AbortSignal): Ctl => ({ market: "au", signal }),
      stack: {
        llm: {
          decide: (request: {
            readonly questions: readonly { readonly id: string }[];
          }) => {
            state.decided += 1;
            return Promise.resolve({
              answers: request.questions.map((question) => {
                const words = JSON.stringify(question);
                const kind = Object.entries(state.planted).find(([address]) =>
                  words.includes(address)
                )?.[1];
                return {
                  id: question.id,
                  value: kind ?? "person_writing",
                  probability: 0.95,
                };
              }),
              usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
            });
          },
        },
      },
    }),
}));
vi.mock("@agent/lib/messaging/taint", () => ({
  noteConnectorRead: () => Promise.resolve(),
  noteIfSmuggled: () => undefined,
}));
vi.mock("@agent/lib/pages/zone", () => ({
  pageZoneOf: () => Promise.resolve("UTC"),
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

const own = "pat@ourco.example";
const day = 86_400_000;
const now = Math.floor(Date.now() / 1000) * 1000;
/** Their window: the last three months, from that day's start (UTC is their clock here). */
const windowFrom = Date.parse(
  `${new Date(now - 91 * day).toISOString().slice(0, 10)}T00:00:00Z`
);

interface Message {
  readonly id: string;
  readonly thread: string;
  readonly at: number;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly sent: boolean;
}

const asGmail = (message: Message) => ({
  id: message.id,
  threadId: message.thread,
  labelIds: message.sent ? ["SENT"] : ["INBOX"],
  internalDate: String(message.at),
  snippet: "Planted snippet words",
  payload: {
    headers: [
      { name: "From", value: message.from },
      { name: "To", value: message.to },
      { name: "Subject", value: message.subject },
      { name: "Date", value: new Date(message.at).toUTCString() },
    ],
  },
});

/** A made-up Gmail: listed newest first by `after:` and `before:`, threads read whole. */
function fakeGmail(messages: readonly Message[]) {
  const byId = new Map(messages.map((message) => [message.id, message]));
  return createGoogleMailPort({
    env: {},
    now: () => Date.now(),
    routeFor: () => ({ model: "none" as const }),
    vendorCalls: { inFlight: 8, attempts: 1, firstWaitMs: 0, longestWaitMs: 0 },
    fetch: (input) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString()
      );
      if (url.pathname.includes("/threads/")) {
        const thread = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
        return Promise.resolve(
          Response.json({
            id: thread,
            messages: messages
              .filter((one) => one.thread === thread)
              .toSorted((a, b) => a.at - b.at)
              .map(asGmail),
          })
        );
      }
      if (url.pathname.endsWith("/messages")) {
        const q = url.searchParams.get("q") ?? "";
        const most = Number(url.searchParams.get("maxResults") ?? "100");
        const sent = /(?:^|\s)in:sent\b/u.test(q);
        const bound = (word: string) => {
          const value = new RegExp(String.raw`${word}:(\d+)`, "u").exec(q)?.[1];
          return value === undefined ? undefined : Number(value) * 1000;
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
      const found = byId.get(id);
      return Promise.resolve(
        found === undefined
          ? new Response("gone", { status: 404 })
          : Response.json(asGmail(found))
      );
    },
  });
}

let counter = 0;
function mail(input: Omit<Message, "id">): Message {
  counter += 1;
  return { ...input, id: `m${String(counter)}` };
}

/**
 * The live shape: 80 programs writing through the whole window (1,280 messages, no list or machine
 * headers, role addresses), 12 people who wrote once eight to twelve days ago and were never
 * written to, 10 people they wrote to last a month ago in conversations that began before the
 * window and who never answered, and 15 still in touch, newest last week. About 1,400 that came in.
 */
function liveMailbox() {
  const messages: Message[] = [];
  const programs: string[] = [];
  for (let at = 0; at < 80; at += 1) {
    const address = `hello@brand${String(at)}.example`;
    programs.push(address);
    for (let one = 0; one < 16; one += 1) {
      messages.push(
        mail({
          thread: `p-${String(at)}-${String(one)}`,
          at: now - ((at * 16 + one) % 89) * day - 3_600_000 * (1 + (at % 20)),
          from: `Brand ${String(at)} <${address}>`,
          to: own,
          subject: `Your weekly picks ${String(one)}`,
          sent: false,
        })
      );
    }
  }
  const firstTime: string[] = [];
  for (let at = 0; at < 12; at += 1) {
    const address = `asha${String(at)}@studio${String(at)}.example`;
    firstTime.push(address);
    messages.push(
      mail({
        thread: `f-${String(at)}`,
        at: now - (8 + (at % 5)) * day - 600_000 * at,
        from: `Asha Rao${String.fromCodePoint(65 + at)} <${address}>`,
        to: own,
        subject: "A question about your talk",
        sent: false,
      })
    );
  }
  const quiet: string[] = [];
  for (let at = 0; at < 10; at += 1) {
    const address = `ravi${String(at)}@client${String(at)}.example`;
    quiet.push(address);
    const thread = `q-${String(at)}`;
    // Began before the window: their mail, then the person's reply, months back.
    messages.push(
      mail({
        thread,
        at: now - (130 + at) * day,
        from: `Ravi Menon${String.fromCodePoint(65 + at)} <${address}>`,
        to: own,
        subject: "Proposal",
        sent: false,
      }),
      mail({
        thread,
        at: now - (128 + at) * day,
        from: `Pat Doe <${own}>`,
        to: address,
        subject: "Re: Proposal",
        sent: true,
      }),
      mail({
        thread,
        at: now - (30 + at) * day,
        from: `Pat Doe <${own}>`,
        to: address,
        subject: "Re: Proposal",
        sent: true,
      })
    );
  }
  for (let at = 0; at < 15; at += 1) {
    const address = `noor${String(at)}@partner${String(at)}.example`;
    for (let one = 0; one < 8; one += 1) {
      const thread = `t-${String(at)}-${String(one)}`;
      const when = now - (3 + one * 10 + at) * day;
      messages.push(
        mail({
          thread,
          at: when,
          from: `Noor Aziz${String.fromCodePoint(65 + at)} <${address}>`,
          to: own,
          subject: "Weekly sync",
          sent: false,
        })
      );
      if (one < 1) {
        messages.push(
          mail({
            thread,
            at: when + 3_600_000,
            from: `Pat Doe <${own}>`,
            to: address,
            subject: "Re: Weekly sync",
            sent: true,
          })
        );
      }
    }
  }
  return { messages, programs, firstTime, quiet };
}

/** A long subject, as a busy office's threads have. */
const long = (at: number) =>
  `Quarterly planning, budget review, hiring plan and the vendor shortlist for the new regional office in the north ${String(at)}`;

/** The read line our code kept for the count. */
function readLineKept() {
  const kept = z
    .object({ read: z.object({ line: z.string() }) })
    .parse(JSON.parse(state.kept[0]?.text ?? "{}"));
  return kept.read.line;
}

/** A read of the live shape through Google's quota, on a clock of the test's own. */
async function readThroughQuota(input: Parameters<typeof records.execute>[0]) {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "Date"],
    now,
  });
  // The call's own time runs on the read's clock too, as it would live.
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    if (ms <= 10_000) return realTimeout(ms);
    const stop = new AbortController();
    setTimeout(() => {
      stop.abort(new DOMException("The call's time is up.", "TimeoutError"));
    }, ms);
    return stop.signal;
  });
  try {
    const started = Date.now();
    const progress = { done: false };
    const pending = Promise.resolve(
      records.execute(input, toolContextFor({ toolName: "tally" }))
    ).finally(() => {
      progress.done = true;
    });
    /* oxlint-disable eslint/no-await-in-loop -- The clock moves only while the read waits. */
    while (!progress.done) await vi.advanceTimersByTimeAsync(1000);
    /* oxlint-enable eslint/no-await-in-loop */
    const result = await pending;
    if (Symbol.asyncIterator in result) throw new Error("A stream came back.");
    return { result, tookMs: Date.now() - started };
  } finally {
    timeout.mockRestore();
    vi.useRealTimers();
  }
}

describe("the quiet count on the live shape (QCN33 to QCN37)", () => {
  beforeEach(() => {
    state.kept = [];
    state.calls = [];
    state.decided = 0;
    state.deadlineAt = undefined;
    state.providers = providersFrom({
      accounts: [
        { provider: "google", status: "active", abilities: ["mail.read"] },
      ],
      microsoftFiles: false,
    });
  });

  it("keeps the second read's time, says the days of the window asked, and chooses the answer's list from the rows, both kinds", async () => {
    const mailbox = liveMailbox();
    state.mail = fakeGmail(mailbox.messages);
    state.planted = Object.fromEntries(
      mailbox.programs.map((address) => [address, "automated_notification"])
    );
    const cameIn = mailbox.messages.filter(
      (one) => !one.sent && one.at >= windowFrom
    ).length;
    expect(cameIn).toBeGreaterThan(1400);
    const { result, tookMs } = await readThroughQuota({
      source: "mail",
      group: "person",
      from: new Date(windowFrom).toISOString().slice(0, 10),
    });
    // Within the count's own time, and the read was cut by Google's quota, as live.
    expect(tookMs).toBeLessThanOrEqual(recordsCaps.callMs + 1000);
    expect(result).toMatchObject({ read: { complete: false, failed: null } });
    // (2) The second read ran: asked, answered, and nothing said as not checked.
    expect(state.decided).toBeGreaterThan(0);
    const text = state.kept[0]?.text ?? "";
    expect(text).toMatch(/"second_read":\{"asked":\d+,"answered":[1-9]/u);
    const line = readLineKept();
    expect(line).not.toContain("could not be checked");
    // The programs went to notices: no row is a program's.
    const lines = recordLinesOf(text).map(({ line: one }) => one);
    expect(lines.some((one) => one.includes("brand"))).toBe(false);
    // (3) The days said are inside the window asked, and only mail inside them is counted.
    const found =
      /(\d+) messages you wrote and (\d+) that came in, (\d+ \w+ \d{4}) to /u.exec(
        line
      );
    expect(found).not.toBeNull();
    const from = Date.parse(`${found?.[3] ?? ""} UTC`);
    expect(from).toBeGreaterThanOrEqual(windowFrom);
    expect(Number(found?.[2])).toBe(
      mailbox.messages.filter((one) => !one.sent && one.at >= from).length
    );
    expect(Number(found?.[1])).toBe(
      mailbox.messages.filter((one) => one.sent && one.at >= from).length
    );
    // (1) The count chose the answer's list: ten rows, those gone quiet of both kinds, each with
    // its own thread to read for a reason.
    const { listed, quiet } = listedRowsOf(text);
    expect(listed).toHaveLength(10);
    // Every row gone quiet, the list's and past it, all of them saying no answer (QCN40).
    expect(listed.every((row) => quiet.includes(row))).toBe(true);
    expect(quiet.length).toBeGreaterThan(listed.length);
    const byRow = new Map(
      recordLinesOf(text).map((row) => [row.row, row] as const)
    );
    const said = listed.map((row) => byRow.get(row)?.line ?? "");
    // Five they wrote to who went quiet, then five who wrote once and have no answer (QCN21).
    expect(
      said.slice(0, 5).every((one) => !/studio\d+\.example/u.test(one))
    ).toBe(true);
    expect(said.slice(5).every((one) => /studio\d+\.example/u.test(one))).toBe(
      true
    );
    expect(said.every((one) => /no answer/u.test(one))).toBe(true);
    expect(listed.every((row) => byRow.get(row)?.thread !== undefined)).toBe(
      true
    );
  }, 60_000);

  // QCN43: a count asked with a split at the window's own first day (how a real worker can read "in
  // the last three months") listed nobody, since no row had nothing since it, while its line counted
  // 42 gone quiet. A split orders the rows; who is listed is who the line counts.
  it("lists who its line counts as gone quiet, with a split at the window's first day too", async () => {
    const mailbox = liveMailbox();
    state.mail = fakeGmail(
      mailbox.messages.filter((one) => !one.from.includes("Brand"))
    );
    state.planted = {};
    const first = new Date(windowFrom).toISOString().slice(0, 10);
    await readThroughQuota({
      source: "mail",
      group: "person",
      from: first,
      split: first,
    });
    const text = state.kept[0]?.text ?? "";
    const line = readLineKept();
    const owed = Number(
      /(\d+) wrote to you and have no answer/u.exec(line)?.[1]
    );
    const unanswered = Number(
      /(\d+) have not answered your last mail/u.exec(line)?.[1]
    );
    const { listed, quiet, counted } = listedRowsOf(text);
    expect(owed + unanswered).toBeGreaterThan(10);
    expect(counted).toBe(owed + unanswered);
    expect(listed).toHaveLength(10);
    expect(listed.every((row) => quiet.includes(row))).toBe(true);
  }, 60_000);

  // The cold check (QCN41): a busy mailbox whose rows' lines are long, so the records item holds
  // fewer rows than the count has. Those gone quiet come after everyone still in touch in the
  // rows' order; every one the count lists must still have its line in the item, or the answer's
  // list loses them without a word.
  it("keeps the line of every row it lists, though the item cannot hold every row", async () => {
    const messages: Message[] = [];
    for (let at = 0; at < 70; at += 1) {
      const address = `colleague${String(at)}@international-partner-holdings-and-ventures-${String(at)}.example`;
      for (let one = 0; one < 3; one += 1) {
        const thread = `b-${String(at)}-${String(one)}`;
        const when = now - (2 + one * 9 + (at % 5)) * day;
        messages.push(
          mail({
            thread,
            at: when,
            from: `Alexandra Montgomery-Fitzwilliam ${String.fromCodePoint(65 + (at % 26), 97 + Math.floor(at / 26))} <${address}>`,
            to: own,
            subject: long(at),
            sent: false,
          }),
          mail({
            thread,
            at: when + 3_600_000,
            from: `Pat Doe <${own}>`,
            to: address,
            subject: `Re: ${long(at)}`,
            sent: true,
          })
        );
      }
    }
    for (let at = 0; at < 6; at += 1) {
      const address = `ravi${String(at)}@client${String(at)}.example`;
      messages.push(
        mail({
          thread: `q-${String(at)}`,
          at: now - (30 + at) * day,
          from: `Pat Doe <${own}>`,
          to: address,
          subject: long(100 + at),
          sent: true,
        })
      );
      messages.push(
        mail({
          thread: `f-${String(at)}`,
          at: now - (9 + at) * day,
          from: `Asha Rao${String.fromCodePoint(65 + at)} <asha${String(at)}@studio${String(at)}.example>`,
          to: own,
          subject: long(200 + at),
          sent: false,
        })
      );
    }
    state.mail = fakeGmail(messages);
    state.planted = {};
    await readThroughQuota({
      source: "mail",
      group: "person",
      from: new Date(windowFrom).toISOString().slice(0, 10),
    });
    const text = state.kept[0]?.text ?? "";
    // The item could not hold every row: the shape this test is for.
    expect(text).toContain("rows_left_off");
    const { listed } = listedRowsOf(text);
    expect(listed.length).toBeGreaterThanOrEqual(10);
    const lined = new Set(recordLinesOf(text).map(({ row }) => row));
    expect(listed.filter((row) => !lined.has(row))).toEqual([]);
  }, 60_000);

  // The cold check (QCN42): the real worker of the lane's live shape counted three times, each an
  // earlier window, and its third count's time ran out before Gmail answered a listing. Nothing was
  // read and nothing failed, yet the answer ended "I couldn't read your Gmail just now. Ask me
  // again a little later": a count stopped by its own time is no account that could not be read.
  it("says nothing of their account where its own time ran out before a day was read, and tells the worker to answer from what it read", async () => {
    // A Gmail that answers only after the count's whole time, and stops when its call is stopped.
    const slow = createGoogleMailPort({
      env: {},
      now: () => Date.now(),
      routeFor: () => ({ model: "none" as const }),
      vendorCalls: {
        inFlight: 8,
        attempts: 1,
        firstWaitMs: 0,
        longestWaitMs: 0,
      },
      fetch: (_input, init) =>
        new Promise<Response>((resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => {
            reject(
              signal.reason instanceof Error
                ? signal.reason
                : new Error("The call was stopped.")
            );
          });
          setTimeout(() => {
            resolve(Response.json({ messages: [] }));
          }, 400_000);
        }),
    });
    state.mail = slow;
    // The job ends soon: the call's own time is a few seconds, after the job's wrap-up.
    const room =
      longCallEndOf(
        { deadlineAt: new Date(now + 600_000), kind: "connector" },
        now,
        Number.MAX_SAFE_INTEGER
      ) - now;
    state.deadlineAt = now + 600_000 - room + 4000;
    const { result } = await readThroughQuota({
      source: "mail",
      group: "person",
      from: new Date(windowFrom).toISOString().slice(0, 10),
    });
    expect(result).toMatchObject({ read: false });
    expect(JSON.stringify(result)).toContain("Answer from what you read.");
    // No read was kept, so no line says their Gmail could not be read.
    expect(state.kept).toEqual([]);
    // With its whole time and still nothing answered, their account is said as unread, as before.
    state.deadlineAt = undefined;
    const whole = await readThroughQuota({
      source: "mail",
      group: "person",
      from: new Date(windowFrom).toISOString().slice(0, 10),
    });
    expect(JSON.stringify(whole.result)).toContain(
      "Their account could not be read just now."
    );
    expect(state.kept).toHaveLength(1);
  }, 60_000);
});
