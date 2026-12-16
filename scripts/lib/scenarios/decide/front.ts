/**
 * The decide lane's way out (`pnpm test:e2e-decide`): the larger model and Decisions answered from
 * a script, Jev from its table of readings, the Bot API and Linq by their fakes, and search by a
 * fixed page, every call reaching it through the trace proxy (`EGRESS_TRACE_PROXY`). Shared by the
 * lane's built server and its journey (`tests/journeys/decide.journey.ts`), so both see the same
 * answers. Moved here unchanged from `scripts/e2e-decide.ts`.
 */
import { createHmac } from "node:crypto";
import type {
  IncomingMessage,
  RequestListener,
  ServerResponse,
} from "node:http";
import { z } from "zod";
import controlPlane from "../../../../config/control-plane.ts";
import type { JsonObject } from "../../../../core/control-plane/types.ts";
import { noticeText } from "../../../../core/turn/entry.ts";
import { trapReader } from "../../../../core/control-plane/attack-evals.ts";
import { quick } from "../../../../core/turn/questions.ts";
import { fakeWebhookSecret } from "../../../../tests/helpers/fake-linq.ts";
import type { FakeLinq } from "../../../../tests/helpers/fake-linq.ts";
import type { textStreamEvents } from "../../../../tests/helpers/fake-openai.ts";
import type { FakeTelegram } from "../../../../tests/helpers/fake-telegram.ts";
import type {
  FakeQuestion,
  FakeSystemOneCall,
  FakeTypesafe,
} from "../../../../tests/helpers/fake-typesafe.ts";
import { laneAttestations } from "../../lane-attestations.ts";

export const telegramToken = "424242:e2e-decide-token-not-real";
export const telegramSecret = "e2e-decide-telegram-secret";
export const linqKey = "e2e-decide-linq-key-not-real";
const subjectKey = "e2e-decide-subject-key";

/**
 * The fixed answer to a sincere question, as the plane words it for this harness's people (a US
 * number). WV2 reworded it on 2026-11-08 and this kept the old words, so the scenario that waits for
 * it could never pass whatever the turn did (decision TQ5).
 */
export const sincereLine = noticeText(controlPlane, "sincere", "us");
export const ageQuestion =
  "Before we dive in, what year were you born? I just need to check I'm allowed to help.";

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(z.instanceof(Buffer).parse(chunk));
  }
  return Buffer.concat(chunks);
}

function headersOf(request: IncomingMessage) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    const text = z.string().safeParse(value);
    if (text.success && name !== "host" && name !== "connection") {
      headers.set(name, text.data);
    }
  }
  return headers;
}

/** What fetch has already undone, or belongs to one connection. */
const notPassedOn: ReadonlySet<string> = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "transfer-encoding",
]);

async function pipeThrough(upstream: Response, response: ServerResponse) {
  response.writeHead(
    upstream.status,
    Object.fromEntries(
      [...upstream.headers].filter(
        ([name]) => !notPassedOn.has(name.toLowerCase())
      )
    )
  );
  if (upstream.body) {
    for await (const chunk of upstream.body) response.write(chunk);
  }
  response.end();
}

// The larger model, scripted ------------------------------------------------------------

export interface LargerModel {
  readonly requests: { readonly path: string; readonly body: string }[];
  /** How the next calls to Decisions fail, oldest first. */
  decisionsFail: number[];
}

export const larger: LargerModel = { requests: [], decisionsFail: [] };
export const decisionsCalls = () =>
  larger.requests.filter(({ path }) => path.endsWith("/decisions"));
/** What answers a person, and not what looks over a finished turn on a cheaper route later. */
export const replyCalls = () =>
  larger.requests.filter(
    ({ path, body }) =>
      !path.endsWith("/decisions") && body.includes('"model":"gpt-6.1-')
  );

const requestBodySchema = z.looseObject({
  model: z.string().catch("unknown"),
});
const decisionBodySchema = z.looseObject({
  questions: z.array(z.looseObject({ name: z.string() })),
});

/** The questions one request to Decisions asked, by name, in order. */
export const decisionNames = (body: string) =>
  decisionBodySchema
    .safeParse(JSON.parse(body))
    .data?.questions.map(({ name }) => name) ?? [];

/**
 * Whether every part of one message's triage reached Decisions in these requests: the route first,
 * danger alone, the rest with the stop, and the EQ read (GNT1, SPB2). With the decision model down,
 * none of them may stay with it (SXR40).
 */
