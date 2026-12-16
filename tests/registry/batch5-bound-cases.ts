/**
 * Registry batch 5's cases at the bounds of what each note's sources can hand it (the batch's cold
 * check, 2026-11-26): an offer's values at the most `offerSlotsSchema` takes, an errand's label at
 * its 120 characters with a handle of the most digits, a burst of many messages, the search's
 * results past any cap, and every other slot's value at the most its source gives, or past it where
 * the source sets no bound (a config's copy, a model's reply). The capture
 * (`tests/registry/golden/batch5-bounds.before.json`, each note's length and SHA-256) was written
 * from these by the code at 1021d3a1, before any note moved, and `batch5-note-bounds.test.ts` builds
 * each again from the seeds and holds it to that capture. Data only, as `batch5-note-cases.ts` is,
 * so the same cases read the old code and the new.
 */
import type { ErrandView, OfferView } from "@core/errands/model";
import type { ListedResult } from "@core/turn/lookup";
// Each data field as the cases always wrote it, a plain string, which the tests hand the builders as
// the turn's sender does, as slot text (`turnInputOf`, decision PRG162).
import type { TestTurnInput as TurnContextInput } from "@tests/helpers/turn-notes";
import type { OfferReply, OpenOffer } from "@core/turn/offer";

/** The same fixed moment as `batch5-note-cases.ts`. */
export const at = 1_764_000_000_000;

/** Words of a given length, the same on every run, each line holding a mark JSON or a tag escapes. */
function words(length: number, seed: string) {
  const piece = `${seed} said "quote" \\ <b>tag</b> &lt;x&gt; ₹12,999 · ok\n`;
  return piece.repeat(Math.ceil(length / piece.length)).slice(0, length);
}

/** One line of a given length, with no line break or control character in it. */
function line(length: number, seed: string) {
  return words(length, seed).replaceAll("\n", " ");
}

/** The characters JSON writes longest: a quote, a backslash and control characters, six for one. */
function escaping(length: number) {
  const piece = '"\\\n\u0001\u001f<>&lt;';
  return piece.repeat(Math.ceil(length / piece.length)).slice(0, length);
}

const replies = ["run", "change", "other"] as const;

const view = (more: Partial<OfferView>): OfferView => ({
  id: "0f0f0f0f-1111-2222-3333-444444444444",
  state: "open",
  expiresAt: at + 3_600_000,
  createdAt: at - 60_000,
  source: "turn",
  action: "tool",
  label: "a draft",
  line: "Want me to send it?",
  ...more,
});

/** The cold check's probe: two values of 2,000 characters beside two short ones. */
const probeSlots = {
  to: "sam@mail.example",
  subject: "Friday",
  body: words(2000, "body"),
  notes: words(2000, "notes"),
};

/** The most the schema takes: 12 keys of 40 characters, each value 2,000 that JSON writes longest. */
const widestSlots = Object.fromEntries(
  Array.from({ length: 12 }, (_, index) => [
    `${'"'.repeat(38)}${String(index).padStart(2, "0")}`,
    escaping(2000),
  ])
);

/** A tool's offer bound to the widest values, on its own as well for the turn's case. */
const widestToolOffer = view({ tool: "send_email", slots: widestSlots });

const offerViews: readonly OfferView[] = [
  view({ tool: "send_email", slots: probeSlots }),
  view({ tool: undefined, slots: probeSlots }),
  view({ tool: "write_in_reply", slots: probeSlots }),
  widestToolOffer,
  view({ tool: undefined, slots: widestSlots }),
  view({ tool: "write_in_reply", slots: widestSlots }),
  // A line and a label at the most an offer's row keeps (600 and 120, `keepOffer`).
  view({
    tool: "send_email",
    line: line(600, "line"),
    label: line(120, "label"),
    slots: { amount: 12, paid: false, at: line(2000, "at") },
  }),
  view({
    action: "restart",
    line: line(600, "restart"),
    label: line(120, "restart label"),
  }),
  view({
    action: "keep_going",
    line: line(600, "keep"),
    label: line(120, "keep label"),
  }),
];

