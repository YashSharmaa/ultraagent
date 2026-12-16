/**
 * A real resolution, through the sweep and its taps, on a fake clock (er-r56, plan round 5, and
 * section 4's scripts 1 and 7). The person asked IndiGo, copying Booking.com, "Does my connection
 * at Delhi need self check-in, and do I recollect bags at immigration?". The escalation's run moved
 * to `errand-escalation.test.ts` with its redesign on provable silence (esc, EX9), where its mail
 * joins the watch through the real `watchSentMail`.
 *
 * The resolution run: IndiGo answers, and the line is the plain answer, three sentences at most,
 * with the next step and whose word it rests on, and [Done, close it]; the close ends every watch of
 * the thread, marks the errand done with one line of our own words, files it on the IndiGo trip,
 * and offers the close-out to Booking.com, sent only on [Send it]. The database and the channel are
 * stand-ins at their boundaries; the close's SQL is `db/tests/errand-close.test.ts`.
 */
import { gistRests } from "@tests/helpers/gist-rests";
import { seedRegistry } from "@tests/helpers/prompts";
import { createHash, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import type { ButtonRows } from "@core/ports/channel";
import { PortError } from "@core/ports/common";
import type { MailMessageSummary, MailReplyHeaders } from "@core/ports/mail";
import { readMonitorKey } from "@core/monitors/keys";
import type { MonitorKey } from "@core/monitors/keys";
import { monitorCopySchema, monitorTargetSchema } from "@core/monitors/model";
import type { ErrandCloseOut } from "@core/monitors/model";
import type { ErrandLook, ErrandWatchTarget } from "@core/monitors/errand";
import type { Monitor } from "@db/services/monitors";
import type { db } from "@db";
import type { ReachRequest } from "@agent/lib/messaging/proactive";
import type { ErrandTap } from "@agent/lib/monitors/errand-resolve";

type Handle = typeof db;
type Labels = Readonly<Record<string, string | number | undefined>>;

interface Mail {
  readonly to: readonly string[];
  readonly subject: string;
  readonly body: string;
}

interface World {
  readonly rows: Monitor[];
  readonly sent: ReachRequest[];
  plane: ControlPlane;
  added: MailMessageSummary[];
  /** Each message's body, by id, as the thread read gives it. */
  readonly bodies: Map<string, string>;
  /** A gist per body marker, as the cheap writer would write it. */
  readonly gists: Map<string, string>;
  /** The kind the decision layer answers per marker in a message's first words. */
  readonly kinds: Map<string, string>;
  /** What the claim question answers per words in a gist. */
  readonly claims: Map<string, string>;
  /** How sure the claim question is, per words in a gist, where not 0.93. */
  readonly claimChance: Map<string, number>;
  /** Every mail sent in their name. */
  readonly mails: Mail[];
  readonly ended: {
    readonly errandId: string;
    readonly resolution?: string | undefined;
  }[];
  readonly filed: { readonly id: string; readonly said: string }[];
  readonly metrics: { readonly name: string; readonly labels: Labels }[];
  /** What happens while their 20 s to take a send back run (er-fix: an answer or a stop lands). */
  duringUndo: (() => Promise<void>) | undefined;
  /** What their mailbox's send fails with, where it fails (ONP10). */
  mailFails?: Error | undefined;
  /**
   * The third-party framing, where a test sets it (er-ship, EI2): the introduction a recipient told
   * nothing before gets, the market's output label, and who has been told. Unset, the words go bare.
   */
  framing:
    | {
        readonly introduction: string;
        label?: string | undefined;
        readonly told: Set<string>;
      }
    | undefined;
}

const world = vi.hoisted((): World => ({
  rows: [],
  sent: [],
  // SAFETY: replaced in beforeEach with the real file's plane, before any sweep reads it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- vi.hoisted runs before imports.
  plane: undefined as never,
  added: [],
  bodies: new Map(),
  gists: new Map(),
  kinds: new Map(),
  claims: new Map(),
  claimChance: new Map(),
  mails: [],
  ended: [],
  filed: [],
  metrics: [],
  duringUndo: undefined,
  framing: undefined,
}));

const helpers = vi.hoisted(() => ({
  errandOf: (row: Monitor) =>
    row.target.kind === "reply" && row.target.errand !== undefined
      ? { ...row.target, errand: row.target.errand }
      : undefined,
  live: (row: Monitor | undefined) =>
    row !== undefined && (row.status === "active" || row.status === "paused"),
}));

/** The content screen a look hands its read to, which this stand-in never reads. */
interface ScreenStandIn {
  readonly screen?: undefined;
}

/** The mailbox calls an errand watch and its taps make, as the stand-in connection hands them over. */
interface MailStandIn {
  readonly mail: object;
}

// The pause gate every background claim reads first (SAF42), at its own boundary: never paused
// here. It is read on real SQL, paused and unreadable, in tests/rights/pause.test.ts.
vi.mock("@agent/lib/rights/may-run", () => ({
  mayRunFor: () => Promise.resolve({ runs: true }),
  mayRunIn: () => Promise.resolve({ runs: true }),
}));
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/monitors", async () => {
  const errandCore = await import("@core/monitors/errand");
  const { monitorStateSchema, monitorTargetSchema: targets } =
    await import("@core/monitors/model");
  const { errandOf, live } = helpers;
  return {
    mergeErrandWatchLook: (
      _db: Handle,
      input: { readonly id: string; readonly look: ErrandLook }
    ) => {
      const row = world.rows.find((each) => each.id === input.id);
      const errand = row && errandOf(row);
      if (!row || !errand || !live(row)) return Promise.resolve(undefined);
      row.state = monitorStateSchema.parse(
        errandCore.mergeErrandLook(row.state, input.look, errand)
      );
      row.hits += Object.keys(input.look.told ?? {}).length;
      return Promise.resolve(row);
    },
    monitorById: (_db: Handle, id: string) =>
      Promise.resolve(world.rows.find((row) => row.id === id)),
    endErrandAtLimit: () => Promise.resolve(undefined),
    errandChaseKeyOf: (id: string, at: number) =>
      `errand-chase:${id}:${String(at)}`,
    endParkedPastExpiry: () => Promise.resolve(0),
    claimDueMonitors: (_db: Handle, input: { readonly now: number }) => {
      const due = world.rows.filter(
        (row) =>
          row.status === "active" &&
          row.nextCheckAt.getTime() <= input.now &&
          row.leaseToken === null
      );
      const token = randomUUID();
      for (const row of due) row.leaseToken = token;
      return Promise.resolve(due.map((row) => ({ row, monitor: row, token })));
    },
    finishMonitorCheck: (
      _db: Handle,
      input: {
        readonly id: string;
        readonly token: string;
        readonly nextCheckAt: number;
      }
    ) => {
      const row = world.rows.find((each) => each.id === input.id);
      if (!row || row.leaseToken !== input.token) return Promise.resolve(false);
      row.leaseToken = null;
      row.nextCheckAt = new Date(input.nextCheckAt);
      return Promise.resolve(true);
    },
    monitorStatusOf: (_db: Handle, id: string) =>
      Promise.resolve(world.rows.find((row) => row.id === id)?.status),
    renewMonitorLeases: (_db: Handle, input: { readonly token: string }) =>
      Promise.resolve(
        new Set(
          world.rows
            .filter((row) => row.leaseToken === input.token)
            .map((row) => row.id)
        )
      ),
    // The close, as `db/tests/errand-close.test.ts` holds it on real SQL: every live errand watch
    // of the thread done, its log purged, its question gone, the close-out kept on the one tapped.
    closeErrandWatches: (
      _db: Handle,
      input: {
        readonly id: string;
        readonly closeOutOf?: (locked: Monitor) => ErrandCloseOut | undefined;
      }
    ) => {
      const main = world.rows.find((each) => each.id === input.id);
      const errand = main && errandOf(main);
      if (!main || !errand || !live(main)) return Promise.resolve(undefined);
      // The row as the lock reads it, before the close writes it (er-esc, EG5).
      const locked: Monitor = structuredClone(main);
      const closeOut = input.closeOutOf?.(locked);
      const siblings = world.rows.filter((row) => {
        const own = errandOf(row);
        return (
          row.id !== main.id &&
          live(row) &&
          own !== undefined &&
          own.threadId === errand.threadId
        );
      });
      for (const row of [main, ...siblings]) {
        const own = errandOf(row);
        if (own === undefined) continue;
        const { question: _question, ...record } = own.errand;
        row.status = "done";
        row.state = errandCore.endedErrandState(row.state);
        row.target = targets.parse({
          ...own,
          escalation: undefined,
          errand: record,
          closeOut: row.id === main.id ? closeOut : undefined,
        });
      }
      return Promise.resolve({ closed: main, siblings, locked });
    },
    // As `db/services/monitors.ts` writes it (er-ship, EI2): the text shown and its time, on a
    // close-out not sent and not held by a [Send it].
    showErrandCloseOut: (
      _db: Handle,
      input: {
        readonly id: string;
        readonly now: number;
        readonly body: string;
      }
    ) => {
      const row = world.rows.find((each) => each.id === input.id);
      const target = row?.target;
      if (row?.status !== "done" || target?.kind !== "reply") {
        return Promise.resolve(undefined);
      }
      const closeOut = target.closeOut;
      if (
        closeOut === undefined ||
        closeOut.sentAt !== undefined ||
        closeOut.sendClaim !== undefined
      ) {
        return Promise.resolve(undefined);
      }
      row.target = {
        ...target,
        closeOut: { ...closeOut, shown: { body: input.body, at: input.now } },
      };
      return Promise.resolve(row);
    },
    claimErrandCloseOut: (
      _db: Handle,
      input: {
        readonly id: string;
        readonly now: number;
        readonly shownAt: number;
        readonly settle?: { readonly sent: boolean };
      }
    ) => {
      const row = world.rows.find((each) => each.id === input.id);
      const target = row?.target;
      if (row?.status !== "done" || target?.kind !== "reply") {
        return Promise.resolve(undefined);
      }
      const closeOut = target.closeOut;
      if (closeOut === undefined) return Promise.resolve(undefined);
      if (input.settle === undefined) {
        if (
          closeOut.shown?.at !== input.shownAt ||
          closeOut.sentAt !== undefined ||
          closeOut.sendClaim !== undefined
        ) {
          return Promise.resolve(undefined);
        }
        row.target = {
          ...target,
          closeOut: { ...closeOut, sendClaim: { at: input.now } },
        };
        return Promise.resolve(row);
      }
      row.target = {
        ...target,
        closeOut: {
          ...closeOut,
          sentAt: input.settle.sent ? input.now : undefined,
          sendClaim: undefined,
        },
      };
      return Promise.resolve(row);
    },
  };
});
vi.mock("@agent/lib/errands/chain-events", () => ({
  chainTakesHit: () => Promise.resolve(false),
  chainSeesErrandWatch: () => Promise.resolve(),
}));
vi.mock("@db/services/proactive", () => ({
  readConversationForProactive: () =>
    Promise.resolve({
      channel: "telegram",
      externalId: "8100",
      timezone: "Asia/Kolkata",
      timezoneSource: "stated",
      timezoneUntil: null,
      country: "IN",
      phoneE164: null,
    }),
}));
vi.mock("@db/services/living", () => ({
  readLiving: () => Promise.resolve(undefined),
}));
vi.mock("@db/services/request-windows", () => ({
  takeRequestSlot: () => Promise.resolve(true),
}));
vi.mock("@db/services/user-profile", () => ({
  readUserProfile: () => Promise.resolve({ firstName: "Dhruv" }),
}));
vi.mock("@db/services/errands", () => ({
  errandOfSource: (_db: Handle, input: { readonly sourceId: string }) =>
    Promise.resolve({ id: `errand-${input.sourceId}`, handle: 4 }),
  markErrandEnded: (
    _db: Handle,
    input: { readonly errandId: string; readonly resolution?: string }
  ) => {
    world.ended.push({
      errandId: input.errandId,
      resolution: input.resolution,
    });
    return Promise.resolve({ id: input.errandId });
  },
  createErrand: () => Promise.resolve(undefined),
}));
vi.mock("@db/services/trips", () => ({
  tripsOfUser: () =>
    Promise.resolve([
      {
        id: "trip-sydney",
        startsAt: new Date(Date.parse("2026-12-02T00:30:00Z")),
        endsAt: new Date(Date.parse("2026-12-03T10:00:00Z")),
        legs: [
          {
            carrier: "6E",
            number: "1001",
            from: "BLR",
            to: "DEL",
            departs: "2026-12-02T06:00",
          },
        ],
      },
    ]),
  fileTripAnswer: (
    _db: Handle,
    input: { readonly id: string; readonly said: string }
  ) => {
    world.filed.push({ id: input.id, said: input.said });
    return Promise.resolve(true);
  },
}));
vi.mock("@agent/lib/work/briefs", () => ({
  styleNoteFor: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  mayWorkFor: () => Promise.resolve({ action: "send" }),
  reachPerson: (request: ReachRequest) => {
    world.sent.push(request);
    return Promise.resolve({ outcome: "sent" });
  },
}));
vi.mock("@agent/lib/messaging/subject", () => ({
  subjectHash: (channel: string, id: string) =>
    createHash("sha256").update(`${channel}:${id}`).digest("hex").slice(0, 32),
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  traceMetric: (name: string, _value: number, labels: Labels) => {
    world.metrics.push({ name, labels });
  },
  auditLater: () => undefined,
  newTraceId: () => "trace-1",
}));
vi.mock("@agent/lib/messaging/screen", async () => ({
  // The background reads a gist's line question screens its words with (fd-close): nothing held.
  ...(await import("@tests/helpers/background-screen")).backgroundScreen({
    held: () => false,
  }),
  readThroughScreen: (
    _screen: ScreenStandIn,
    input: { readonly text: string }
  ) =>
    Promise.resolve({
      read: { text: input.text, status: "clean", note: undefined },
      outcome: undefined,
    }),
}));
// Their terms: nothing here is kept out (round 3's own tests hold the keep-out).
vi.mock("@agent/lib/messaging/keep-out", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  keptOutOfDraft: () => Promise.resolve(false),
}));
vi.mock("@agent/lib/messaging/third-party", () => ({
  // As `asThirdPartyMessage` frames it, where a test sets the framing: the introduction once per
  // recipient told nothing before, the label on every message, and the recipients told on delivery.
  asThirdPartyMessage: (input: {
    readonly body: string;
    readonly recipients: readonly string[];
  }) => {
    const framing = world.framing;
    if (framing === undefined) {
      return Promise.resolve({
        body: input.body,
        delivered: () => Promise.resolve(),
      });
    }
    const first = input.recipients.some(
      (recipient) => !framing.told.has(recipient)
    );
    return Promise.resolve({
      body: [
        first ? framing.introduction : undefined,
        framing.label,
        input.body,
      ]
        .filter((part) => part !== undefined)
        .join("\n\n"),
      delivered: () => {
        for (const recipient of input.recipients) framing.told.add(recipient);
        return Promise.resolve();
      },
    });
  },
}));
vi.mock("@agent/lib/audit/sends", () => ({
  sendOnRecord: <T>(input: { readonly send: () => Promise<T> }) => input.send(),
}));
// Their 20 s to take it back pass with no [Undo], and whatever a test lands in them first.
vi.mock("@agent/lib/messaging/undo", () => ({
  withUndoIn: async <T>(input: { readonly send: () => Promise<T> }) => {
    await world.duringUndo?.();
    return { sent: true, result: await input.send() };
  },
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The real registry on its deployed seeds: questions are worded as production words them.
    get prompts() {
      return seedRegistry;
    },
    source: { effective: () => Promise.resolve({ plane: world.plane }) },
    stackFor: () => ({
      contentScreen: {},
      channel: {
        capabilities: () => Promise.reject(new Error("no channel here")),
      },
      llm: {
        decide: (request: {
          readonly questions: readonly { readonly id: string }[];
          readonly input: readonly {
            readonly content: readonly { readonly text: string }[];
          }[];
        }) => {
          // A gist's line question, a careful reader's yes (fd-close, `gistRests`).
          const rests = gistRests(request);
          if (rests !== undefined) return rests;
          const id = request.questions[0]?.id ?? "";
          const text = request.input[0]?.content[0]?.text ?? "";
          const table = id === "errand_claim" ? world.claims : world.kinds;
          const [marker, value] =
            [...table.entries()].find(([each]) => text.includes(each)) ?? [];
          const probability =
            id === "errand_claim" && marker !== undefined
              ? (world.claimChance.get(marker) ?? 0.93)
              : 0.93;
          return value === undefined
            ? Promise.reject(new Error("decisions down"))
            : Promise.resolve({
                answers: [{ id, value, probability }],
                usage: {
                  inputTokens: 1,
                  cachedInputTokens: 0,
                  outputTokens: 1,
                },
              });
        },
        complete: (request: {
          readonly messages: readonly {
            readonly content: readonly { readonly text: string }[];
          }[];
        }) => {
          const text = request.messages.at(-1)?.content[0]?.text ?? "";
          const gist = [...world.gists.entries()].find(([marker]) =>
            text.includes(marker)
          )?.[1];
          return Promise.resolve({
            text:
              gist ??
              "Hello, following up on my email below. Could you let me know?",
          });
        },
      },
    }),
  },
}));
vi.mock("@agent/lib/google-workspace/client", () => {
  const onAccount = <T>(input: {
    readonly execute: (
      stack: MailStandIn,
      access: { readonly accessToken: string },
      ctl: Record<string, never>
    ) => Promise<T>;
  }) =>
    input.execute(
      {
        mail: {
          messagesAddedSince: () => {
            const messages = world.added;
            world.added = [];
            return Promise.resolve({ messages, historyId: "1200" });
          },
          search: () => Promise.resolve(Object.assign([], { more: false })),
          mailboxCounter: () => Promise.resolve("1200"),
          readThread: (request: { readonly threadId: string }) =>
            Promise.resolve({
              id: request.threadId,
              messages: [...world.bodies.entries()].map(([id, body]) => ({
                id,
                threadId: request.threadId,
                body,
              })),
            }),
          send: (request: { readonly mail: Mail }) => {
            if (world.mailFails !== undefined) {
              return Promise.reject(world.mailFails);
            }
            world.mails.push({
              to: request.mail.to,
              subject: request.mail.subject,
              body: request.mail.body,
            });
            return Promise.resolve({
              id: `sent-${String(world.mails.length)}`,
              threadId: "thread-ours",
            });
          },
        },
      },
      { accessToken: "t" },
      {}
    );
  return {
    onGoogleAccount: onAccount,
    onConnectedAccount: onAccount,
    lapsedProviderOf: () => undefined,
  };
});

