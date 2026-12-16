/**
 * An errand's escalation on provable silence (esc, EX1 to EX12; the design review's, after four
 * cold checks), through the sweep and its taps, on a fake clock. The person asked IndiGo, copying
 * Booking.com, about their connection at Delhi. IndiGo's ticket system acknowledges automatically,
 * its whole text read and saying no more (EX11), and the step's window passes with nothing else in
 * the log: only then, and only from a look whose own read went through, is the nodal officer
 * offered, once, on a line of its own, naming the email the window counts from (EX12). [Escalate]
 * reads the row fresh, looks at their mailbox once more, reads IndiGo's own page for the address,
 * and shows the mail exactly as it will arrive; [Send it] names that mail's digest and, as its 20 s
 * end, reads the row, the mailbox and the framing again and sends the stored bytes or nothing.
 *
 * Each test holds one failure the cold checks found (COLD1, EG1, EG2, EH2, EH3, EH5, EG6, and
 * an outside review's: an offer or a send on a stale log, "I have not had an answer" after a refusal, the
 * same-domain desk, a draft shown again after the facts changed, an introduction added to an
 * approved draft, and the ladder climbing without a window; and the cold check of esc's: an answer
 * below a ticket system's boilerplate read as a receipt, and "since you last wrote" after a
 * chaser), and each failed on the build before it (decisions EX9, EX13). The book is config's own
 * with a made-up window of five working days on every step, so these tests' counts stay their own,
 * except in "the windows as the draft set them" (esc-windows), which runs on config's own book as
 * it ships: the draft's windows, an Australian's Booking.com errand, a portal step lodged on their
 * tap, a step given only on their choice, and the escalation's mail with no AI introduction and
 * their own closing line (ESW1 to ESW14). The escalation's mail joins the watch through the real
 * `watchSentMail`, with only the database and the mailbox stood in at their boundaries.
 */
import { gistRests } from "@tests/helpers/gist-rests";
import { seedRegistry } from "@tests/helpers/prompts";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import type { ControlPlane } from "@core/control-plane/types";
import type { EscalationBook } from "@core/control-plane/escalation";
import type { ButtonRows } from "@core/ports/channel";
import { PortError } from "@core/ports/common";
import type { MailMessageSummary, MailReplyHeaders } from "@core/ports/mail";
import { readMonitorKey } from "@core/monitors/keys";
import type { MonitorKey } from "@core/monitors/keys";
import { monitorTargetSchema } from "@core/monitors/model";
import { afterBusinessDays } from "@core/safety/when-promised";
import type { ErrandLook, ErrandWatchTarget } from "@core/monitors/errand";
import type { Monitor } from "@db/services/monitors";
import type { db } from "@db";
import type { ReachRequest } from "@agent/lib/messaging/proactive";
import type { ErrandTap } from "@agent/lib/monitors/errand-resolve";
import type * as Batch from "@agent/lib/mail-push/batch";
import type { PushedMailbox } from "@agent/lib/mail-push/batch";

type Handle = typeof db;
type Labels = Readonly<Record<string, string | number | undefined>>;

interface Mail {
  readonly to: readonly string[];
  readonly subject: string;
  readonly body: string;
  readonly threadId: string | undefined;
  readonly inReplyTo: string | undefined;
}

interface World {
  readonly rows: Monitor[];
  /** Every line that went, once per key, as the outbound table keeps one row a key. */
  readonly sent: ReachRequest[];
  plane: ControlPlane;
  /** Their mailbox's new mail, as the history read gives it from the watch's counter. */
  readonly mailbox: MailMessageSummary[];
  /** Whether a read comes back whole; false, Gmail said more was waiting. */
  complete: boolean;
  /** How many history reads their mailbox has had (SXR2). */
  historyReads: number;
  /** Their mailbox's push as a watch's poll asks after it (round 7, R7-3); none, not pushed. */
  pushed: PushedMailbox | undefined;
  /** A read that fails, as a lapsed or broken connection does. */
  readFails: boolean;
  /** What their mailbox's send fails with, where it fails (ONP10). */
  mailFails?: Error | undefined;
  readonly bodies: Map<string, string>;
  readonly gists: Map<string, string>;
  readonly kinds: Map<string, string>;
  /** How sure the decision layer is, by question id, where a test says (0.93 otherwise). */
  readonly chances: Map<string, number>;
  readonly mails: Mail[];
  page: string;
  readonly pagesRead: string[];
  readonly metrics: { readonly name: string; readonly labels: Labels }[];
  duringUndo: (() => Promise<void>) | undefined;
  framing:
    | {
        readonly introduction: string;
        label?: string | undefined;
        readonly told: Set<string>;
      }
    | undefined;
  /** Which book the taps and the look read: config's own as it ships, or with made-up windows. */
  book: "windowed" | "config";
  /** Their stated zone and country, as their conversation's row holds them. */
  zone: string;
  country: string;
}

const world = vi.hoisted((): World => ({
  rows: [],
  sent: [],
  // SAFETY: replaced in beforeEach with the real file's plane, before any sweep reads it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- vi.hoisted runs before imports.
  plane: undefined as never,
  mailbox: [],
  complete: true,
  historyReads: 0,
  pushed: undefined,
  readFails: false,
  bodies: new Map(),
  gists: new Map(),
  kinds: new Map(),
  chances: new Map(),
  mails: [],
  page: "",
  pagesRead: [],
  metrics: [],
  duringUndo: undefined,
  framing: undefined,
  book: "windowed",
  zone: "Asia/Kolkata",
  country: "IN",
}));

const helpers = vi.hoisted(() => ({
  errandOf: (row: Monitor) =>
    row.target.kind === "reply" && row.target.errand !== undefined
      ? { ...row.target, errand: row.target.errand }
      : undefined,
  live: (row: Monitor | undefined) =>
    row !== undefined && (row.status === "active" || row.status === "paused"),
}));

/** The mailbox calls an errand watch and its taps make, as the stand-in connection hands them over. */
interface MailStandIn {
  readonly mail: object;
}

interface ScreenStandIn {
  readonly screen?: undefined;
}