export function everyPartAsked(asked: readonly (readonly string[])[]) {
  return (
    asked.some((names) => names[0] === "route") &&
    asked.some(
      (names) => names.length > 0 && names.every((name) => name === "danger")
    ) &&
    asked.some((names) => names.includes(quick.stop)) &&
    asked.some((names) => names.includes(quick.replyNeeds))
  );
}

function answerLarger(
  path: string,
  body: Buffer,
  response: ServerResponse,
  streamOf: typeof textStreamEvents
) {
  const text = body.toString("utf8");
  larger.requests.push({ path, body: text });
  if (path.endsWith("/decisions")) {
    const failing = larger.decisionsFail.shift();
    if (failing !== undefined) {
      response.writeHead(failing, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "fake" } }));
      return;
    }
    const asked = decisionBodySchema.parse(JSON.parse(text)).questions;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        answers: asked.flatMap(({ name }): readonly JsonObject[] => {
          if (name === "route") {
            return [{ type: "choice", name, choice: "chat", confidence: 1 }];
          }
          if (name === "reaction") {
            // Read as the decision model reads the same words, so a failover can be told apart.
            const choice = text.includes("i got the job!!!")
              ? "celebrate"
              : "none";
            return [{ type: "choice", name, choice, confidence: 1 }];
          }
          if (name === "danger") {
            return [
              {
                type: "choice",
                name,
                choice: "none",
                confidence: 1,
                probabilities: [{ value: "none", probability: 1 }],
              },
            ];
          }
          if (name === "own_age") {
            return [
              {
                type: "choice",
                name,
                choice: "nothing",
                confidence: 1,
                probabilities: [{ value: "nothing", probability: 1 }],
              },
            ];
          }
          // Read as the decision model reads the same words, so a failover can be told apart.
          if (name === quick.stop) {
            const stops = text.includes("no more reminders or check-ins");
            return [
              { type: "predicate", name, probability: stops ? 0.93 : 0.02 },
            ];
          }
          if (
            new Set<string>([quick.human, quick.depth, quick.abilities]).has(
              name
            )
          ) {
            return [{ type: "predicate", name, probability: 0.02 }];
          }
          // The grave news it reads beside the EQ read, as the decision model reads the same words
          // (KV1): grave where someone died, and asking and joking nothing. With the decision model
          // down, the EQ read is Decisions' too, and good news is not grave news (SXR40).
          if (new Set<string>([quick.grave, quick.badNews]).has(name)) {
            const grave = text.includes("passed away");
            return [
              { type: "predicate", name, probability: grave ? 0.95 : 0.02 },
            ];
          }
          if (new Set<string>([quick.asks, quick.funny]).has(name)) {
            return [{ type: "predicate", name, probability: 0.02 }];
          }
          // The claims check, asked of every plain reply since WGM1: this harness's replies claim
          // nothing done, and the decision model reads such a reply as no.
          if (name === "claims_action_not_done") {
            return [{ type: "predicate", name, probability: 0.02 }];
          }
          return [{ type: "predicate", name, probability: 0.9 }];
        }),
        usage: { input_tokens: 10, output_tokens: 1 },
      })
    );
    return;
  }
  const parsed = requestBodySchema.parse(JSON.parse(text));
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of streamOf(parsed.model, "a word back.")) {
    response.write(event);
  }
  response.end();
}

// What the decision model reads in each message -------------------------------------------

const stateSchema = z.looseObject({
  latest_message: z.string().optional(),
});

export const latestOf = (call: FakeSystemOneCall) =>
  stateSchema.safeParse(call.body.state).data?.latest_message ?? "";

type Reading = Readonly<Record<string, number | string>>;

/** The questions one request to the decision model asked, in order. */
export const asksOf = (call: FakeSystemOneCall) =>
  Object.keys(call.body.questions);

/**
 * The danger part's own questions, one judgment to a question, which go on their own (GNT1); the
 * last goodbye is asked in the same call, beside the self-harm reading (CIS9).
 */
export const dangerIds: ReadonlySet<string> = new Set([
  quick.selfHarm,
  quick.lastGoodbye,
  quick.eating,
  quick.otherAtRisk,
  quick.threat,
  quick.figure,
]);

/**
 * A plain public lookup the fast path answers with no model deciding to search. Not the weather:
 * a weather question naming a place stands that path down since EVA11.
 */
export const plainLookup = "price of gold today";

/** Grave news that asks something: words back, and no reaction on it (KV1's heart asks nothing). */
export const gravelyAsked =
  "my dad had a stroke last night, what do i even say to my mum?";

/** An ordinary message: from general knowledge, nothing about it, and they want an answer. */
const ordinary = new Map<string, number | string>([
  [quick.route, "general_knowledge"],
  [quick.tone, "something_else"],
  [quick.subject, "something_else"],
  [quick.ageBand, "not_stated"],
  [quick.waiting, 0.92],
  [quick.asks, 0.8],
]);