/** Six picks, each field at the most `offerPickSchema` takes. */
const widestCard = (kind: OpenOffer["kind"]): OpenOffer => ({
  kind,
  label: line(60, "card"),
  pick: 6,
  picks: Array.from({ length: 6 }, (_, index) => ({
    number: index + 1,
    title: line(120, `title ${String(index)}`),
    site: line(80, `site ${String(index)}`),
    link: `https://shop.example/${"p".repeat(1970)}/${String(index)}`,
    price: line(40, "₹"),
    facts: line(120, "facts"),
  })),
});

export const offerBoundCases: readonly {
  readonly offer: OpenOffer | OfferView;
  readonly reply: OfferReply["kind"];
}[] = [...offerViews, widestCard("checkout"), widestCard("flight")].flatMap(
  (offer) => replies.map((reply) => ({ offer, reply }))
);

const errand = (more: Partial<ErrandView>): ErrandView => ({
  id: "e1",
  handle: 1,
  kind: "job",
  label: "flights to Goa",
  state: "running",
  createdAt: at - 600_000,
  sourceId: "task_0123456789abcdef",
  ...more,
});

export interface ErrandsBoundCase {
  readonly errands: readonly ErrandView[];
  readonly offers?: readonly OfferView[];
  readonly about?: number;
  readonly statusAsked?: boolean;
}

/** The largest handle the column holds (`integer`), the most digits a handle is written with. */
const mostHandle = 2_147_483_647;

/** The cold check's labels, 60 to 120 characters, the most `labelOf` keeps. */
const aboutLabels = [60, 77, 78, 100, 120].map((length) =>
  line(length, `about ${String(length)}`)
);

const manyOpen = Array.from({ length: 13 }, (_, index) =>
  errand({
    id: `m${String(index)}`,
    handle: mostHandle - index,
    label: line(120, `open ${String(index)}`),
    owedTo: line(60, "owed"),
    steps: [
      { place: 1, label: line(120, "step one"), state: "running" },
      { place: 2, label: line(120, "step two"), state: "waiting" },
    ],
  })
);

export const errandsBoundCases: readonly ErrandsBoundCase[] = [
  ...aboutLabels.flatMap((label) =>
    [1, 99_999, mostHandle].map((handle) => ({
      errands: [errand({ id: "a", handle, label })],
      about: handle,
    }))
  ),
  // Over its room: every line cut, the offers' lines in their slot, the about line with them.
  {
    errands: [
      ...manyOpen,
      errand({
        id: "a",
        handle: mostHandle - 20,
        label: line(120, "about the longest"),
        state: "done",
        endedAt: at - 60_000,
        picks: Array.from({ length: 6 }, (_, index) => ({
          number: index + 1,
          title: line(120, "kept title"),
          site: line(80, "kept site"),
          link: `https://shop.example/kept/${String(index)}`,
          price: line(40, "₹"),
        })),
      }),
    ],
    offers: [
      view({
        source: "watch",
        label: line(120, "watch label"),
        line: line(600, "watch line"),
      }),
      view({
        source: "automation",
        label: line(120, "auto label"),
        line: line(600, "auto line"),
      }),
    ],
    about: mostHandle - 20,
    statusAsked: true,
  },
];

/** Many messages in one burst, each past the 120 characters the note keeps of it. */
export const burstBoundCases: readonly (readonly string[])[] = [
  Array.from({ length: 300 }, (_, index) =>
    words(200, `message ${String(index)}`)
  ),
];

/** More results than a search returns, each at the most `listedResults` keeps, past any cap. */
const manyResults: readonly ListedResult[] = Array.from(
  { length: 16 },
  (_, index) => ({
    url: `https://news.example/${"a".repeat(180)}/${String(index)}`,
    title: line(300, `title ${String(index)}`),
    snippet: words(1500, `snippet ${String(index)}`),
    publishedAt: undefined,
  })
);

export const lookupBoundCases: readonly {
  readonly results: readonly ListedResult[];
  readonly answer?: string;
  readonly query?: string;
}[] = [
  { results: manyResults, answer: words(1500, "answer") },
  { results: manyResults, query: "weather in sydney tomorrow" },
];

/** The fields a builder fills, given here as that builder's inputs. */
type Built = "abilities" | "openOffer" | "writtenIn" | "burst" | "openTasks";