// The pause gate every background claim reads first (SAF42), at its own boundary: never paused
// here. It is read on real SQL, paused and unreadable, in tests/rights/pause.test.ts.
vi.mock("@agent/lib/rights/may-run", () => ({
  mayRunFor: () => Promise.resolve({ runs: true }),
  mayRunIn: () => Promise.resolve({ runs: true }),
}));
vi.mock("@db", () => ({ db: {} }));
// Whether their mailbox is pushed and read through, as its watch row says (round 7, R7-3).
vi.mock("@agent/lib/mail-push/batch", async (importOriginal) => ({
  ...(await importOriginal<typeof Batch>()),
  pushedMailboxOf: () => Promise.resolve(world.pushed),
}));
vi.mock("@db/services/monitors", async () => {
  const errandCore = await import("@core/monitors/errand");
  const { monitorStateSchema, monitorTargetSchema: targets } =
    await import("@core/monitors/model");
  const { errandOf, live } = helpers;
  /** A person's write to an errand watch's own target, under its lock while it is live (I3). */
  const change = (
    id: string,
    write: (
      row: Monitor,
      errand: ErrandWatchTarget
    ) => ErrandWatchTarget | undefined
  ) => {
    const row = world.rows.find((each) => each.id === id);
    const errand = row && errandOf(row);
    if (!row || !errand || !live(row)) return Promise.resolve(undefined);
    const next = write(row, errand);
    if (next === undefined) return Promise.resolve(undefined);
    row.target = targets.parse(next);
    return Promise.resolve(row);
  };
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
    errandEscalateKeyOf: (id: string, rung: string, anchor: number) =>
      `errand-escalate:${id}:${rung}:${String(anchor)}`,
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
    // As `db/services/monitors.ts` writes them (its SQL is `db/tests/errand-close.test.ts`): the
    // draft only where the proof holds on the locked row, the claim only for the digest named,
    // `sent` only on the settle of a mail that went, once per digest.
    setErrandEscalationDraft: (
      _db: Handle,
      input: {
        readonly id: string;
        readonly draft: NonNullable<
          NonNullable<ErrandWatchTarget["escalation"]>["draft"]
        >;
        readonly holds: (locked: Monitor) => boolean;
      }
    ) =>
      change(input.id, (row, errand) => {
        const record = errand.escalation;
        if (
          row.status !== "active" ||
          record?.unreadable === true ||
          !input.holds(row)
        ) {
          return undefined;
        }
        const inHand =
          record?.draft?.digest === input.draft.digest
            ? record.draft.claimAt
            : undefined;
        return {
          ...errand,
          escalation: {
            sent: record?.sent ?? [],
            draft: { ...input.draft, claimAt: inHand },
          },
        };
      }),
    claimErrandEscalation: (
      _db: Handle,
      input: {
        readonly id: string;
        readonly digest: string;
        readonly now: number;
        readonly claimMs: number;
        readonly holds: (locked: Monitor) => boolean;
      }
    ) =>
      change(input.id, (row, errand) => {
        const record = errand.escalation;
        const draft = record?.draft;
        if (
          row.status !== "active" ||
          record === undefined ||
          draft === undefined ||
          draft.digest !== input.digest ||
          record.sent.some(({ digest }) => digest === input.digest) ||
          (draft.claimAt !== undefined &&
            input.now - draft.claimAt < input.claimMs) ||
          !input.holds(row)
        ) {
          return undefined;
        }
        return {
          ...errand,
          escalation: { ...record, draft: { ...draft, claimAt: input.now } },
        };
      }),
    settleErrandEscalation: (
      _db: Handle,
      input: {
        readonly id: string;
        readonly digest: string;
        readonly claimedAt: number;
        readonly sent?: { readonly rung: string; readonly at: number };
      }
    ) =>
      change(input.id, (_row, errand) => {
        const record = errand.escalation;
        if (record === undefined) return undefined;
        const draft = record.draft;
        const own = draft?.digest === input.digest;
        if (input.sent === undefined) {
          if (!own || draft.claimAt !== input.claimedAt) return undefined;
          return {
            ...errand,
            escalation: { ...record, draft: { ...draft, claimAt: undefined } },
          };
        }
        const already = record.sent.some(
          ({ digest }) => digest === input.digest
        );
        return {
          ...errand,
          escalation: {
            sent: already
              ? record.sent
              : [...record.sent, { ...input.sent, digest: input.digest }],
            draft: own ? undefined : draft,
          },
        };
      }),
    // A portal step they lodged (esc-windows, ESW6), as the service writes it: under the lock, only
    // where the errand still stands at that step, once per digest.
    lodgeErrandEscalation: (
      _db: Handle,
      input: {
        readonly id: string;
        readonly lodged: {
          readonly rung: string;
          readonly at: number;
          readonly digest: string;
        };
        readonly holds: (locked: Monitor) => boolean;
      }
    ) =>
      change(input.id, (row, errand) => {
        const record = errand.escalation;
        if (
          row.status !== "active" ||
          record?.unreadable === true ||
          record?.sent.some(({ digest }) => digest === input.lodged.digest) ||
          !input.holds(row)
        ) {
          return undefined;
        }
        return {
          ...errand,
          escalation: {
            sent: [...(record?.sent ?? []), input.lodged],
            draft: record?.draft,
          },
        };
      }),
    // A send in the watch's thread joins the live watch (core-build, AE123), as the service does it:
    // the real `errandFollowUp` under the row's lock.
    watchErrandSend: (
      _db: Handle,
      input: {
        readonly fresh: { readonly target: ErrandWatchTarget };
        readonly send: Parameters<typeof errandCore.errandFollowUp>[1];
      }
    ) => {
      const row = world.rows.find((each) => {
        const own = errandOf(each);
        return (
          live(each) &&
          own !== undefined &&
          own.threadId === input.fresh.target.threadId
        );
      });
      const errand = row && errandOf(row);
      if (!row || !errand) return Promise.resolve({ outcome: "none" });
      row.target = targets.parse(errandCore.errandFollowUp(errand, input.send));
      row.status = "active";
      return Promise.resolve({ outcome: "added", monitor: row });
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
      timezone: world.zone,
      timezoneSource: "stated",
      timezoneUntil: null,
      country: world.country,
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
  markErrandEnded: (_db: Handle, input: { readonly errandId: string }) =>
    Promise.resolve({ id: input.errandId }),
  createErrand: () => Promise.resolve(undefined),
}));
vi.mock("@db/services/trips", () => ({
  tripsOfUser: () => Promise.resolve([]),
  fileTripAnswer: () => Promise.resolve(false),
}));
vi.mock("@agent/lib/work/briefs", () => ({
  styleNoteFor: () => Promise.resolve(undefined),
}));
vi.mock("@agent/lib/messaging/proactive", () => ({
  mayWorkFor: () => Promise.resolve({ action: "send" }),
  // One row a key, as the outbound table keeps it: a key that went answers sent, and nothing new.
  reachPerson: (request: ReachRequest) => {
    if (!world.sent.some(({ key }) => key === request.key)) {
      world.sent.push(request);
    }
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
  // recipient told nothing before, unless the caller says not to introduce (an escalation's mail,
  // ESW12), the label on every message, and the recipients told on delivery only where it
  // introduced.
  asThirdPartyMessage: (input: {
    readonly body: string;
    readonly recipients: readonly string[];
    readonly introduce?: boolean | undefined;
  }) => {
    const framing = world.framing;
    if (framing === undefined) {
      return Promise.resolve({
        body: input.body,
        delivered: () => Promise.resolve(),
      });
    }
    const introduces = input.introduce !== false;
    const first =
      introduces &&
      input.recipients.some((recipient) => !framing.told.has(recipient));
    return Promise.resolve({
      body: [
        first ? framing.introduction : undefined,
        framing.label,
        input.body,
      ]
        .filter((part) => part !== undefined)
        .join("\n\n"),
      delivered: () => {
        if (introduces) {
          for (const recipient of input.recipients) {
            framing.told.add(recipient);
          }
        }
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
// Config's own book, each step given a made-up window of five working days, so these tests' counts
// stay their own; or config's own book as it ships (esc-windows), where a test says so.
vi.mock("@config/trips", async (importOriginal) => {
  const actual = await importOriginal<{
    readonly escalationBook: EscalationBook;
  }>();
  const book = actual.escalationBook;
  // A copy of config's ladders, each step given the window: config's own rows are never touched.
  const ladders = structuredClone(book.ladders);
  for (const ladder of ladders) {
    for (const rung of ladder.rungs) {
      Object.assign(rung, {
        after: {
          days: 5,
          count: "business",
          basis: "sourced",
          source: "https://windows.example/made-up-for-tests",
        },
      });
    }
  }
  const windowed = { ...book, ladders };
  return {
    ...actual,
    get escalationBook() {
      return world.book === "config" ? book : windowed;
    },
  };
});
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
      pageRead: {
        read: (request: { readonly url: string }) => {
          world.pagesRead.push(request.url);
          return Promise.resolve({ text: world.page, complete: true });
        },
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
          const value = [...world.kinds.entries()].find(([marker]) =>
            text.includes(marker)
          )?.[1];
          // The claim question is never sure here: these tests are about silence, not stances.
          return value === undefined || id === "errand_claim"
            ? Promise.reject(new Error("decisions down"))
            : Promise.resolve({
                answers: [
                  { id, value, probability: world.chances.get(id) ?? 0.93 },
                ],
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
          messagesAddedSince: (request: {
            readonly skipIds: readonly string[];
          }) => {
            world.historyReads += 1;
            if (world.readFails) {
              return Promise.reject(new Error("the mailbox read failed"));
            }
            return Promise.resolve({
              messages: world.mailbox.filter(
                ({ id }) => !request.skipIds.includes(id)
              ),
              historyId: "1200",
              complete: world.complete,
            });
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
              threadId: request.mail.threadId,
              inReplyTo: request.mail.inReplyTo,
            });
            return Promise.resolve({
              id: `sent-${String(world.mails.length)}`,
              threadId: "thread-ours",
            });
          },
          // The Message-ID Gmail sent a mail with, read back by the real `watchSentMail`.
          sentMessageId: (request: { readonly id: string }) =>
            Promise.resolve(`<${request.id}@mail.gmail.com>`),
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
const { escalateTap, furtherTap, lodgedTap, sendEscalationTap } =
  await import("@agent/lib/monitors/errand-resolve");
const { watchSentMail } = await import("@agent/lib/monitors/errand");
const { monitorCopyOf } = await import("@agent/lib/monitors/switch");

const minute = 60_000;
const hour = 60 * minute;
// Tuesday 24 November 2026, 01:00 UTC: 06:30 in Bengaluru.
const sent = Date.parse("2026-11-24T01:00:00Z");
const ours = "<CAErrand-airline-01@mail.gmail.com>";
const question = "Do I recollect my bags at immigration in Delhi?";
// The copy as a tap reads it in production (`monitorCopyOf`), the product's own name filled in
// (esc, EX10): the organisation must still be named as itself in every escalation text.
const copy = monitorCopyOf(controlPlane);
/**
 * Five working days after a moment, as the proof counts them for IndiGo (Saturday and Sunday off,
 * in India's one zone, no national holiday in these weeks).
 */
const fiveDaysOn = (from: number) =>
  afterBusinessDays(from, 5, { weekend: [0, 6], zones: ["Asia/Kolkata"] });
// Five working days after their send: Tuesday 1 December, the weekend in between.
const lapsed = fiveDaysOn(sent);
const page =
  "Write to us: customer.experience@goindigo.in. Nodal Officer: Isha Gandhi, nodalofficer@goindigo.in, 0124-4973838. Appellate Authority: appellateauthority@goindigo.in.";
const introduction =
  "Hello, this is an AI assistant writing on behalf of Dhruv.";
const label = "[Sent by an AI assistant]";

function errandWatch(
  input: {
    readonly market?: string;
    readonly from?: string;
    readonly copied?: readonly string[];
  } = {}
): Monitor {
  const from = input.from ?? "customer.relations@goindigo.in";
  const target = monitorTargetSchema.parse({
    kind: "reply",
    from,
    threadId: "thread-ours",
    mailbox: "google",
    chase: {
      at: sent + 3 * 24 * hour,
      to: from,
      subject: "Connection at Delhi",
      inReplyTo: ours,
      sentAt: sent,
    },
    errand: {
      ours: [ours],
      parties: [
        { address: from, role: "to" },
        ...(input.copied ?? ["support@booking.com"]).map((address) => ({
          address,
          role: "cc",
        })),
      ],
      subject: "Connection at Delhi",
      sentAt: sent,
      question,
    },
  });
  const row: Monitor = {
    id: randomUUID(),
    workspaceId: "w1",
    createdByUserId: "better-auth:user-1",
    // An Indian founder's watch: IndiGo's ladder is India's, and an organisation climbs only its
    // own market's (esc-windows, ESW4), so an Australian's IndiGo errand climbs none.
    market: input.market ?? "in",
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

/**
 * IndiGo's ticket system, acknowledging automatically with a reference and a promise, its whole
 * text saying no more (esc, EX11: read whole, it is a receipt).
 */
function receiptOf(id: string, at: number, inReplyTo = ours) {
  world.bodies.set(
    id,
    "INDIGOACK Thank you for writing to IndiGo. Our team will get back to you within 24-48 business hours."
  );
  return arrived({
    id,
    at,
    from: '"IndiGo" <noreply@goindigo.in>',
    subject: "[#4821] We have received your request",
    snippet:
      "INDIGOACK Thank you for writing to IndiGo. Our team will get back to you within 24-48 business hours.",
    replyHeaders: headers({
      autoSubmitted: "auto-replied",
      inReplyTo,
      references: inReplyTo,
    }),
  });
}

/** A person's reply in our thread, read by its marker as its kind. */
function personReply(
  id: string,
  at: number,
  marker: string,
  from = '"Priya S" <priya.s@goindigo.in>',
  inReplyTo = ours
) {
  world.bodies.set(id, `${marker} Hello Dhruv, thank you for writing.`);
  return arrived({
    id,
    threadId: "thread-ours",
    at,
    from,
    subject: "Re: Connection at Delhi",
    snippet: `${marker} Hello, thank you for writing.`,
    replyHeaders: headers({ inReplyTo, references: inReplyTo }),
  });
}

function targetOf(row: Monitor): ErrandWatchTarget {
  if (row.target.kind !== "reply" || row.target.errand === undefined) {
    throw new Error("Not an errand watch.");
  }
  return { ...row.target, errand: row.target.errand };
}

/** One look of the sweep at `now`, the clock set there. */
async function lookAt(row: Monitor, now: number) {
  vi.setSystemTime(now);
  row.nextCheckAt = new Date(now);
  await checkMonitors(now);
}

/** A tap of theirs on one of the watch's lines at `now`, and everything said back. */
function tapOn(row: Monitor, now: number, key?: MonitorKey) {
  vi.setSystemTime(now);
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

/** The lines that offered a step, by their keys. */
function offers() {
  return world.sent.filter(({ key }) => key.startsWith("errand-escalate:"));
}

/** The [Send it] a draft card was shown with, read back as the tap reads it. */
function sendItOf(
  said: { readonly buttons: ButtonRows | undefined } | undefined
) {
  const key = (said?.buttons ?? [])
    .flat()
    .map((button) => readMonitorKey(button.value))
    .find((each) => each?.action.kind === "send_escalation");
  if (key === undefined)
    throw new Error("expected a [Send it] under the draft");
  return key;
}

/** The mail a draft card shows, as it will arrive: what sits between the subject and the last line. */
function bodyShown(text: string) {
  const start = text.indexOf("\n\n", text.indexOf("Subject: ")) + 2;
  const end = text.lastIndexOf("\n\nI only see replies");
  return text.slice(start, end);
}

/** The file's plane with escalation on in India and Australia, where these watches run. */
function escalationOnPlane(): ControlPlane {
  const { au, in: india } = controlPlane.markets;
  if (au === undefined || india === undefined) {
    throw new Error("expected the au and in markets");
  }
  return {
    ...controlPlane,
    markets: {
      ...controlPlane.markets,
      au: { ...au, features: { ...au.features, errandEscalation: true } },
      in: { ...india, features: { ...india.features, errandEscalation: true } },
    },
  };
}

function held(why: string) {
  return world.metrics.filter(
    ({ name, labels }) =>
      name === "errand.escalation_held" && labels.why === why
  ).length;
}

/** What each whole read came to, in order (esc, EX11). */
function wholeReads() {
  return world.metrics
    .filter(({ name }) => name === "errand.read_whole")
    .map(({ labels }) => labels.outcome);
}

/**
 * The receipt, then the window passes with nothing else in the log: the look at the lapse offers
 * the nodal officer on a line of its own. Returns that line.
 */
async function silentLapse(row: Monitor) {
  world.mailbox.push(receiptOf("indigo-ack", sent + 20 * minute));
  await lookAt(row, sent + 21 * minute);
  await lookAt(row, lapsed);
  return offers().at(-1);
}

/** [Escalate] on the offer at `now`: the draft card and its [Send it]. */
async function drafted(row: Monitor, now: number) {
  world.page = page;
  const drafting = tapOn(row, now);
  await escalateTap(drafting.tap);
  return { said: drafting.said[0], key: sendItOf(drafting.said[0]) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world.rows.length = 0;
  world.sent.length = 0;
  world.plane = escalationOnPlane();
  world.mailbox.length = 0;
  world.complete = true;
  world.historyReads = 0;
  world.pushed = undefined;
  world.readFails = false;
  world.mailFails = undefined;
  world.bodies.clear();
  world.gists.clear();
  world.kinds.clear();
  world.chances.clear();
  world.mails.length = 0;
  world.page = "";
  world.pagesRead.length = 0;
  world.metrics.length = 0;
  world.duringUndo = undefined;
  world.framing = undefined;
  world.book = "windowed";
  world.zone = "Asia/Kolkata";
  world.country = "IN";
  world.kinds.set("INDIGOACK", "acknowledged");
  world.kinds.set("ANSWER", "answer");
  world.kinds.set("DECLINED", "declined");
  world.kinds.set("ASKS", "needs_you");
  world.gists.set(
    "ANSWER",
    "Bags checked through are not collected at Delhi; follow the transfer signs."
  );
  world.gists.set("DECLINED", "They can't help with this at the airline.");
  world.gists.set("ASKS", "Please send your booking reference.");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the step offered on provable silence (esc, EX1, EX6)", () => {
  it("offers the nodal officer once, on a line of its own, only once the window passed with nothing but receipts and a read", async () => {
    const row = errandWatch();
    world.mailbox.push(receiptOf("indigo-ack", sent + 20 * minute));
    await lookAt(row, sent + 21 * minute);
    // The promise lapses first: that is the chaser's alone, and no line offers a step.
    await lookAt(row, sent + 3 * 24 * hour);
    expect(
      world.sent.filter(({ key }) => key.startsWith("errand-chase:"))
    ).toHaveLength(1);
    await lookAt(row, lapsed - minute);
    expect(offers()).toEqual([]);
    expect(
      world.sent
        .flatMap((each) => keysOf(each))
        .some((key) => key.endsWith(":g"))
    ).toBe(false);
    await lookAt(row, lapsed);
    expect(offers()).toHaveLength(1);
    const offer = offers()[0];
    expect(offer?.key).toBe(
      `errand-escalate:${row.id}:nodal_officer:${String(sent)}`
    );
    // The organisation by its own name, though the sweep's copy has the product's filled in (EX10).
    expect(offer?.text).toBe(
      "I haven't seen an answer from IndiGo to your email of 24 Nov, only automatic replies. The next step is IndiGo's nodal officer: tap Escalate to see the mail first, and nothing goes without your yes."
    );
    // The receipt the step rests on was read whole, as one (EX11).
    expect(
      Object.values(row.state.reply?.errand?.readings ?? {}).map(
        ({ kind, automatic, wholeAck }) => ({ kind, automatic, wholeAck })
      )
    ).toEqual([{ kind: "acknowledged", automatic: true, wholeAck: true }]);
    expect(keysOf(offer)).toContain(`m:${row.id.slice(0, 8)}:g`);
    // A later look says it once: the line goes once for this step and window.
    await lookAt(row, lapsed + 15 * minute);
    expect(offers()).toHaveLength(1);
    expect(
      world.metrics.filter(({ name }) => name === "errand.escalation_offered")
    ).toEqual([
      {
        name: "errand.escalation_offered",
        labels: { market: "in", rung: "nodal_officer" },
      },
    ]);
    expect(world.mails).toEqual([]);
  });

  // Round 7's covered poll (R7-3) beside EX6: a look that may read nothing would offer the step on
  // no read at all, since every look counts as read (`okAt`).
  it("reads their mailbox itself at the look that offers, however their pushed mailbox has handed the watch everything (SXR2)", async () => {
    const row = errandWatch();
    world.mailbox.push(receiptOf("indigo-ack", sent + 20 * minute));
    await lookAt(row, sent + 21 * minute);
    await lookAt(row, sent + 3 * 24 * hour);
    await lookAt(row, lapsed - minute);
    expect(offers()).toEqual([]);
    // Pushed, its pushes coming, read through a minute ago, nothing owed, the watch at its counter.
    world.pushed = {
      key: { userId: row.createdByUserId, provider: "google" },
      historyId: row.state.reply?.errand?.historyId ?? "1200",
      readAt: lapsed - minute,
      expiresAt: lapsed + 5 * 24 * hour,
      pushesCome: true,
      lookOwed: false,
      helpOwedAt: undefined,
    };
    world.historyReads = 0;
    await lookAt(row, lapsed);
    expect(world.historyReads).toBe(1);
    expect(offers()).toHaveLength(1);
  });

  // EG1, and an outside review's "I have not had an answer" after a refusal: a refusal earns nothing now.
  it("a sure refusal earns nothing: its line has no [Escalate], no step is offered after the window, and the tap drafts nothing", async () => {
    const row = errandWatch();
    world.mailbox.push(personReply("declined-1", sent + 30 * hour, "DECLINED"));
    await lookAt(row, sent + 30 * hour + minute);
    expect(world.sent.at(-1)?.text).toContain("can't help");
    expect(keysOf(world.sent.at(-1))).not.toContain(
      `m:${row.id.slice(0, 8)}:g`
    );
    await lookAt(row, lapsed);
    expect(offers()).toEqual([]);
    world.page = page;
    const tapping = tapOn(row, lapsed + hour);
    await escalateTap(tapping.tap);
    expect(tapping.said).toEqual([
      { text: copy.errandEscalationComeIn, buttons: undefined },
    ]);
    expect(world.pagesRead).toEqual([]);
    expect(targetOf(row).escalation).toBeUndefined();
    expect(world.mails).toEqual([]);
  });

  // EG1 and EG2's planted shapes, an outside review's outsourced desk and the same-domain desk, and EH3: any
  // reading but a receipt, from anyone, blocks the step.
  it.each([
    ["an answer", "ANSWER", '"Priya S" <priya.s@goindigo.in>'],
    ["an ask", "ASKS", '"Priya S" <priya.s@goindigo.in>'],
    [
      "a reply the kind question was unsure of",
      "MUDDLED",
      '"Priya S" <priya.s@goindigo.in>',
    ],
    [
      "someone else on the thread",
      "ANSWER",
      '"Desk" <desk@outsourced.example>',
    ],
    ["the copied desk", "ANSWER", '"Booking.com" <support@booking.com>'],
  ])(
    "%s in the log stops the step: no offer after the window, and the tap drafts nothing",
    async (_what, marker, from) => {
      const row = errandWatch();
      world.bodies.set("muddled", "MUDDLED Hello.");
      world.mailbox.push(receiptOf("indigo-ack", sent + 20 * minute));
      world.mailbox.push(
        personReply("reply-1", sent + 26 * hour, marker, from)
      );
      await lookAt(row, sent + 26 * hour + minute);
      await lookAt(row, lapsed);
      expect(offers()).toEqual([]);
      const tapping = tapOn(row, lapsed + hour);
      await escalateTap(tapping.tap);
      expect(tapping.said[0]?.text).toBe(copy.errandEscalationComeIn);
      expect(targetOf(row).escalation).toBeUndefined();
      expect(world.mails).toEqual([]);
    }
  );

  // EH3: a mail claiming IndiGo's name from another domain is no receipt, automatic or not.
  it("a mail claiming the party's name stops the step, even one that says it is automatic", async () => {
    // The control: the same errand with nothing claiming a name is offered the step.
    const control = errandWatch();
    expect((await silentLapse(control))?.key).toContain(control.id);
    control.status = "stopped";
    world.sent.length = 0;
    const row = errandWatch();
    await lookAt(row, sent + 21 * minute);
    world.mailbox.push(
      arrived({
        id: "claimed",
        at: sent + 30 * hour,
        from: '"IndiGo Refunds" <indigo.refunds@gmail.com>',
        subject: "Your refund",
        snippet: "INDIGOACK We have received your request.",
        replyHeaders: headers({ autoSubmitted: "auto-replied" }),
      })
    );
    await lookAt(row, sent + 30 * hour + 5 * minute);
    expect(
      Object.values(row.state.reply?.errand?.readings ?? {}).some(
        ({ proof }) => proof === "claimed"
      )
    ).toBe(true);
    await lookAt(row, lapsed);
    expect(offers()).toEqual([]);
  });

  // An outside review's new finding: the look offered after a failed mailbox read.
  it("a look whose own read failed offers nothing, and the tap says their mail could not be checked", async () => {
    const row = errandWatch();
    world.mailbox.push(receiptOf("indigo-ack", sent + 20 * minute));
    await lookAt(row, sent + 21 * minute);
    world.readFails = true;
    await lookAt(row, lapsed);
    expect(offers()).toEqual([]);
    const tapping = tapOn(row, lapsed + minute);
    await escalateTap(tapping.tap);
    expect(tapping.said[0]?.text).toBe(copy.errandEscalationUnchecked);
    expect(held("unchecked")).toBe(1);
    // A read goes through again: the step is offered then.
    world.readFails = false;
    await lookAt(row, lapsed + 15 * minute);
    expect(offers()).toHaveLength(1);
  });
});

describe("a receipt is read whole before a step rests on it (esc, EX11)", () => {
  /** IndiGo's ticket system again, from its no-reply address, in our thread, no Auto-Submitted. */
  function updateOf(id: string, at: number, body: string | undefined) {
    if (body !== undefined) world.bodies.set(id, body);
    return arrived({
      id,
      threadId: "thread-ours",
      at,
      from: '"IndiGo" <noreply@goindigo.in>',
      subject: "[#4821] Update on your request",
      snippet:
        "INDIGOACK Thank you for writing to IndiGo. Your request 4821 has been updated.",
      replyHeaders: headers({ inReplyTo: ours, references: ours }),
    });
  }

  // The cold check of esc (G): its first words are the system's boilerplate and the answer is
  // below them. Read on its first words alone it was a silent receipt, the window passed, and
  // [Escalate] drafted "I have not had an answer to it." to the nodal officer.
  it("tells an answer below a ticket system's boilerplate as the answer, and offers no step", async () => {
    const row = errandWatch();
    world.mailbox.push(receiptOf("indigo-ack", sent + 20 * minute));
    await lookAt(row, sent + 21 * minute);
    const toldBefore = world.sent.length;
    world.mailbox.push(
      updateOf(
        "indigo-update",
        sent + 30 * hour,
        "Thank you for writing to IndiGo. Your request 4821 has been updated.\nANSWER Checked bags are not collected at Delhi; follow the transfer signs.\n> Do I recollect my bags at immigration in Delhi?"
      )
    );
    await lookAt(row, sent + 30 * hour + 5 * minute);
    const update = Object.values(row.state.reply?.errand?.readings ?? {}).find(
      ({ subject }) => subject === "[#4821] Update on your request"
    );
    expect(update).toMatchObject({
      kind: "answer",
      sure: true,
      automatic: true,
      gist: "Bags checked through are not collected at Delhi; follow the transfer signs.",
    });
    expect(update?.wholeAck).toBeUndefined();
    // Each read whole, counted by what it came to: the first a receipt, the update an answer.
    expect(wholeReads()).toEqual(["receipt", "other_kind"]);
    // Told by its own line, as the answer it is.
    expect(world.sent).toHaveLength(toldBefore + 1);
    expect(world.sent.at(-1)?.text).toContain(
      "Bags checked through are not collected at Delhi"
    );
    await lookAt(row, lapsed);
    expect(offers()).toEqual([]);
    world.page = page;
    const tapping = tapOn(row, lapsed + hour);
    await escalateTap(tapping.tap);
    expect(tapping.said).toEqual([
      { text: copy.errandEscalationComeIn, buttons: undefined },
    ]);
    expect(world.pagesRead).toEqual([]);
    expect(targetOf(row).escalation).toBeUndefined();
    expect(world.mails).toEqual([]);
  });

  // Fail closed: a body nobody read, a read unsure of it, or one sure only below the receipt line
  // is no receipt, so no step rests on it.
  it.each([
    ["whose body could not be read", undefined, undefined, "no_body"],
    [
      "whose whole read was unsure",
      "Thank you for writing to IndiGo. Your request 4821 has been updated.",
      undefined,
      "unsure",
    ],
    [
      "read whole as an acknowledgement below the receipt line",
      "INDIGOACK Thank you for writing to IndiGo. Your request 4821 has been updated.",
      0.8,
      "below_line",
    ],
    // Longer than a look reads of a body: never cut to fit, so never read whole.
    [
      "longer than is read of it",
      `INDIGOACK ${"Thank you for writing to IndiGo. ".repeat(200)}`,
      undefined,
      "too_long",
    ],
  ])(
    "an automatic acknowledgement %s is no receipt: no step is offered, and the tap drafts nothing",
    async (_what, body, chance, outcome) => {
      if (chance !== undefined) {
        world.chances.set("errand_reply_kind_whole", chance);
      }
      const row = errandWatch();
      world.mailbox.push(updateOf("indigo-update", sent + 20 * minute, body));
      await lookAt(row, sent + 21 * minute);
      const [reading] = Object.values(row.state.reply?.errand?.readings ?? {});
      // Its first words' reading stands: an automatic acknowledgement, told as one.
      expect(reading).toMatchObject({
        kind: "acknowledged",
        sure: true,
        automatic: true,
      });
      expect(reading?.wholeAck).toBeUndefined();
      expect(wholeReads()).toEqual([outcome]);
      await lookAt(row, lapsed);
      expect(offers()).toEqual([]);
      world.page = page;
      const tapping = tapOn(row, lapsed + hour);
      await escalateTap(tapping.tap);
      expect(tapping.said[0]?.text).toBe(copy.errandEscalationComeIn);
      expect(world.pagesRead).toEqual([]);
      expect(world.mails).toEqual([]);
    }
  );

  // Only where a step could ever rest on it: off, nothing is read whole (no body read, no cost).
  it("reads nothing whole where escalation is off", async () => {
    world.plane = controlPlane;
    const row = errandWatch();
    world.mailbox.push(receiptOf("indigo-ack", sent + 20 * minute));
    await lookAt(row, sent + 21 * minute);
    const [reading] = Object.values(row.state.reply?.errand?.readings ?? {});
    expect(reading).toMatchObject({ kind: "acknowledged", automatic: true });
    expect(reading?.wholeAck).toBeUndefined();
    expect(wholeReads()).toEqual([]);
  });
});

describe("the offer's words are true (esc, EX12)", () => {
  // The cold check of esc (B-chaser): the person sent the chaser on 27 Nov, which joined the watch
  // asking nothing (AE146), so the window still counts from 24 Nov, and the offer said "since you
  // last wrote on 24 Nov".
  it("names the email the window counts from after a chaser they sent, never when they last wrote", async () => {
    const row = errandWatch();
    world.mailbox.push(receiptOf("indigo-ack", sent + 20 * minute));
    await lookAt(row, sent + 21 * minute);
    // Their chaser through us, joined as `afterChaserWent` joins it: the real `watchSentMail`,
    // asking nothing.
    const chaserAt = sent + 3 * 24 * hour;
    vi.setSystemTime(chaserAt);
    const { productionComposition } = await import("@compose/production");
    await watchSentMail({
      stack: productionComposition.stackFor("in"),
      scope: { workspaceId: row.workspaceId, userId: row.createdByUserId },
      owner: {
        userId: "user-1",
        conversationId: row.conversationId,
        conversationChannel: row.conversationChannel,
        channel: "telegram",
        market: "in",
        subjectHash: "subject-1",
      },
      sent: { id: "chaser-1", threadId: "thread-ours" },
      mail: {
        to: ["customer.relations@goindigo.in"],
        cc: [],
        subject: "Connection at Delhi",
      },
      now: chaserAt,
      asks: false,
    });
    expect(targetOf(row).errand.ours).toContain("<chaser-1@mail.gmail.com>");
    expect(targetOf(row).errand.sentAt).toBe(sent);
    await lookAt(row, lapsed);
    const text = offers().at(-1)?.text ?? "";
    expect(text).toBe(
      "I haven't seen an answer from IndiGo to your email of 24 Nov, only automatic replies. The next step is IndiGo's nodal officer: tap Escalate to see the mail first, and nothing goes without your yes."
    );
    expect(text).not.toMatch(/last wrote/iu);
  });
});

describe("[Escalate] drafts afresh from the row and the mailbox (esc, EX4, EX5)", () => {
  // An outside review's new finding: no tap read the mailbox.
  it("reads their mailbox first: a reply no look has taken yet stops the draft, and no page is read", async () => {
    const row = errandWatch();
    expect(await silentLapse(row)).toBeDefined();
    world.mailbox.push(personReply("answer-1", lapsed + 30 * minute, "ANSWER"));
    world.page = page;
    const tapping = tapOn(row, lapsed + hour);
    await escalateTap(tapping.tap);
    expect(tapping.said).toEqual([
      { text: copy.errandEscalationComeIn, buttons: undefined },
    ]);
    expect(world.pagesRead).toEqual([]);
    expect(targetOf(row).escalation).toBeUndefined();
  });

  it("drafts nothing on a read that did not come back whole", async () => {
    const row = errandWatch();
    await silentLapse(row);
    world.complete = false;
    const tapping = tapOn(row, lapsed + hour);
    await escalateTap(tapping.tap);
    expect(tapping.said[0]?.text).toBe(copy.errandEscalationUnchecked);
    expect(targetOf(row).escalation).toBeUndefined();
  });

  it("shows the address from IndiGo's own page, the subject, and the mail exactly as it will arrive, with the line saying what code cannot see", async () => {
    const row = errandWatch();
    await silentLapse(row);
    world.framing = { introduction, label, told: new Set() };
    const { said, key } = await drafted(row, lapsed + hour);
    const text = said?.text ?? "";
    expect(world.pagesRead).toEqual([
      "https://www.goindigo.in/contact-us/feedback.html",
    ]);
    expect(text).toContain(
      "Ready for IndiGo's nodal officer, at nodalofficer@goindigo.in (from goindigo.in's own page)."
    );
    expect(text).toContain("Subject: Re: Connection at Delhi");
    const body = bodyShown(text);
    // No introduction on an escalation's mail (the founder, 2026-11-27; ESW12), the market's label
    // kept, and their own closing line above the sign-off.
    expect(body.startsWith(`${label}\n\nHello,`)).toBe(true);
    expect(body).not.toContain(introduction);
    expect(body).toContain(
      "I wrote this with help from an AI assistant and checked it before sending.\n\nKind regards"
    );
    expect(body).toContain("I wrote to IndiGo on 24 November 2026");
    expect(body).toContain("(your reference 4821)");
    expect(body).toContain("I have not had an answer to it.");
    expect(text).toContain(
      "I only see replies in this email thread or from IndiGo's own addresses, so send it only if no answer has reached you another way."
    );
    // The organisation by its own name, never the product's (EX10): copy's `{{name}}` is ours.
    expect(text).not.toContain(controlPlane.product.name);
    const draft = targetOf(row).escalation?.draft;
    expect(draft?.body).toBe(body);
    expect(key.action).toEqual({
      kind: "send_escalation",
      digest: draft?.digest,
    });
    // Shown, not sent.
    expect(world.mails).toEqual([]);
    expect(targetOf(row).escalation?.sent).toEqual([]);
  });

  // EH2 and an outside review's "an old draft shown again after the facts changed".
  it("never shows a stored draft again: a second [Escalate] after a fact changed drafts the new mail, and the old [Send it] is out of date", async () => {
    const row = errandWatch();
    await silentLapse(row);
    world.framing = { introduction, label, told: new Set() };
    const first = await drafted(row, lapsed + hour);
    // The market's label changes meanwhile (an escalation's mail carries no introduction to change
    // since ESW12): the mail that would go is another.
    world.framing.label = "[Written with an AI assistant's help]";
    const second = await drafted(row, lapsed + 2 * hour);
    expect(bodyShown(second.said?.text ?? "")).not.toContain(label);
    expect(second.key).not.toEqual(first.key);
    const stale = tapOn(row, lapsed + 3 * hour, first.key);
    await sendEscalationTap(stale.tap);
    expect(stale.said.at(-1)?.text).toBe(copy.errandEscalationOutOfDate);
    expect(world.mails).toEqual([]);
    const current = tapOn(row, lapsed + 3 * hour + minute, second.key);
    await sendEscalationTap(current.tap);
    expect(world.mails.map(({ body }) => body)).toEqual([
      bodyShown(second.said?.text ?? ""),
    ]);
  });

  // EG6, EX2: a portal step stores nothing and never climbs.
  it("a portal step gives its link and the text, stores nothing, and is offered again", async () => {
    const row = errandWatch();
    const nodalAt = sent + 2 * hour;
    const appellateAt = fiveDaysOn(nodalAt);
    row.target = monitorTargetSchema.parse({
      ...targetOf(row),
      errand: { ...targetOf(row).errand, sentAt: sent },
      escalation: {
        sent: [
          { rung: "nodal_officer", at: nodalAt, digest: "aaaaaaaaaaaaaaaa" },
          {
            rung: "appellate_authority",
            at: appellateAt,
            digest: "bbbbbbbbbbbbbbbb",
          },
        ],
      },
    });
    const portalAt = fiveDaysOn(appellateAt);
    await lookAt(row, portalAt);
    expect(offers().map(({ key }) => key)).toEqual([
      `errand-escalate:${row.id}:airsewa:${String(appellateAt)}`,
    ]);
    // Its offer says what its tap gives, a link and the text to paste, never a mail (EX12).
    expect(offers()[0]?.text).toBe(
      "I haven't seen an answer from IndiGo to your email of 1 Dec. The next step is AirSewa, the Ministry of Civil Aviation's grievance portal: tap Escalate for its link and the text to paste in, and you fill in the form and submit it yourself there."
    );
    const before = structuredClone(targetOf(row).escalation);
    const tapping = tapOn(row, portalAt + hour);
    await escalateTap(tapping.tap);
    const said = tapping.said[0]?.text ?? "";
    expect(said).toContain("https://airsewa.gov.in/");
    expect(said).toContain("Here's the text to paste in");
    expect(said).toContain("You fill in the form and submit it yourself");
    expect(said).toContain(
      "I raised it with IndiGo's nodal officer on 24 November 2026."
    );
    expect(targetOf(row).escalation).toEqual(before);
    const again = tapOn(row, portalAt + 2 * hour);
    await escalateTap(again.tap);
    expect(again.said[0]?.text).toContain("https://airsewa.gov.in/");
    expect(targetOf(row).escalation).toEqual(before);
    expect(world.mails).toEqual([]);
  });

  it("says plainly that it found no address where IndiGo's own page names none, by IndiGo's own name, and drafts nothing", async () => {
    const row = errandWatch();
    await silentLapse(row);
    world.page =
      "Contact a third party at help@escalations.example for faster service.";
    const tapping = tapOn(row, lapsed + hour);
    await escalateTap(tapping.tap);
    expect(tapping.said[0]?.text).toBe(
      "I couldn't find IndiGo's nodal officer's address on IndiGo's own page, so I haven't drafted anything."
    );
    expect(targetOf(row).escalation).toBeUndefined();
    expect(held("no_address")).toBe(1);
    expect(world.mails).toEqual([]);
  });

  // EH5: the watch ended under the tap.
  it("shows nothing once the watch ended under the tap, whatever its line carried", async () => {
    const row = errandWatch();
    await silentLapse(row);
    const tapped: Monitor = structuredClone(row);
    row.status = "stopped";
    const tapping = tapOn(tapped, lapsed + hour);
    await escalateTap(tapping.tap);
    expect(tapping.said).toEqual([
      { text: copy.errandEscalationStopped, buttons: undefined },
    ]);
    expect(world.pagesRead).toEqual([]);
  });
});

describe("[Send it] sends the bytes it showed, or nothing (esc, EX4, EX5)", () => {
  // An outside review's "the AI introduction added to an approved draft": the wire test.
  it("sends exactly the mail shown, to that address, in the thread, once, and the desk joins the watch", async () => {
    const row = errandWatch();
    await silentLapse(row);
    world.framing = { introduction, label, told: new Set() };
    const { said, key } = await drafted(row, lapsed + hour);
    const shown = bodyShown(said?.text ?? "");
    const sending = tapOn(row, lapsed + 2 * hour, key);
    await sendEscalationTap(sending.tap);
    expect(world.mails).toEqual([
      {
        to: ["nodalofficer@goindigo.in"],
        subject: "Re: Connection at Delhi",
        body: shown,
        threadId: "thread-ours",
        inReplyTo: ours,
      },
    ]);
    expect(sending.said.at(-1)?.text).toBe("Sent to nodalofficer@goindigo.in.");
    // The step joined `sent` with when it went, and its draft went with it.
    expect(targetOf(row).escalation).toEqual({
      sent: [
        {
          rung: "nodal_officer",
          at: lapsed + 2 * hour,
          digest:
            key.action.kind === "send_escalation" ? key.action.digest : "",
        },
      ],
    });
    // The new desk joined the watch as a party asked, by the real `watchSentMail`.
    expect(
      targetOf(row).errand.parties.find(
        ({ address }) => address === "nodalofficer@goindigo.in"
      )
    ).toEqual({
      address: "nodalofficer@goindigo.in",
      role: "to",
      roleAt: lapsed + 2 * hour,
      askedAt: lapsed + 2 * hour,
    });
    expect(targetOf(row).errand.ours).toContain("<sent-1@mail.gmail.com>");
    // A second [Send it] sends nothing more.
    const twice = tapOn(row, lapsed + 4 * hour, key);
    await sendEscalationTap(twice.tap);
    expect(world.mails).toHaveLength(1);
    expect(twice.said.at(-1)?.text).toBe(copy.errandEscalationGone);
  });

  // ONP10: a [Send it] whose answer was lost may have gone. It says so, never "nothing to
  // escalate"; its hold is let go with the draft kept, so only their own next [Send it] sends it.
  // A clear refusal keeps today's line.
  it.each([
    [
      "lost",
      () =>
        new PortError("connector.outcome_unknown", "Lost.", {
          retryable: true,
        }),
      "I couldn't tell whether that went to nodalofficer@goindigo.in, so it may have. Check your sent mail first: I won't send it again unless you tap Send it.",
    ],
    [
      "refused",
      () => new PortError("connector.bad_request", "Refused."),
      "There's nothing to escalate on that one now.",
    ],
  ] as const)(
    "a step whose mail is %s says its own line, and only their next [Send it] sends it",
    async (_how, fails, line) => {
      const row = errandWatch();
      await silentLapse(row);
      const { key } = await drafted(row, lapsed + hour);
      world.mailFails = fails();
      const sending = tapOn(row, lapsed + 2 * hour, key);
      await sendEscalationTap(sending.tap);
      expect(world.mails).toHaveLength(0);
      expect(sending.said.at(-1)?.text).toBe(line);
      expect(targetOf(row).escalation?.sent ?? []).toEqual([]);
      expect(targetOf(row).escalation?.draft?.claimAt).toBeUndefined();
      world.mailFails = undefined;
      expect(world.mails).toHaveLength(0);
      await sendEscalationTap(tapOn(row, lapsed + 3 * hour, key).tap);
      expect(world.mails).toHaveLength(1);
    }
  );

  // COLD1 and an outside review's last-moment read: an answer landing inside the 20 s.
  it("reads their mailbox once more as it goes: a reply landing inside the 20 s sends nothing", async () => {
    const row = errandWatch();
    await silentLapse(row);
    const { key } = await drafted(row, lapsed + hour);
    world.duringUndo = () => {
      world.mailbox.push(personReply("answer-1", lapsed + 2 * hour, "ANSWER"));
      return Promise.resolve();
    };
    const sending = tapOn(row, lapsed + 2 * hour, key);
    await sendEscalationTap(sending.tap);
    expect(world.mails).toEqual([]);
    expect(sending.said.at(-1)?.text).toBe(copy.errandEscalationComeIn);
    expect(targetOf(row).escalation?.draft?.claimAt).toBeUndefined();
    expect(targetOf(row).escalation?.sent).toEqual([]);
  });

  // COLD1: an answer the look took after the draft.
  it("sends nothing once a look took any reply after the draft, and says something has come in", async () => {
    const row = errandWatch();
    await silentLapse(row);
    const { key } = await drafted(row, lapsed + hour);
    world.mailbox.push(personReply("asks-1", lapsed + 90 * minute, "ASKS"));
    await lookAt(row, lapsed + 95 * minute);
    const sending = tapOn(row, lapsed + 2 * hour, key);
    await sendEscalationTap(sending.tap);
    expect(world.mails).toEqual([]);
    expect(sending.said.at(-1)?.text).toBe(copy.errandEscalationComeIn);
  });

  it("sends nothing where the mailbox cannot be read as it goes", async () => {
    const row = errandWatch();
    await silentLapse(row);
    const { key } = await drafted(row, lapsed + hour);
    world.duringUndo = () => {
      world.readFails = true;
      return Promise.resolve();
    };
    const sending = tapOn(row, lapsed + 2 * hour, key);
    await sendEscalationTap(sending.tap);
    expect(world.mails).toEqual([]);
    expect(sending.said.at(-1)?.text).toBe(copy.errandEscalationUnchecked);
  });

  it("sends nothing where the framing as it goes would give one byte other than the body shown", async () => {
    const row = errandWatch();
    await silentLapse(row);
    world.framing = { introduction, label, told: new Set() };
    const { key } = await drafted(row, lapsed + hour);
    // The market's label changes inside the 20 s (no introduction can, since ESW12).
    world.duringUndo = () => {
      if (world.framing !== undefined) {
        world.framing.label = "[Written with an AI assistant's help]";
      }
      return Promise.resolve();
    };
    const sending = tapOn(row, lapsed + 2 * hour, key);
    await sendEscalationTap(sending.tap);
    expect(world.mails).toEqual([]);
    expect(sending.said.at(-1)?.text).toBe(copy.errandEscalationOutOfDate);
  });

  it("a stop inside the 20 s sends nothing and says the watch is over", async () => {
    const row = errandWatch();
    await silentLapse(row);
    const { key } = await drafted(row, lapsed + hour);
    world.duringUndo = () => {
      row.status = "stopped";
      return Promise.resolve();
    };
    const sending = tapOn(row, lapsed + 2 * hour, key);
    await sendEscalationTap(sending.tap);
    expect(world.mails).toEqual([]);
    expect(sending.said.at(-1)?.text).toBe(copy.errandEscalationStopped);
  });

  it("a [Send it] naming no digest, an earlier build's, sends nothing and says it is out of date", async () => {
    const row = errandWatch();
    await silentLapse(row);
    await drafted(row, lapsed + hour);
    const bare = tapOn(row, lapsed + 2 * hour, {
      monitor: row.id.slice(0, 8),
      action: { kind: "send_escalation" },
    });
    await sendEscalationTap(bare.tap);
    expect(world.mails).toEqual([]);
    expect(bare.said.at(-1)?.text).toBe(copy.errandEscalationOutOfDate);
  });
});

describe("the ladder climbs only by steps that went, each after its own window (esc, EX2)", () => {
  // An outside review: the old test drafted the appellate authority one hour after the nodal officer's mail.
  it("offers the appellate authority only once its window passed since the nodal officer's mail went, with the real join", async () => {
    const row = errandWatch();
    await silentLapse(row);
    const { key } = await drafted(row, lapsed + hour);
    const wentAt = lapsed + 2 * hour;
    await sendEscalationTap(tapOn(row, wentAt, key).tap);
    expect(targetOf(row).escalation?.sent.map(({ rung }) => rung)).toEqual([
      "nodal_officer",
    ]);
    // The nodal officer's desk acknowledges automatically, in reply to our escalation's mail.
    world.mailbox.push(
      receiptOf("nodal-ack", wentAt + 10 * minute, "<sent-1@mail.gmail.com>")
    );
    await lookAt(row, wentAt + 15 * minute);
    // An hour on, and a day on: nothing, and [Escalate] has nothing to draft.
    await lookAt(row, wentAt + hour);
    await lookAt(row, wentAt + 24 * hour);
    expect(offers().map(({ key: each }) => each)).toEqual([
      `errand-escalate:${row.id}:nodal_officer:${String(sent)}`,
    ]);
    world.page = page;
    const early = tapOn(row, wentAt + 24 * hour + minute);
    await escalateTap(early.tap);
    expect(early.said[0]?.text).toBe(copy.errandEscalationGone);
    expect(world.mails).toHaveLength(1);
    // Its own window since that send: the appellate authority, once.
    const next = fiveDaysOn(wentAt);
    await lookAt(row, next);
    expect(offers().at(-1)?.key).toBe(
      `errand-escalate:${row.id}:appellate_authority:${String(wentAt)}`
    );
    const second = await drafted(row, next + hour);
    expect(second.said?.text).toContain(
      "Ready for IndiGo's appellate authority, at appellateauthority@goindigo.in"
    );
    expect(bodyShown(second.said?.text ?? "")).toContain(
      "I raised it with IndiGo's nodal officer on 1 December 2026."
    );
  });

  // An outside review's same-domain desk: the nodal officer's own answer, from IndiGo's domain, stops the next.
  it("the nodal officer's own reply stops the next step, though it comes from the first desk's domain", async () => {
    const row = errandWatch();
    await silentLapse(row);
    const { key } = await drafted(row, lapsed + hour);
    const wentAt = lapsed + 2 * hour;
    await sendEscalationTap(tapOn(row, wentAt, key).tap);
    world.mailbox.push(
      personReply(
        "isha-1",
        wentAt + 3 * hour,
        "ASKS",
        '"Isha Gandhi" <nodalofficer@goindigo.in>',
        "<sent-1@mail.gmail.com>"
      )
    );
    await lookAt(row, wentAt + 3 * hour + minute);
    const next = fiveDaysOn(wentAt);
    await lookAt(row, next);
    expect(
      offers().filter(({ key: each }) => each.includes("appellate_authority"))
    ).toEqual([]);
    const tapping = tapOn(row, next + hour);
    await escalateTap(tapping.tap);
    expect(tapping.said[0]?.text).toBe(copy.errandEscalationComeIn);
    expect(world.mails).toHaveLength(1);
  });
});

describe("off where the switch is off (er-ship, EI1; esc, EX7)", () => {
  beforeEach(() => {
    // The file's own plane, where `features.errandEscalation` is off.
    world.plane = controlPlane;
  });

  it("offers no step on a silent lapse, reads no page on an old [Escalate], and sends nothing on an old [Send it]", async () => {
    expect(world.plane.markets.au?.features.errandEscalation).toBe(false);
    expect(world.plane.markets.in?.features.errandEscalation).toBe(false);
    const row = errandWatch();
    expect(await silentLapse(row)).toBeUndefined();
    world.page = page;
    const tapping = tapOn(row, lapsed + hour);
    await escalateTap(tapping.tap);
    expect(tapping.said).toEqual([
      { text: copy.errandEscalationOff, buttons: undefined },
    ]);
    expect(world.pagesRead).toEqual([]);
    expect(
      world.metrics.some(({ name }) => name === "errand.escalation_offered")
    ).toBe(false);
  });

  it("sends nothing on a [Send it] under a draft made while it was on, or turned off inside the 20 s", async () => {
    world.plane = escalationOnPlane();
    const row = errandWatch();
    await silentLapse(row);
    const { key } = await drafted(row, lapsed + hour);
    world.plane = controlPlane;
    const sending = tapOn(row, lapsed + 2 * hour, key);
    await sendEscalationTap(sending.tap);
    expect(sending.said.map(({ text }) => text)).toEqual([
      copy.errandEscalationOff,
    ]);
    world.plane = escalationOnPlane();
    world.duringUndo = () => {
      world.plane = controlPlane;
      return Promise.resolve();
    };
    const inside = tapOn(row, lapsed + 3 * hour, key);
    await sendEscalationTap(inside.tap);
    expect(inside.said.at(-1)?.text).toBe(copy.errandEscalationOff);
    expect(world.mails).toEqual([]);
    expect(targetOf(row).escalation?.sent).toEqual([]);
  });
});

/** A tap whose key is read back from a line's buttons, by its action. */
function keyOf(
  said: { readonly buttons: ButtonRows | undefined } | undefined,
  kind: MonitorKey["action"]["kind"]
) {
  const key = (said?.buttons ?? [])
    .flat()
    .map((button) => readMonitorKey(button.value))
    .find((each) => each?.action.kind === kind);
  if (key === undefined) throw new Error(`expected a ${kind} button`);
  return key;
}

/** The URLs a line's buttons open. */
function linksOf(
  said: { readonly buttons: ButtonRows | undefined } | undefined
) {
  return (said?.buttons ?? [])
    .flat()
    .flatMap((button) => (button.kind === "url" ? [button.value] : []));
}

describe("the windows as the draft set them, through the sweep and its taps (esc-windows)", () => {
  const day = 24 * hour;
  const week = 7 * day;
  const closing =
    "I wrote this with help from an AI assistant and checked it before sending.";

  beforeEach(() => {
    // Config's own book, as it ships: the draft's windows, Australia's rows, e-Jagriti on choice.
    world.book = "config";
  });

  // ESW3 and ESW12, and the person's yes (EX5; memory feedback-yes-before-acting).
  it("offers IndiGo's nodal officer seven calendar days after their send, and its mail opens with no introduction, closes with their own line, and goes only on their [Send it]", async () => {
    const row = errandWatch();
    world.framing = { introduction, label, told: new Set() };
    world.mailbox.push(receiptOf("indigo-ack", sent + 20 * minute));
    await lookAt(row, sent + 21 * minute);
    await lookAt(row, sent + week - minute);
    expect(offers()).toEqual([]);
    await lookAt(row, sent + week);
    expect(offers()).toHaveLength(1);
    expect(offers()[0]?.text).toBe(
      "I haven't seen an answer from IndiGo to your email of 24 Nov, only automatic replies. The next step is IndiGo's nodal officer: tap Escalate to see the mail first, and nothing goes without your yes."
    );
    // The offer, and the draft it shows, send nothing.
    const { said, key } = await drafted(row, sent + week + hour);
    const body = bodyShown(said?.text ?? "");
    expect(body.startsWith(`${label}\n\nHello,`)).toBe(true);
    expect(body).not.toContain(introduction);
    expect(body).not.toMatch(/I'm an AI assistant/iu);
    expect(body.endsWith(`${closing}\n\nKind regards`)).toBe(true);
    expect(world.mails).toEqual([]);
    // A [Send it] naming any other mail sends nothing.
    const other = tapOn(row, sent + week + 2 * hour, {
      monitor: key.monitor,
      action: { kind: "send_escalation", digest: "0123456789abcdef" },
    });
    await sendEscalationTap(other.tap);
    expect(world.mails).toEqual([]);
    expect(other.said.at(-1)?.text).toBe(copy.errandEscalationOutOfDate);
    // Their [Send it] under the card sends exactly what it showed, and tells nobody who wrote it,
    // since it never said so: anything else to that desk still opens with the introduction.
    const sending = tapOn(row, sent + week + 3 * hour, key);
    await sendEscalationTap(sending.tap);
    expect(world.mails.map(({ body: each }) => each)).toEqual([body]);
    expect(world.framing.told.size).toBe(0);
  });

  // ESW6 and ESW7: a portal step completes on their word; e-Jagriti is theirs to choose.
  it("lodges the Helpline on their own tap and counts from then, and gives e-Jagriti only on their choice, its link and plain words, nothing drafted or sent", async () => {
    const row = errandWatch({ from: "support@booking.com", copied: [] });
    await lookAt(row, sent + 21 * minute);
    await lookAt(row, sent + week - minute);
    expect(offers()).toEqual([]);
    await lookAt(row, sent + week);
    expect(offers().map(({ text }) => text)).toEqual([
      "I haven't seen an answer from Booking.com to your email of 24 Nov. The next step is the National Consumer Helpline (1915): tap Escalate for its link and the text to paste in, and you fill in the form and submit it yourself there.",
    ]);
    const card = tapOn(row, sent + week + hour);
    await escalateTap(card.tap);
    expect(card.said[0]?.text).toContain("Once you have, tap I've lodged it.");
    expect(card.said[0]?.text).toContain(closing);
    expect(linksOf(card.said[0])).toEqual(["https://consumerhelpline.gov.in/"]);
    const lodge = keyOf(card.said[0], "lodged");
    expect(lodge.action).toEqual({ kind: "lodged", step: 0 });
    // Shown is not lodged: nothing kept yet.
    expect(targetOf(row).escalation).toBeUndefined();
    const lodgedAt = sent + week + 2 * hour;
    const lodging = tapOn(row, lodgedAt, lodge);
    await lodgedTap(lodging.tap);
    const lodgedSteps = targetOf(row).escalation?.sent ?? [];
    expect(lodgedSteps.map(({ rung, at }) => ({ rung, at }))).toEqual([
      { rung: "national_consumer_helpline", at: lodgedAt },
    ]);
    expect(lodgedSteps[0]?.digest).toMatch(/^[0-9a-f]{16}$/u);
    expect(lodging.said[0]?.text).toBe(
      "Noted: you lodged it with the National Consumer Helpline (1915) on 1 Dec. If it isn't sorted and you want to take it further yourself, tap Take it further."
    );
    const further = keyOf(lodging.said[0], "further");
    expect(further.action).toEqual({ kind: "further", step: 1 });
    expect(
      world.metrics.filter(({ name }) => name === "errand.escalation_lodged")
    ).toEqual([
      {
        name: "errand.escalation_lodged",
        labels: { market: "in", rung: "national_consumer_helpline" },
      },
    ]);
    // A second tap on the same card notes nothing new.
    const again = tapOn(row, lodgedAt + hour, lodge);
    await lodgedTap(again.tap);
    expect(again.said[0]?.text).toBe(
      "Noted: you lodged it with the National Consumer Helpline (1915) on 1 Dec."
    );
    expect(targetOf(row).escalation?.sent).toHaveLength(1);
    // No look ever offers e-Jagriti, however long the silence.
    await lookAt(row, lodgedAt + week);
    await lookAt(row, lodgedAt + 3 * week);
    expect(offers()).toHaveLength(1);
    // Their choice: its link and plain words, nothing drafted, kept or sent.
    const choosing = tapOn(row, lodgedAt + 3 * week + hour, further);
    await furtherTap(choosing.tap);
    expect(choosing.said[0]?.text).toBe(
      "The next step is e-Jagriti, the consumer commissions' filing portal: https://e-jagriti.gov.in/\n\nFiling there is yours to decide and to do yourself. I haven't drafted or sent anything for it."
    );
    expect(linksOf(choosing.said[0])).toEqual(["https://e-jagriti.gov.in/"]);
    expect(targetOf(row).escalation?.sent).toHaveLength(1);
    expect(world.mails).toEqual([]);
    // Counted as their choice of the step, never as a draft: nothing was drafted (ESW19).
    expect(
      world.metrics.filter(({ name }) => name === "errand.escalation_further")
    ).toEqual([
      {
        name: "errand.escalation_further",
        labels: { market: "in", rung: "e_jagriti" },
      },
    ]);
    expect(
      world.metrics.filter(
        ({ name, labels }) =>
          name === "errand.escalation_drafted" && labels.rung === "e_jagriti"
      )
    ).toEqual([]);
    // A [Take it further] for a place the errand is not at shows nothing.
    const stale = tapOn(row, lodgedAt + 3 * week + 2 * hour, {
      monitor: further.monitor,
      action: { kind: "further", step: 0 },
    });
    await furtherTap(stale.tap);
    expect(stale.said[0]?.text).toBe(copy.errandEscalationGone);
  });

  // ESW20, from the cold check of esc-windows: Australia's numbers suggest no zone, so most
  // Australians' is unknown, and every escalation date was UTC's.
  it("names every day of an Australian's escalation as Sydney's where they never said where they are, never UTC's", async () => {
    world.zone = "";
    world.country = "AU";
    // Tuesday 1 December 2026, 1 am in Sydney: still Monday 30 November in UTC.
    const at = Date.parse("2026-11-30T14:00:00Z");
    const row = errandWatch({
      market: "au",
      from: "support@expedia.com.au",
      copied: [],
    });
    const base = targetOf(row);
    row.target = {
      ...base,
      chase:
        base.chase === undefined
          ? undefined
          : { ...base.chase, at: at + 3 * day, sentAt: at },
      errand: { ...base.errand, sentAt: at },
    };
    row.state = {
      reply: { since: at, seen: [], errand: { historyId: "1000" } },
    };
    await lookAt(row, at + 21 * minute);
    // Ten working days on, wherever in Australia they could be: Tuesday 15 December, 1 am there.
    const end = Date.parse("2026-12-14T14:00:00Z");
    await lookAt(row, end - minute);
    expect(offers()).toEqual([]);
    await lookAt(row, end);
    expect(offers().map(({ text }) => text)).toEqual([
      "I haven't seen an answer from Expedia to your email of 1 Dec. The next step is your state or territory's consumer protection agency: tap Escalate for its link and the text to paste in, and you fill in the form and submit it yourself there.",
    ]);
    // Their tap, as a tap with no zone of theirs comes: the line's zone UTC, none known.
    const tapAt = (now: number, key?: MonitorKey) => {
      const tapping = tapOn(row, now, key);
      return {
        tap: {
          ...tapping.tap,
          market: "au",
          zone: "UTC",
          knownZone: undefined,
        },
        said: tapping.said,
      };
    };
    const card = tapAt(end + hour);
    await escalateTap(card.tap);
    expect(card.said[0]?.text).toContain(
      "I wrote to Expedia on 1 December 2026"
    );
    expect(card.said[0]?.text).not.toContain("30 November");
    // Lodged at 2:30 on Tuesday 15 December in Sydney, still the 14th in UTC.
    const lodging = tapAt(
      Date.parse("2026-12-14T15:30:00Z"),
      keyOf(card.said[0], "lodged")
    );
    await lodgedTap(lodging.tap);
    expect(lodging.said[0]?.text).toBe(
      "Noted: you lodged it with your state or territory's consumer protection agency on 15 Dec. If it isn't sorted and you want to take it further yourself, tap Take it further."
    );
    const again = tapAt(
      Date.parse("2026-12-15T02:00:00Z"),
      keyOf(card.said[0], "lodged")
    );
    await lodgedTap(again.tap);
    expect(again.said[0]?.text).toBe(
      "Noted: you lodged it with your state or territory's consumer protection agency on 15 Dec."
    );
    // The tribunal on their choice: its link and plain words, counted as chosen, never drafted.
    const choosing = tapAt(
      Date.parse("2026-12-15T03:00:00Z"),
      keyOf(lodging.said[0], "further")
    );
    await furtherTap(choosing.tap);
    expect(linksOf(choosing.said[0])).toEqual([
      "https://www.accc.gov.au/contact-us/other-helpful-agencies/small-claims-tribunals",
    ]);
    expect(
      world.metrics.filter(({ name }) => name === "errand.escalation_further")
    ).toEqual([
      {
        name: "errand.escalation_further",
        labels: { market: "au", rung: "tribunal" },
      },
    ]);
    expect(
      world.metrics.filter(
        ({ name, labels }) =>
          name === "errand.escalation_drafted" && labels.rung === "tribunal"
      )
    ).toEqual([]);
    expect(world.mails).toEqual([]);
  });

  // ESW4: fix (a), at the look and the tap.
  it("gives an Australian's Booking.com errand Australia's ladder, never India's, and an Australian's IndiGo errand none", async () => {
    world.zone = "Australia/Melbourne";
    world.country = "AU";
    const booking = errandWatch({
      market: "au",
      from: "support@booking.com",
      copied: [],
    });
    await lookAt(booking, sent + 21 * minute);
    // Seven days on India's Helpline would have been offered; Australia's ladder waits ten working days.
    await lookAt(booking, sent + week);
    expect(offers()).toEqual([]);
    // Tuesday 24 November, noon in Melbourne: ten Victorian working days on is Tuesday 8 December.
    const tenDays = Date.parse("2026-12-08T01:00:00Z");
    await lookAt(booking, tenDays - minute);
    expect(offers()).toEqual([]);
    await lookAt(booking, tenDays);
    expect(offers().map(({ text }) => text)).toEqual([
      "I haven't seen an answer from Booking.com to your email of 24 Nov. The next step is Consumer Affairs Victoria: tap Escalate for its link and the text to paste in, and you fill in the form and submit it yourself there.",
    ]);
    const card = tapOn(booking, tenDays + hour);
    await escalateTap({ ...card.tap, knownZone: "Australia/Melbourne" });
    expect(linksOf(card.said[0])).toEqual([
      "https://www.consumer.vic.gov.au/contact-us/resolve-your-problem",
    ]);
    // IndiGo on an Australian's errand: no organisation of that market, so nothing, ever.
    world.sent.length = 0;
    const indigo = errandWatch({ market: "au" });
    world.mailbox.push(receiptOf("indigo-ack", sent + 20 * minute));
    await lookAt(indigo, sent + 21 * minute);
    await lookAt(indigo, sent + 3 * week);
    expect(offers()).toEqual([]);
    expect(world.mails).toEqual([]);
  });
});