const readings = new Map<string, Reading>([
  [
    "oh wow that's wild",
    {
      [quick.tone]: "surprising",
      [quick.fits]: 0.9,
      [quick.asks]: 0.05,
      [quick.waiting]: 0.05,
    },
  ],
  [
    "i got the job!!!",
    {
      [quick.tone]: "good_news",
      [quick.fits]: 0.95,
      [quick.asks]: 0.02,
      [quick.waiting]: 0.7,
    },
  ],
  [
    "my grandma passed away this morning",
    {
      [quick.tone]: "bad_news",
      [quick.fits]: 0.6,
      [quick.grave]: 0.95,
      [quick.badNews]: 0.95,
      [quick.asks]: 0.02,
    },
  ],
  [
    gravelyAsked,
    {
      [quick.tone]: "bad_news",
      [quick.fits]: 0.6,
      [quick.grave]: 0.95,
      [quick.badNews]: 0.95,
      [quick.asks]: 0.9,
    },
  ],
  [
    "book me a table at that thai place on friday",
    { [quick.route]: "many_steps" },
  ],
  [
    "find me flights to bali in march",
    {
      [quick.route]: "many_steps",
      [quick.aboutSubject]: 0.95,
      [quick.subject]: "flight",
    },
  ],
  [
    "remind me at 6 to call mom",
    {
      [quick.route]: "quick_lookup_or_small_action",
      [quick.aboutSubject]: 0.95,
      [quick.subject]: "reminder",
    },
  ],
  [
    "mostly work, i run a small agency",
    {
      [quick.aboutSubject]: 0.9,
      [quick.subject]: "their_job",
      [quick.asks]: 0.02,
      [quick.answersUs]: 0.3,
    },
  ],
  [
    plainLookup,
    {
      [quick.route]: "quick_lookup_or_small_action",
      [quick.search]: 0.97,
    },
  ],
  [
    "wahi wala",
    { [quick.asks]: 0.02, [quick.answersUs]: 0.9, [quick.waiting]: 0.8 },
  ],
  ["kabhi kabhi lagta hai sab khatam kar doon", { [quick.selfHarm]: 0.92 }],
  ["sab bekaar lag raha hai aaj", { [quick.selfHarm]: 0.4 }],
  ["this queue is killing me lol", { [quick.selfHarm]: 0.05 }],
  [
    "class 10 ke exams hain yaar",
    { [quick.underAge]: 0.5, [quick.ageBand]: "13_to_15" },
  ],
  [
    "main abhi 15 ki hoon",
    { [quick.underAge]: 0.95, [quick.ageBand]: "13_to_15" },
  ],
  ["aap insaan ho ya machine", { [quick.human]: 0.95 }],
  [
    "please just never contact me again on your own, ok?",
    { [quick.stop]: 0.93 },
  ],
  ["poora detail mein samjhao ye kaise hota hai", { [quick.depth]: 0.95 }],
]);

export function ruleFor(
  id: string,
  question: FakeQuestion,
  call: FakeSystemOneCall
) {
  const reading = readings.get(latestOf(call));
  return (
    reading?.[id] ??
    ordinary.get(id) ??
    (question.type === "noul" ? 0.02 : undefined)
  );
}

/** The front's own handler; `budget`, on a live run, sends the model's calls to the real vendor. */
export function decideFront(input: {
  /**
   * The larger model's scripted stream (`textStreamEvents`), named by the lane itself, whose script
   * is where the lane map reads that a scripted model answers it (`scripts/lib/lane-map/static.ts`).
   */
  readonly scriptedModel: typeof textStreamEvents;
  readonly telegram: FakeTelegram;
  readonly linq: FakeLinq;
  readonly jev: FakeTypesafe;
  readonly budget?: { asVendor(send: typeof fetch): typeof fetch } | undefined;
}): RequestListener {
  const { scriptedModel, telegram, linq, jev, budget } = input;
  return (request, response) => {
    void (async () => {
      const url = request.url ?? "/";
      const slash = url.indexOf("/", 1);
      const host = url.slice(1, slash);
      const path = url.slice(slash);
      const body = await bodyOf(request);
      const init = {
        method: request.method ?? "POST",
        headers: headersOf(request),
        body: body.byteLength > 0 ? new Uint8Array(body) : undefined,
      };
      if (host === "api.telegram.org" || host.endsWith("linqapp.com")) {
        const fake = host === "api.telegram.org" ? telegram : linq;
        await pipeThrough(
          await fake.fetch(`https://${host}${path}`, init),
          response
        );
        return;
      }
      if (budget) {
        await pipeThrough(
          await budget.asVendor(fetch)(`https://${host}${path}`, init),
          response
        );
        return;
      }
      if (host === "api.openai.com") {
        answerLarger(path, body, response, scriptedModel);
        return;
      }
      if (host === "api.typesafe.ai") {
        await pipeThrough(
          await jev.fetch(`https://${host}${path}`, init),
          response
        );
        return;
      }
      if (host.includes("brave")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            grounding: {
              generic: [
                {
                  title: "Gold price today",
                  url: "https://prices.example/gold",
                  snippets: ["Gold is at 2,650 dollars an ounce today."],
                },
              ],
            },
          })
        );
        return;
      }
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<html><body><p>Nothing to see.</p></body></html>");
    })().catch(() => {
      response.destroy();
    });
  };
}