const { checkMonitors } = await import("@agent/lib/monitors/sweep");
const { closeErrandTap, sendCloseOutTap, sortedTap } =
  await import("@agent/lib/monitors/errand-resolve");

const minute = 60_000;
const hour = 60 * minute;
// Tuesday 24 November 2026, 01:00 UTC: 06:30 in Bengaluru.
const sent = Date.parse("2026-11-24T01:00:00Z");
const ours = "<CAErrand-airline-01@mail.gmail.com>";
const question =
  "Does my connection at Delhi need self check-in, and do I recollect bags at immigration?";
const copy = monitorCopySchema.parse({});

function errandWatch(asked: string = question): Monitor {
  const target = monitorTargetSchema.parse({
    kind: "reply",
    from: "customer.relations@goindigo.in",
    threadId: "thread-ours",
    mailbox: "google",
    chase: {
      at: sent + 3 * 24 * hour,
      to: "customer.relations@goindigo.in",
      subject: "Connection at Delhi: self check-in and bags at immigration",
      inReplyTo: ours,
      sentAt: sent,
    },
    errand: {
      ours: [ours],
      parties: [
        { address: "customer.relations@goindigo.in", role: "to" },
        { address: "support@booking.com", role: "cc" },
      ],
      subject: "Connection at Delhi: self check-in and bags at immigration",
      sentAt: sent,
      question: asked,
    },
  });
  const row: Monitor = {
    id: randomUUID(),
    workspaceId: "w1",
    createdByUserId: "better-auth:user-1",
    // The founders' market, where watches run; the escalation's ladder is IndiGo's (India's).
    market: "au",
    conversationChannel: "telegram",
    conversationId: "conversation-1",
    kind: "reply",
    label: "Replies: Connection at Delhi",
    target,
    state: { reply: { since: sent, seen: [], errand: { historyId: "1000" } } },
    host: null,
    everyMinutes: 15,
    fasterAgreed: true,
    atNight: false,
    afterHit: "keep",
    offer: "none",
    status: "active",
    nextCheckAt: new Date(sent),
    lastCheckedAt: null,
    lastHitAt: null,
    hits: 0,
    failures: 0,
    expiresAt: new Date(sent + 30 * 24 * hour),
    leaseToken: null,
    leaseUntil: null,
    createdAt: new Date(sent),
    updatedAt: new Date(sent),
  };
  world.rows.push(row);
  return row;
}