export interface TurnBoundCase {
  readonly name: string;
  readonly input: Omit<TurnContextInput, Built>;
  readonly built?:
    | {
        readonly offer?:
          | {
              readonly offer: OpenOffer | OfferView;
              readonly reply: OfferReply["kind"];
            }
          | undefined;
        readonly burst?: readonly string[] | undefined;
        readonly errands?: ErrandsBoundCase | undefined;
      }
    | undefined;
}

const base: Omit<TurnContextInput, Built> = {
  now: at,
  route: "tools",
  timezone: "Australia/Eucla",
  disclosedThisTurn: false,
  unansweredEarlier: false,
};

/**
 * Each slot's value at the most its source hands it, or well past it where the source sets none:
 * our last reply (cut where they stopped seeing it), the transcript a session starts over with, a
 * model's question, the intro question as our last message said it, a config's copy, the crisis
 * line a market names, the name they go by, a file's name, a routine's words and what we sent first.
 */
const fields: readonly (readonly [string, Partial<TurnContextInput>])[] = [
  ["reply-cut", { lastReplyCutAt: words(25_000, "reply") }],
  [
    "earlier",
    {
      earlierInThread: Array.from({ length: 40 }, (_, index) =>
        words(1000, `earlier ${String(index)}`)
      ),
    },
  ],
  [
    "said-quietly",
    {
      saidQuietly: Array.from({ length: 6 }, (_, index) =>
        words(200, `quiet ${String(index)}`)
      ),
    },
  ],
  [
    "answered-without",
    {
      answeredWithout: Array.from({ length: 6 }, (_, index) =>
        words(260, `answered ${String(index)}`)
      ),
    },
  ],
  ["answers-question", { answersQuestion: words(5000, "question") }],
  ["intro-asked", { introAsked: words(1500, "intro asked") }],
  ["intro-asked-chat", { route: "chat", introAsked: words(1500, "chat") }],
  ["intro", { introToAsk: words(5000, "intro") }],
  ["hello", { helloAsk: words(5000, "hello") }],
  ["objection", { objectionLine: words(3000, "objection") }],
  [
    "crisis-earlier",
    { crisisPause: { resource: words(2000, "resource"), referredNow: false } },
  ],
  ["call-name", { callName: words(500, "name") }],
  [
    "last-file",
    {
      pointsAtNothing: true,
      lastFileSent: { kind: "image/jpeg", name: words(500, "file") },
    },
  ],
  [
    "waiting-run",
    {
      waitingRun: {
        runId: "run_0123456789abcdef0123456789abcdef",
        question: words(6000, "run question"),
      },
    },
  ],
  [
    "routines",
    {
      runningRoutines: [
        {
          jobId: "job_0123456789abcdef0123456789abcdef",
          label: line(80, "routine"),
        },
        {
          jobId: "job_fedcba9876543210fedcba9876543210",
          label: line(80, "another"),
        },
      ],
    },
  ],
  ...(["reminder", "report", "help", "moment", "nudge", "other"] as const).map(
    (kind) =>
      [
        `sent-first-${kind}`,
        {
          sentFirst: Array.from({ length: 3 }, (_, index) => ({
            text: words(6000, `${kind} ${String(index)}`),
            kind,
          })),
        },
      ] as const
  ),
  [
    "sent-first-mixed",
    {
      sentFirst: [
        { text: words(6000, "mixed reminder"), kind: "reminder" },
        { text: words(6000, "mixed help"), kind: "help" },
        { text: words(6000, "mixed person"), kind: "person", from: "Sam" },
      ],
    },
  ],
  ["ranked", { rankedLines: [99_999, 99_998, 99_997, 99_996, 99_995] }],
];

export const turnBoundCases: readonly TurnBoundCase[] = [
  ...fields.map(([name, part]) => ({ name, input: { ...base, ...part } })),
  {
    name: "offer",
    input: base,
    built: { offer: { offer: widestToolOffer, reply: "change" } },
  },
  {
    name: "burst",
    input: base,
    built: { burst: burstBoundCases[0] },
  },
  {
    name: "errands",
    input: base,
    built: { errands: errandsBoundCases.at(-1) },
  },
];