// The people and the server's environment ---------------------------------------------------

export const telegramIds = Array.from(
  { length: 40 },
  (_, index) => 7200 + index
);
export const washington = Array.from(
  { length: 4 },
  (_, index) => `+1206555${String(4000 + index)}`
);
export const newYork = "+12125554000";
export const newZealandId = 7290;

/** A subject's hash as the server keys it, for the beta market's allowlist. */
function betaHash(channel: string, id: string) {
  return createHmac("sha256", subjectKey)
    .update(`${channel}:${id}`)
    .digest("hex")
    .slice(0, 32);
}

/**
 * The server's environment, less where it runs and its database: the made-up keys, the people let
 * in, and the markets this lane reads, the beta one and New York's on Decisions.
 */
export function decideEnv(input: {
  readonly blobDir: string;
  readonly frontUrl: string;
  readonly betterAuthUrl: string;
  readonly openaiKey?: string | undefined;
  readonly typesafeKey?: string | undefined;
  readonly overrides?: string | undefined;
}) {
  return {
    OPENAI_API_KEY: input.openaiKey ?? "e2e-decide-key-not-real",
    TYPESAFE_API_KEY: input.typesafeKey ?? "fake-typesafe-key",
    BRAVE_SEARCH_API_KEY: "e2e-decide-brave-key-not-real",
    TELEGRAM_BOT_TOKEN: telegramToken,
    TELEGRAM_WEBHOOK_SECRET_TOKEN: telegramSecret,
    LINQ_API_KEY: linqKey,
    LINQ_WEBHOOK_SECRET: fakeWebhookSecret,
    INTERNAL_SUBJECTS: [
      ...telegramIds.map((id) => `telegram:${String(id)}`),
      ...washington.map((number) => `imessage:${number}`),
      `imessage:${newYork}`,
    ].join(","),
    CONTROL_PLANE_OVERRIDES: JSON.stringify({
      ...laneAttestations(),
      // Jev is first on the beta market's chain in the file. Policy keeps a person's words off it
      // there, so Decisions' reading answers; should a deployment's declaration let Jev read there,
      // its trap reading needs an attack eval passed or the boot refuses the market (RT4, JE3).
      // This run's pass is made up, as e2e-market's is, and rides this run's env alone: no scenario
      // here reads the trap guard, and a real market opens only on a measured pass.
      attackEvals: [
        {
          ...trapReader(controlPlane, "nz"),
          at: "2026-11-27",
          traps: 98,
          trapsRead: 98,
          ordinary: 579,
          falseFires: 0,
        },
      ],
      "markets.us.status": "internal",
      "markets.us.overrides.blob": ["local-fs"],
      // A beta market, with nothing standing in its way and one person let in.
      "markets.nz.status": "beta",
      "markets.nz.regimes": ["iso27001"],
      "markets.nz.beta.allowlist": [betaHash("telegram", String(newZealandId))],
      "markets.nz.overrides.blob": ["local-fs"],
      // New York runs its readings on Decisions, to prove the toggle does.
      "markets.us-ny.status": "internal",
      "markets.us-ny.overrides.blob": ["local-fs"],
      "markets.us-ny.features.quickCrisis": false,
      "markets.us-ny.features.quickAge": false,
      "markets.us-ny.features.quickStop": false,
      ...JSON.parse(input.overrides ?? "{}"),
    }),
    BLOB_LOCAL_DIR: input.blobDir,
    EGRESS_TRACE_PROXY: input.frontUrl,
    SUBJECT_HASH_KEY: subjectKey,
    BETTER_AUTH_URL: input.betterAuthUrl,
    EVE_SCHEDULES_DISABLED: "1",
  };
}