function headers(input: Partial<MailReplyHeaders>): MailReplyHeaders {
  return {
    autoSubmitted: undefined,
    autoReply: undefined,
    precedence: undefined,
    inReplyTo: undefined,
    references: undefined,
    authenticationResults: undefined,
    failedRecipients: undefined,
    cc: undefined,
    listUnsubscribe: undefined,
    listId: undefined,
    ...input,
  };
}

function arrived(
  input: Partial<MailMessageSummary> & {
    readonly id: string;
    readonly at: number;
  }
): MailMessageSummary {
  return {
    threadId: `thread-${input.id}`,
    from: undefined,
    to: "me@example.com",
    subject: undefined,
    date: new Date(input.at).toUTCString(),
    messageId: `<${input.id}@x.example>`,
    snippet: "",
    labels: ["INBOX"],
    receivedAt: input.at,
    ...input,
  };
}

function humanReply(id: string, at: number, marker: string) {
  world.bodies.set(id, `${marker} Hello Dhruv, thank you for writing.`);
  return arrived({
    id,
    threadId: "thread-ack",
    at,
    from: '"Priya S" <priya.s@goindigo.in>',
    subject: "Re: [#4821] Connection at Delhi",
    snippet: `${marker} Hello, thank you for writing.`,
    replyHeaders: headers({ inReplyTo: ours, references: ours }),
  });
}

function targetOf(row: Monitor): ErrandWatchTarget {
  if (row.target.kind !== "reply" || row.target.errand === undefined) {
    throw new Error("Not an errand watch.");
  }
  return { ...row.target, errand: row.target.errand };
}

async function lookAt(row: Monitor, now: number) {
  row.nextCheckAt = new Date(now);
  await checkMonitors(now);
}

/** A tap of theirs on one of the watch's lines, and everything said back. */
function tapOn(row: Monitor, now: number, key?: MonitorKey) {
  const said: {
    readonly text: string;
    readonly buttons: ButtonRows | undefined;
  }[] = [];
  const tap: ErrandTap = {
    monitor: row,
    key,
    subject: "subject-1",
    zone: "Asia/Kolkata",
    copy,
    now,
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "8100" },
    market: "au",
    say: (text, buttons) => {
      said.push({ text, buttons });
      return Promise.resolve();
    },
  };
  return { tap, said };
}

function keysOf(request: ReachRequest | undefined) {
  return (request?.buttons ?? []).flat().map((button) => button.value);
}

/** The [Send it] a close-out was shown with, read back as the tap reads it (er-ship, EI2). */
function closeOutSendOf(
  said: { readonly buttons: ButtonRows | undefined } | undefined
) {
  const key = (said?.buttons ?? [])
    .flat()
    .map((button) => readMonitorKey(button.value))
    .find((each) => each?.action.kind === "send_close_out");
  if (key === undefined)
    throw new Error("expected a [Send it] under the close-out");
  return key;
}

function sentencesOf(text: string) {
  return text.split(/(?<=[.!?])\s+(?=[A-Z"])/u).filter((part) => part !== "");
}

beforeEach(() => {
  world.rows.length = 0;
  world.sent.length = 0;
  world.plane = controlPlane;
  world.added = [];
  world.bodies.clear();
  world.gists.clear();
  world.kinds.clear();
  world.claims.clear();
  world.claimChance.clear();
  world.mails.length = 0;
  world.ended.length = 0;
  world.filed.length = 0;
  world.metrics.length = 0;
  world.duringUndo = undefined;
  world.mailFails = undefined;
  world.framing = undefined;
  world.kinds.set("INDIGOACK", "acknowledged");
  world.kinds.set("NONANSWER", "answer");
  world.kinds.set("ANSWER", "answer");
  world.kinds.set("DECLINED", "declined");
  world.gists.set(
    "NONANSWER",
    "They are checking with the airport team and will reply soon."
  );
  world.gists.set(
    "ANSWER",
    "Bags checked through are not collected at Delhi; follow the transfer signs."
  );
  world.gists.set("DECLINED", "They can't help with this at the airline.");
  world.claims.set("checking with the airport team", "unclear");
  world.claims.set("not collected", "no");
});

// Earned escalation's runs moved to `errand-escalation.test.ts` (esc, EX9): replaced there, never
// loosened, on the redesign's rule. "Planted: an unsure reading" kept its resolution half below.
describe("an unsure reading is told by its own line (er-esc, EG2)", () => {
  it("carries no stance where the claim question was unsure", async () => {
    const row = errandWatch();
    world.kinds.set("HEDGED", "answer");
    world.gists.set("HEDGED", "Bags may go through to Sydney on some tickets.");
    world.claims.set("may go through", "no");
    world.claimChance.set("may go through", 0.4);
    world.added = [humanReply("hedged", sent + 31 * hour, "HEDGED")];
    await lookAt(row, sent + 31 * hour + minute);
    const hedged = Object.values(row.state.reply?.errand?.readings ?? {}).find(
      ({ gist }) => gist?.includes("may go through") === true
    );
    expect(hedged?.claim).toBe("unsure");
    expect(keysOf(world.sent.at(-1))).not.toContain(
      `m:${row.id.slice(0, 8)}:g`
    );
    // Never said as an answer either: the reply's own line, no stance.
    expect(world.sent.at(-1)?.text).toContain("may go through to Sydney");
    expect(world.sent.at(-1)?.text).not.toMatch(/says (?:no|yes|it depends)/u);
    expect(world.mails).toHaveLength(0);
  });
});

describe("a real resolution (plan round 5's measure)", () => {
  // Replaced (er-fix, the cold check's two-part question): this test asserted the plain answer
  // "Priya S says no" and the resolution line `"<question>": Priya S said no, 25 Nov.` for a question
  // in two parts (self check-in, and bags) whose reply covered only the bags. That line told them
  // "no" to self check-in. Now the line carries what she said and no stance; the single-part
  // question below keeps the stance, asserted as strictly as before.
  it("says the plain answer in three sentences with what she said and the next step, then closes on Done with no watch running and her words on the trip", async () => {
    const row = errandWatch();
    const sibling = errandWatch();
    world.added = [humanReply("answer-1", sent + 30 * hour, "ANSWER")];
    await lookAt(row, sent + 30 * hour + minute);
    const line = world.sent.find(({ key }) => key.startsWith("errand:"));
    const text = line?.text ?? "";
    expect(sentencesOf(text).length).toBeLessThanOrEqual(3);
    expect(text).toContain(
      'Priya S says: "Bags checked through are not collected at Delhi; follow the transfer signs"'
    );
    // No yes or no to a question in two parts, of a reply that covered one.
    expect(text).not.toMatch(/says (?:no|yes|it depends)/u);
    expect(text).toContain("Tap Done to close it");
    expect(text).toContain("On Priya S's word, 25 Nov");
    expect(keysOf(line)).toContain(`m:${row.id.slice(0, 8)}:c`);

    const closing = tapOn(row, sent + 31 * hour);
    await closeErrandTap(closing.tap);
    // No watch of the errand left running after the close.
    expect(world.rows.filter(({ status }) => status === "active")).toEqual([]);
    expect(sibling.status).toBe("done");
    expect(row.state.reply?.errand).toBeUndefined();
    expect(targetOf(row).errand.question).toBeUndefined();
    const resolution = `"${question}": Priya S said: "Bags checked through are not collected at Delhi; follow the transfer signs", 25 Nov.`;
    expect(world.ended).toContainEqual({
      errandId: `errand-${row.id}`,
      resolution,
    });
    expect(world.filed).toEqual([{ id: "trip-sydney", said: resolution }]);
    expect(closing.said[0]?.text).toBe(
      `Closed #4. ${resolution} I've stopped watching for replies.`
    );
    expect(JSON.stringify(closing.said[0]?.buttons)).toContain(
      `m:${row.id.slice(0, 8)}:k`
    );
    // The close-out is drafted on a tap and sent only on [Send it], once.
    // Replaced (er-ship, EI2 and EI4): this tapped [Send it] with no key, and asserted "Priya S
    // answered on 25 Nov" for the question in two parts her reply covered one part of. A [Send it]
    // now names the text it was shown under, and the close-out says what she said, never
    // "answered"; the once-only send is asserted as before.
    const asking = tapOn(row, sent + 32 * hour);
    await sortedTap(asking.tap);
    expect(asking.said[0]?.text).toContain(
      "This would go to support@booking.com"
    );
    expect(world.mails).toHaveLength(0);
    const sendIt = closeOutSendOf(asking.said[0]);
    await sendCloseOutTap(tapOn(row, sent + 33 * hour, sendIt).tap);
    await sendCloseOutTap(tapOn(row, sent + 34 * hour, sendIt).tap);
    expect(world.mails).toHaveLength(1);
    expect(world.mails[0]?.to).toEqual(["support@booking.com"]);
    expect(world.mails[0]?.body).toContain(
      'This is now sorted: Priya S replied on 25 Nov: "Bags checked through are not collected at Delhi; follow the transfer signs"'
    );
    expect(world.mails[0]?.body).not.toContain("answered");
    // A second Done finds it closed.
    const twice = tapOn(row, sent + 35 * hour);
    await closeErrandTap(twice.tap);
    expect(twice.said[0]?.text).toBe(copy.errandCloseGone);
  });

  it("keeps the stance for a question that asks one thing, beside what she said", async () => {
    const single = "Do I recollect my bags at immigration in Delhi?";
    const row = errandWatch(single);
    world.added = [humanReply("answer-1", sent + 30 * hour, "ANSWER")];
    await lookAt(row, sent + 30 * hour + minute);
    const text =
      world.sent.find(({ key }) => key.startsWith("errand:"))?.text ?? "";
    expect(text).toContain(
      'Priya S says no: "Bags checked through are not collected at Delhi; follow the transfer signs"'
    );
    expect(text).toContain("ask me to get it from Priya S in writing");
    const closing = tapOn(row, sent + 31 * hour);
    await closeErrandTap(closing.tap);
    const resolution = `"${single}": Priya S said no: "Bags checked through are not collected at Delhi; follow the transfer signs", 25 Nov.`;
    expect(world.ended).toContainEqual({
      errandId: `errand-${row.id}`,
      resolution,
    });
    expect(world.filed).toEqual([{ id: "trip-sydney", said: resolution }]);
  });

  // Replaced (er-final, EK1): this asserted the answer says "it matches my earlier reading from
  // newdelhiairport.in" where the provisional reading's `toldAt` was set. `toldAt` is set when the
  // send's tool returns, not when a reply carried the reading, so whether they saw it cannot be
  // proven: the plain answer never compares a reply with it now, shown or not.
  it("never speaks of an earlier reading, whether or not it is marked shown (er-final, EK1)", async () => {
    const single = "Do I recollect my bags at immigration in Delhi?";
    const held = {
      text: "Bags checked through are not collected at Delhi",
      url: "https://www.newdelhiairport.in/transfer",
      site: "newdelhiairport.in",
      stance: "no" as const,
      at: sent + minute,
    };
    const answered = async (toldAt: number | undefined) => {
      world.sent.length = 0;
      world.metrics.length = 0;
      const row = errandWatch(single);
      row.state = {
        reply: {
          since: sent,
          seen: [],
          errand: { historyId: "1000", provisional: { ...held, toldAt } },
        },
      };
      world.added = [humanReply("answer-1", sent + 30 * hour, "ANSWER")];
      await lookAt(row, sent + 30 * hour + minute);
      return (
        world.sent.find(({ key }) => key.startsWith("errand:"))?.text ?? ""
      );
    };
    // Kept on the watch, marked shown or not: the answer says what she said, whose word and when,
    // and nothing of an earlier reading. Its match is still counted, a measure never said.
    for (const toldAt of [undefined, sent + 2 * minute]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two runs, one after another, on one world.
      const text = await answered(toldAt);
      expect(text).toContain(
        'Priya S says no: "Bags checked through are not collected at Delhi; follow the transfer signs"'
      );
      expect(text).toContain("On Priya S's word, 25 Nov.");
      expect(text).not.toContain("earlier reading");
      expect(text).not.toContain("newdelhiairport.in");
      expect(
        world.metrics.filter(
          ({ name }) => name === "errand.provisional_matched"
        )
      ).toEqual([
        { name: "errand.provisional_matched", labels: { market: "au" } },
      ]);
    }
  });

  it("says a part answer by what she said, never its stance, and files nothing on the trip", async () => {
    const single = "Do I recollect my bags at immigration in Delhi?";
    world.kinds.set("HALFREPLY", "partial");
    world.gists.set("HALFREPLY", "Bags are checked through to Sydney.");
    world.claims.set("checked through to Sydney", "no");
    const row = errandWatch(single);
    world.added = [humanReply("part-1", sent + 30 * hour, "HALFREPLY")];
    await lookAt(row, sent + 30 * hour + minute);
    const line = world.sent.find(({ key }) => key.startsWith("errand:"));
    const text = line?.text ?? "";
    expect(text).toContain(
      'Priya S says: "Bags are checked through to Sydney"'
    );
    expect(text).not.toMatch(/says (?:no|yes|it depends)/u);
    expect(text).toContain("ask me to get the rest from Priya S");
    const closing = tapOn(row, sent + 31 * hour);
    await closeErrandTap(closing.tap);
    const resolution = `"${single}": Priya S said: "Bags are checked through to Sydney", 25 Nov.`;
    expect(world.ended).toContainEqual({
      errandId: `errand-${row.id}`,
      resolution,
    });
    // Only a whole answer is filed on the trip.
    expect(world.filed).toEqual([]);
    expect(world.metrics.some(({ name }) => name === "errand.trip_filed")).toBe(
      false
    );
  });

  // Replaced too (er-fix): this asserted "Priya S says no but Anna K says yes" for the question in
  // two parts. Each is now said by her own words, with whose word counts kept; the single-part
  // question below asserts the stances as before.
  it("names both by what they said and whose word counts when IndiGo and Booking.com differ, still in three sentences", async () => {
    const row = errandWatch();
    world.added = [humanReply("answer-1", sent + 30 * hour, "ANSWER")];
    await lookAt(row, sent + 30 * hour + minute);
    world.bodies.set(
      "booking-1",
      "BOOKINGSAYS Hello, you must recollect your bags."
    );
    world.kinds.set("BOOKINGSAYS", "answer");
    world.gists.set("BOOKINGSAYS", "You must recollect your bags at Delhi.");
    world.claims.set("must recollect", "yes");
    world.added = [bookingSays()];
    await lookAt(row, sent + 32 * hour + minute);
    const text = world.sent.at(-1)?.text ?? "";
    expect(text).toContain(
      'Priya S says: "Bags checked through are not collected at Delhi; follow the transfer signs", and Anna K says: "You must recollect your bags at Delhi"'
    );
    expect(text).not.toMatch(/says (?:no|yes)/u);
    expect(text).toContain("Priya S's word is the one that counts");
    expect(sentencesOf(text).length).toBeLessThanOrEqual(3);
  });

  it("names both stances and whose word counts where the question asks one thing", async () => {
    const row = errandWatch("Do I recollect my bags at immigration in Delhi?");
    world.added = [humanReply("answer-1", sent + 30 * hour, "ANSWER")];
    await lookAt(row, sent + 30 * hour + minute);
    world.bodies.set(
      "booking-1",
      "BOOKINGSAYS Hello, you must recollect your bags."
    );
    world.kinds.set("BOOKINGSAYS", "answer");
    world.gists.set("BOOKINGSAYS", "You must recollect your bags at Delhi.");
    world.claims.set("must recollect", "yes");
    world.added = [bookingSays()];
    await lookAt(row, sent + 32 * hour + minute);
    const text = world.sent.at(-1)?.text ?? "";
    // Each by her own stance and her own gist (er-words, EH1): this asserted only "Priya S says no
    // but Anna K says yes", which named both and carried neither's words.
    expect(text).toContain(
      'Priya S says no: "Bags checked through are not collected at Delhi; follow the transfer signs", but Anna K says yes: "You must recollect your bags at Delhi"; Priya S\'s word is the one that counts'
    );
    expect(sentencesOf(text).length).toBeLessThanOrEqual(3);
  });

  it("a third party's reply the plain answer would not name is told by its own line, with its own gist (er-words, EH1; P1b)", async () => {
    const single = "Do I recollect my bags at immigration in Delhi?";
    const row = errandWatch(single);
    const target = targetOf(row);
    row.target = monitorTargetSchema.parse({
      ...target,
      errand: {
        ...target.errand,
        parties: [
          ...target.errand.parties,
          { address: "help@makemytrip.com", role: "cc" },
        ],
      },
    });
    world.added = [humanReply("answer-1", sent + 30 * hour, "ANSWER")];
    await lookAt(row, sent + 30 * hour + minute);
    world.bodies.set(
      "booking-1",
      "BOOKINGSAYS Hello, no need to collect them."
    );
    world.kinds.set("BOOKINGSAYS", "answer");
    world.gists.set("BOOKINGSAYS", "No need to collect bags at Delhi.");
    world.claims.set("No need to collect", "no");
    world.added = [bookingSays()];
    await lookAt(row, sent + 32 * hour + minute);
    const agreed = world.sent.at(-1)?.text ?? "";
    expect(agreed).toContain(
      'Priya S says no: "Bags checked through are not collected at Delhi; follow the transfer signs", and Anna K says no: "No need to collect bags at Delhi", so they agree.'
    );
    world.bodies.set("mmt-1", "MMTNO Hello, bags go through.");
    world.kinds.set("MMTNO", "answer");
    world.gists.set("MMTNO", "Your bags are checked through to Sydney.");
    world.claims.set("checked through to Sydney", "no");
    world.added = [
      arrived({
        id: "mmt-1",
        threadId: "thread-ours",
        at: sent + 33 * hour,
        from: '"Ravi M" <ravi.m@makemytrip.com>',
        subject:
          "Re: Connection at Delhi: self check-in and bags at immigration",
        snippet: "MMTNO Hello, bags go through.",
        replyHeaders: headers({ inReplyTo: ours, references: ours }),
      }),
    ];
    await lookAt(row, sent + 33 * hour + minute);
    const third = world.sent.at(-1)?.text ?? "";
    expect(world.sent.at(-1)?.key).not.toBe(world.sent.at(-2)?.key);
    expect(third).toContain("Your bags are checked through to Sydney");
    expect(third).not.toBe(agreed);
  });

  it("planted: a yes then a no from Priya in one look are two distinct lines, the stance only on the newest (er-esc, EG3)", async () => {
    const single = "Do I recollect my bags at immigration in Delhi?";
    const row = errandWatch(single);
    world.kinds.set("YESFIRST", "answer");
    world.gists.set("YESFIRST", "You do need to recollect your bags at Delhi.");
    world.claims.set("need to recollect", "yes");
    world.added = [
      humanReply("answer-yes", sent + 30 * hour, "YESFIRST"),
      humanReply("answer-no", sent + 30 * hour + 10 * minute, "ANSWER"),
    ];
    await lookAt(row, sent + 30 * hour + 20 * minute);
    const lines = world.sent.filter(({ key }) => key.startsWith("errand:"));
    expect(lines).toHaveLength(2);
    const [older, newer] = lines.map(({ text }) => text);
    expect(older).not.toBe(newer);
    // The older reply by its own words, no stance and no [Done].
    expect(older).toContain("You do need to recollect your bags at Delhi");
    expect(older).not.toMatch(/says (?:no|yes|it depends)/u);
    expect(older).not.toContain("Bags checked through");
    expect(keysOf(lines[0])).not.toContain(`m:${row.id.slice(0, 8)}:c`);
    // The newest is the plain answer, its stance its own.
    expect(newer).toContain(
      'Priya S says no: "Bags checked through are not collected at Delhi; follow the transfer signs"'
    );
    expect(newer).not.toContain("says yes");
    expect(keysOf(lines[1])).toContain(`m:${row.id.slice(0, 8)}:c`);
  });

  it("closes from the row as the close's lock reads it: a reply that landed after the line it was tapped on counts (er-esc, EG5)", async () => {
    const single = "Do I recollect my bags at immigration in Delhi?";
    const row = errandWatch(single);
    world.added = [humanReply("answer-1", sent + 30 * hour, "ANSWER")];
    await lookAt(row, sent + 30 * hour + minute);
    // The tap carries the row as it stood when the line went.
    const stale: Monitor = structuredClone(row);
    world.kinds.set("YESLATER", "answer");
    world.gists.set("YESLATER", "Sorry, you do need to recollect your bags.");
    world.claims.set("need to recollect", "yes");
    world.added = [humanReply("answer-2", sent + 31 * hour, "YESLATER")];
    await lookAt(row, sent + 31 * hour + minute);
    const closing = tapOn(stale, sent + 32 * hour);
    await closeErrandTap(closing.tap);
    const resolution = `"${single}": Priya S said yes: "Sorry, you do need to recollect your bags", 25 Nov.`;
    expect(world.ended).toContainEqual({
      errandId: `errand-${row.id}`,
      resolution,
    });
    expect(world.filed).toEqual([{ id: "trip-sydney", said: resolution }]);
    expect(closing.said[0]?.text).toContain(resolution);
  });

  it("keeps today's reply line where the errand holds no question of theirs", async () => {
    const row = errandWatch();
    const target = targetOf(row);
    const { question: _question, ...record } = target.errand;
    row.target = monitorTargetSchema.parse({ ...target, errand: record });
    world.added = [humanReply("answer-1", sent + 30 * hour, "ANSWER")];
    await lookAt(row, sent + 30 * hour + minute);
    expect(world.sent.at(-1)?.text).toContain(
      'Priya S answered: "Bags checked through'
    );
    expect(keysOf(world.sent.at(-1))).not.toContain(
      `m:${row.id.slice(0, 8)}:c`
    );
  });
});

/** Booking.com's own reply in the thread, Anna K's. */
function bookingSays() {
  return arrived({
    id: "booking-1",
    threadId: "thread-ours",
    at: sent + 32 * hour,
    from: '"Anna K" <anna.k@booking.com>',
    subject: "Re: Connection at Delhi: self check-in and bags at immigration",
    snippet: "BOOKINGSAYS Hello, you must recollect your bags.",
    replyHeaders: headers({ inReplyTo: ours, references: ours }),
  });
}

describe("EI2: the close-out shows exactly what will be sent (er-ship)", () => {
  const introduction =
    "Hello, this is an AI assistant writing on behalf of Dhruv.";
  const label = "[Sent by an AI assistant]";

  /** Priya answers the one question, they close it, and the close-out is shown. */
  async function shownCloseOut() {
    const single = "Do I recollect my bags at immigration in Delhi?";
    const row = errandWatch(single);
    world.added = [humanReply("answer-1", sent + 30 * hour, "ANSWER")];
    await lookAt(row, sent + 30 * hour + minute);
    await closeErrandTap(tapOn(row, sent + 31 * hour).tap);
    const asking = tapOn(row, sent + 32 * hour);
    await sortedTap(asking.tap);
    return { row, asking };
  }

  it("shows the introduction a first-time recipient gets and the label, and [Send it] sends exactly that text", async () => {
    world.framing = { introduction, label, told: new Set() };
    const { row, asking } = await shownCloseOut();
    const closeOut =
      row.target.kind === "reply" ? row.target.closeOut : undefined;
    const words = closeOut?.words ?? "";
    const body = `${introduction}\n\n${label}\n\n${words}`;
    expect(asking.said[0]?.text).toBe(
      `This would go to support@booking.com:\n\n${body}\n\nTap Send it to send exactly this.`
    );
    expect(closeOut?.shown).toEqual({ body, at: sent + 32 * hour });
    expect(world.mails).toHaveLength(0);
    const sending = tapOn(
      row,
      sent + 33 * hour,
      closeOutSendOf(asking.said[0])
    );
    await sendCloseOutTap(sending.tap);
    expect(world.mails).toEqual([
      {
        to: ["support@booking.com"],
        subject: closeOut?.subject,
        body,
      },
    ]);
    expect(sending.said.at(-1)?.text).toBe("Sent to support@booking.com.");
  });

  it("sends nothing where the text would no longer be what was shown, and says so; shown again, it sends the new text", async () => {
    world.framing = { introduction, label, told: new Set() };
    const { row, asking } = await shownCloseOut();
    const first = closeOutSendOf(asking.said[0]);
    // Booking.com is told who we are by another mail meanwhile: the introduction would not go.
    world.framing.told.add("support@booking.com");
    const sending = tapOn(row, sent + 33 * hour, first);
    await sendCloseOutTap(sending.tap);
    expect(sending.said.at(-1)?.text).toBe(copy.errandCloseOutOutOfDate);
    expect(world.mails).toHaveLength(0);
    // Shown again: the text as it would go now, and only its own [Send it] sends it.
    const again = tapOn(row, sent + 34 * hour);
    await sortedTap(again.tap);
    const words =
      (row.target.kind === "reply" ? row.target.closeOut?.words : "") ?? "";
    const body = `${label}\n\n${words}`;
    expect(again.said[0]?.text).toContain(`:\n\n${body}\n\nTap Send it`);
    const stale = tapOn(row, sent + 35 * hour, first);
    await sendCloseOutTap(stale.tap);
    expect(stale.said.at(-1)?.text).toBe(copy.errandCloseOutOutOfDate);
    expect(world.mails).toHaveLength(0);
    await sendCloseOutTap(
      tapOn(row, sent + 36 * hour, closeOutSendOf(again.said[0])).tap
    );
    expect(world.mails.map(({ body: sentBody }) => sentBody)).toEqual([body]);
  });

  // ONP10: a [Send it] whose answer was lost may have gone. It says so, never "already closed";
  // its hold is let go with the text kept, so only their own next [Send it] sends it. A clear
  // refusal keeps today's line.
  it.each([
    [
      "lost",
      () =>
        new PortError("connector.outcome_unknown", "Lost.", {
          retryable: true,
        }),
      "I couldn't tell whether that went to support@booking.com, so it may have. Check your sent mail first: I won't send it again unless you tap Send it.",
    ],
    [
      "refused",
      () => new PortError("connector.bad_request", "Refused."),
      "That one's already closed.",
    ],
  ] as const)(
    "a close-out whose mail is %s says its own line, and only their next [Send it] sends it",
    async (_how, fails, line) => {
      const { row, asking } = await shownCloseOut();
      const send = closeOutSendOf(asking.said[0]);
      world.mailFails = fails();
      const sending = tapOn(row, sent + 33 * hour, send);
      await sendCloseOutTap(sending.tap);
      expect(world.mails).toHaveLength(0);
      expect(sending.said.at(-1)?.text).toBe(line);
      const closeOut =
        row.target.kind === "reply" ? row.target.closeOut : undefined;
      expect(closeOut?.sendClaim).toBeUndefined();
      expect(closeOut?.sentAt).toBeUndefined();
      world.mailFails = undefined;
      expect(world.mails).toHaveLength(0);
      await sendCloseOutTap(tapOn(row, sent + 34 * hour, send).tap);
      expect(world.mails).toHaveLength(1);
    }
  );

  it("sends nothing on a [Send it] naming no shown text, an earlier build's", async () => {
    const { row } = await shownCloseOut();
    const bare = tapOn(row, sent + 33 * hour, {
      monitor: row.id.slice(0, 8),
      action: { kind: "send_close_out" },
    });
    await sendCloseOutTap(bare.tap);
    expect(bare.said.at(-1)?.text).toBe(copy.errandCloseOutOutOfDate);
    expect(world.mails).toHaveLength(0);
  });
});
