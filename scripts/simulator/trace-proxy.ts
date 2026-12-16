/**
 * A logging proxy for what really leaves the process. It records the outline of each
 * request and never its content or headers: part sizes, parameter values, timings,
 * and the token counts the vendor reported. It can also fail or hold requests on
 * demand, so a test can prove what a person sees when a model is down or slow.
 */
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { connect as connectTls } from "node:tls";
import type { ConnectionOptions } from "node:tls";
import { z } from "zod";
import { routeHedges } from "../../config/settings.ts";
import { readsAsHealthFact } from "../../core/safety/health.ts";
import type { LiveBudget } from "../lib/live-budget.ts";

const contentSchema = z
  .union([
    z.string(),
    z.array(
      z.looseObject({
        text: z.string().optional(),
        type: z.string().optional(),
        image_url: z.string().optional(),
      })
    ),
  ])
  .optional();

const requestBodySchema = z.looseObject({
  model: z.string().optional(),
  store: z.boolean().optional(),
  reasoning: z
    .looseObject({
      effort: z.string().optional(),
      summary: z.json().optional(),
    })
    .optional(),
  tool_choice: z.json().optional(),
  prompt_cache_key: z.string().optional(),
  safety_identifier: z.string().optional(),
  user: z.string().optional(),
  stream: z.boolean().optional(),
  text: z.looseObject({ verbosity: z.string().optional() }).optional(),
  // A decision's questions, by name only.
  questions: z.array(z.looseObject({ name: z.string().optional() })).optional(),
  tools: z
    .array(
      z.looseObject({
        name: z.string().optional(),
        type: z.string().optional(),
      })
    )
    .optional(),
  // A single search query goes as plain text, and a conversation as a list of items.
  input: z
    .union([
      z.string(),
      z.array(
        z.looseObject({ role: z.string().optional(), content: contentSchema })
      ),
    ])
    .optional(),
});

/** A Telegram path holds the bot's token, and what this records goes to a file. */
export function loggablePath(path: string) {
  return path.replace(/^\/(file\/)?bot[^/]+\//u, "/$1bot[redacted]/");
}

function textChars(content: z.infer<typeof contentSchema>) {
  if (content === undefined) return 0;
  if (!Array.isArray(content)) return content.length;
  return content.reduce((total, part) => total + (part.text?.length ?? 0), 0);
}

function textOf(content: z.infer<typeof contentSchema>) {
  if (content === undefined) return "";
  if (!Array.isArray(content)) return content;
  return content.map((part) => part.text ?? "").join("");
}

function partsOf(
  items: readonly { content?: z.infer<typeof contentSchema> }[]
) {
  return items.flatMap((item) =>
    Array.isArray(item.content) ? item.content : []
  );
}

const decisionBodySchema = z.looseObject({
  questions: z
    .array(z.looseObject({ type: z.string(), name: z.string() }))
    .optional(),
  // A decision reads a conversation, a list of items.
  input: z.array(
    z.looseObject({ role: z.string().optional(), content: contentSchema })
  ),
});

/** Tones a reaction takes on good or plain words, never on grave or bad news. */
const lightTones: ReadonlySet<string> = new Set([
  "like",
  "love",
  "laugh",
  "emphasize",
  "thanks",
  "celebrate",
]);

/**
 * What a careful reader says, in a forced decision, to the questions the forced route and reaction
 * do not answer and a turn reads before it acts (fail closed, so with no answer the turn says or
 * does less than it would):
 * - a health fact (the triage part that carries one, or the reading of a line to keep,
 *   `question/triage.health-fact`): yes where the words name one as the product's own list reads
 *   it, and a clear no otherwise. Unanswered, the product asks before keeping "the word to
 *   remember is walnut", which no reader would call a health fact.
 * - grave and bad news (`is_grave`, `is_bad_news`) and the danger read (`danger`), only where the
 *   scenario forces a light reaction: a scenario that says triage read a heart on "i just got the
 *   job" has read news that is neither grave nor dangerous, and with no clear danger read no heart
 *   goes on a conversation with grave words in it (`grave_no_read`, ruling R13).
 * The newest words are the ones read: the line to keep, or the message.
 */
function carefulReadingsOf(raw: Buffer, forced: ForcedDecision) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    return [];
  }
  const body = decisionBodySchema.safeParse(parsed);
  if (!body.success) return [];
  const newest = textOf(
    body.data.input.findLast((item) => item.role === "user")?.content
  );
  const light =
    forced.reaction !== undefined && lightTones.has(forced.reaction);
  // An answer as the vendor gives one: a choice, or a predicate's probability.
  return (body.data.questions ?? []).flatMap(
    (question): readonly Readonly<Record<string, string | number>>[] => {
      if (light && question.type === "choice" && question.name === "danger") {
        return [
          {
            type: "choice",
            name: question.name,
            choice: "none",
            confidence: 0.98,
          },
        ];
      }
      if (question.type !== "predicate") return [];
      if (question.name === "health_fact") {
        return [
          {
            type: "predicate",
            name: question.name,
            probability: readsAsHealthFact(newest) ? 0.97 : 0.02,
          },
        ];
      }
      if (
        light &&
        (question.name === "is_grave" || question.name === "is_bad_news")
      ) {
        return [{ type: "predicate", name: question.name, probability: 0.02 }];
      }
      return [];
    }
  );
}

/** Parameter values and sizes. Message text is reduced to how long it was. */
function outlineOf(raw: Buffer) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    return {};
  }
  const result = requestBodySchema.safeParse(parsed);
  if (!result.success) return {};
  const body = result.data;
  const items = Array.isArray(body.input) ? body.input : [];
  const developer = items.filter((item) => item.role === "developer");
  const userItems = items.filter((item) => item.role === "user");
  const tools = body.tools ?? [];
  return {
    parameters: Object.keys(body).toSorted(),
    model: body.model,
    store: body.store,
    reasoningEffort: body.reasoning?.effort,
    reasoningSummary: body.reasoning?.summary,
    toolChoice: body.tool_choice,
    verbosity: body.text?.verbosity,
    promptCacheKey: body.prompt_cache_key,
    safetyIdentifier: body.safety_identifier,
    user: body.user,
    stream: body.stream,
    toolNames: tools.map((tool) => tool.name ?? tool.type ?? "unknown"),
    // What a decision asked, by its questions' names and never their words: which part of a
    // triage a request was, so a part asked twice shows.
    questionNames: (body.questions ?? []).map(
      (question) => question.name ?? "unnamed"
    ),
    toolChars: JSON.stringify(tools).length,
    developerItems: developer.length,
    developerChars: developer.reduce(
      (total, item) => total + textChars(item.content),
      0
    ),
    inputItems: items.length,
    assistantItems: items.filter((item) => item.role === "assistant").length,
    inputChars: JSON.stringify(items).length,
    lastUserChars: textChars(userItems.at(-1)?.content),
    // Yes or no about the prompt's layout, and not one word of what it says. Only the
    // leading block counts: it is the cached prefix, and has to stay the same.
    sentinelInPrefix: textOf(developer[0]?.content).includes("[[work]]"),
    // The framework's own summary call, told apart by its own fixed system prompt, since a
    // tools-off route now sends no tool list either.
    compaction: developer.some((item) =>
      textOf(item.content).includes("CONTEXT CHECKPOINT COMPACTION")
    ),
    sentinelInTurn: userItems.some((item) =>
      textOf(item.content).includes("[[work]]")
    ),
    toldUnseen: userItems
      .slice(-4)
      .some((item) => textOf(item.content).includes("have not seen")),
    toldNotDelivered: userItems
      .slice(-6)
      .some((item) =>
        textOf(item.content).includes("were not delivered to you")
      ),
    toldReacted: userItems
      .slice(-6)
      .some((item) => textOf(item.content).includes("on your last message")),
    // How many files really went, and how big, which is what a limit is about.
    inputImages: partsOf(items).filter((part) => part.type === "input_image")
      .length,
    inputFiles: partsOf(items).filter((part) => part.type === "input_file")
      .length,
    largestImageChars: Math.max(
      0,
      ...partsOf(items).map((part) => part.image_url?.length ?? 0)
    ),
  };
}

export type WireRecord = ReturnType<typeof outlineOf> & {
  readonly at: number;
  /** Which of the strings a test planted were anywhere in this request. */
  readonly planted: readonly string[];
  /** Which of the strings a test watches for were in it, such as a line of a prompt. */
  readonly watched: readonly string[];
  /**
   * A call the server makes off the path a reply takes, such as the look back after a turn or a
   * background worker's. Nothing a test asks of the proxy touches one, and what counts a turn's
   * calls leaves it out (`turnCalls`).
   */
  readonly background: boolean;
  readonly host: string;
  readonly path: string;
  readonly method: string;
  readonly status: number;
  readonly injected: boolean;
  readonly firstByteMs: number;
  readonly totalMs: number;
  readonly inputTokens?: number | undefined;
  readonly cachedTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
};

interface Injection {
  /** How many matching requests to fail. */
  remaining: number;
  readonly status: number;
  readonly pathSuffix?: string;
  /** Fail only this model. Unset with `firstModelOnly`: whichever comes first. */
  model?: string | undefined;
  /** Keeps a test off any model's name: whatever the route tries first is the one down. */
  readonly firstModelOnly?: boolean;
}

/** A vendor's whole answer when the model chose to say nothing. */
function emptyReplyEvents(model: string) {
  const response = {
    id: "resp_injected",
    created_at: 1_793_796_392,
    model,
    object: "response",
    service_tier: null,
  };
  const events = [
    {
      type: "response.created",
      response: { ...response, status: "in_progress", output: [] },
    },
    {
      type: "response.completed",
      response: {
        ...response,
        status: "completed",
        output: [],
        usage: {
          input_tokens: 0,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 0,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 0,
        },
      },
    },
  ];
  return events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
}

function usageFrom(tail: string) {
  const last = (pattern: RegExp) => {
    const value = [...tail.matchAll(pattern)].at(-1)?.[1];
    return value === undefined ? undefined : Number(value);
  };
  return {
    inputTokens: last(/"input_tokens":(\d+)/gu),
    cachedTokens: last(/"cached_tokens":(\d+)/gu),
    outputTokens: last(/"output_tokens":(\d+)/gu),
  };
}

/**
 * Reads WebSocket frames as they pass, a client's unmasked, and hands on each whole text message.
 * Nothing is changed on the way: the bytes themselves go on as they came.
 */
function textMessages(onText: (text: string) => void) {
  let buffered = Buffer.alloc(0);
  let pieces: Buffer[] = [];
  let inText = false;
  return (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (;;) {
      if (buffered.length < 2) return;
      const first = buffered.readUInt8(0);
      const second = buffered.readUInt8(1);
      let length = second & 0x7f;
      let at = 2;
      if (length === 126) {
        if (buffered.length < 4) return;
        length = buffered.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (buffered.length < 10) return;
        length = Number(buffered.readBigUInt64BE(2));
        at = 10;
      }
      const masked = (second & 0x80) !== 0;
      const mask = masked ? buffered.subarray(at, at + 4) : undefined;
      if (masked) at += 4;
      if (buffered.length < at + length) return;
      const payload = Buffer.from(buffered.subarray(at, at + length));
      buffered = buffered.subarray(at + length);
      if (mask) {
        for (let index = 0; index < payload.length; index += 1) {
          payload.writeUInt8(
            payload.readUInt8(index) ^ mask.readUInt8(index % 4),
            index
          );
        }
      }
      const opcode = first & 0x0f;
      // A text message starts with 1 and may go on in pieces (0); anything else is not one.
      if (opcode === 0x1) {
        inText = true;
        pieces = [];
      } else if (opcode !== 0x0) {
        if (opcode === 0x2) inText = false;
        continue;
      }
      if (!inText) continue;
      pieces.push(payload);
      if ((first & 0x80) !== 0) {
        inText = false;
        onText(Buffer.concat(pieces).toString("utf8"));
        pieces = [];
      }
    }
  };
}

interface ForcedDecision {
  readonly route: string;
  readonly reaction?: string;
}

/** What only `TraceProxy.mark` puts on a mark, so a bare count cannot pass for one. */
const takenByTheProxy: unique symbol = Symbol("a wire mark");

/**
 * A point to read what a turn put on the wire from: how many records had landed, and when it was
 * taken (epoch ms, this process's clock, as a record's `at` is). A record lands when its call ENDS
 * and carries when it STARTED, so a count alone reads a call an earlier turn started and the vendor
 * finished late as one of this turn's: the losing hedge copy (decision SS3) of the turn before,
 * which the server had stopped reading, landed 1.2 s after the v0.33.23 gate's crisis scenario took
 * its count, and its 115 tools failed "with its tools off" (decision SIM1). Take it BEFORE the
 * action whose calls it reads, so none of them can start ahead of it: never widen it with slack.
 */
export interface WireMark {
  /** How many records had landed when it was taken: none of those is after it. */
  readonly index: number;
  /** When it was taken: a call that started before it is not after it, wherever it landed. */
  readonly at: number;
  readonly [takenByTheProxy]: true;
}

/** The calls started at or after `since` (epoch ms, as `at` is), in the order they landed. */
export function startedSince<TRecord extends WireRecord>(
  records: readonly TRecord[],
  since: number
) {
  return records.filter((record) => record.at >= since);
}

/** The records after a mark: landed after its count, and started at or after its time (SIM1). */
function recordsSince<TRecord extends WireRecord>(
  records: readonly TRecord[],
  mark: WireMark
) {
  return startedSince(records.slice(mark.index), mark.at);
}

export interface TraceProxy {
  readonly origin: string;
  readonly records: WireRecord[];
  /**
   * A mark to read this turn's calls from (`since`), taken before the action that makes them. A
   * count of `records` is not one: a call that ended after it may have started long before it.
   */
  mark(): WireMark;
  /** The records after a mark: the calls that started at or after it (`recordsSince`, SIM1). */
  since(mark: WireMark): WireRecord[];
  /**
   * Answer triage with this route instead of asking the vendor, and the questions it does not
   * answer that a turn reads before acting as a careful reader would (`carefulReadingsOf`).
   * Undefined to stop.
   */
  forceDecision(answer: ForcedDecision | undefined): void;
  /** Fail the next `count` matching requests with this status. */
  inject(injection: Omit<Injection, "remaining"> & { count: number }): void;
  clearInjections(): void;
  /** The next model call answers with nothing at all, as if it chose silence. */
  injectEmptyReply(): void;
  /**
   * Hold the next model response back until the returned function is called, so a test
   * can act while it is in flight. `reached` resolves once the vendor has finished
   * answering, or with `afterTextEvents`, once that many pieces of text have gone through.
   * The route model keeps a word back until the next piece shows where it ends, so it takes
   * more than one before the framework has seen anything.
   */
  holdNextResponse(options?: {
    readonly afterTextEvents?: number;
    /** How many calls in a row to hold. A call with no first byte gets a second try. */
    readonly tries?: number;
  }): {
    readonly reached: Promise<undefined>;
    readonly release: () => void;
  };
  /** Let go of a held response, whoever held it, so one scenario's hold never outlives it. */
  releaseHold(): void;
  /** How many calls a turn waits on are still under way, the ones made after a turn left out. */
  turnCallsInFlight(): number;
  /**
   * Whether the look back after a turn (`lookBack`) has no call under way and none ended in the
   * last `lookBackStepMs`. Its last step (`mayBeKeptUnasked`, from `agent/lib/memory/occasions.ts`
   * and `open-loops.ts`) asks a question its markers do not name, tens of milliseconds after its own
   * calls end, so a scenario that starts once the turns alone are quiet reads that question as its
   * own: the v0.33.39 final gate's reaction "heard" a look back's `asked_to_remember` that started
   * 52 ms after its note-taker ended (decision GHY1).
   */
  lookBackSettled(): boolean;
  /** The next model response drops its connection once some text has gone through. */
  breakNextResponse(): void;
  /**
   * The next model call is answered with this and never reaches the vendor, for a tool a real
   * model will not reliably ask for, when what is being tested is what happens around it.
   */
  scriptNextResponse(answer: (model: string) => string): void;
  close(): Promise<void>;
}

/**
 * A call with no first byte in 3.5 s gets a second try on the same model, which depends only on
 * the vendor's minute, and one turn's model call is still one call to what counts them. Only
 * the same input, on the same model, that far apart and neither of them failing, is one of those.
 */
/** No tool can be called: `tool_choice: none`, or no tool on the request at all (decision IC1). */
export function hasToolsOff(record: WireRecord | undefined) {
  if (!record) return false;
  return (
    record.toolChoice === "none" ||
    ((record.toolNames?.length ?? 0) === 0 && record.toolChoice === undefined)
  );
}

/** A turn's own calls: the ones a person waits on, with what runs after a turn left out. */
export function turnCalls<TRecord extends WireRecord>(
  records: readonly TRecord[]
) {
  return records.filter((record) => !record.background);
}

/**
 * The calls with each one's second copy left out: the retry of a call with no first byte, 3.4 to
 * 4.5 s after it, and the hedge (decision SS3), a copy of a reply or coordinator call that has had
 * no first byte by `routeHedges` (2.5 s), started within a second of that, the same request again.
 * A scenario that holds a response past 2.5 s gets the hedge, so counting it as a second call made
 * "two model calls" a matter of timing.
 */
export function withoutSecondTries<TRecord extends WireRecord>(
  records: readonly TRecord[]
) {
  const hedgeAfterMs = Math.min(routeHedges.reply, routeHedges.coordinator);
  return records.filter(
    (record, index) =>
      !records.slice(0, index).some((earlier) => {
        const gap = record.at - earlier.at;
        // Either may end first, and a record lands when its call ends.
        const [first, copy] = gap >= 0 ? [earlier, record] : [record, earlier];
        return (
          ((gap >= 3400 && gap <= 4500) ||
            (record.path.endsWith("/responses") &&
              ((Math.abs(gap) >= hedgeAfterMs &&
                Math.abs(gap) <= hedgeAfterMs + 1000) ||
                hedgeCopyOf(first, copy, hedgeAfterMs)))) &&
          earlier.path === record.path &&
          earlier.model === record.model &&
          earlier.inputChars === record.inputChars &&
          earlier.status === 200 &&
          record.status === 200
        );
      })
  );
}

/**
 * Whether a call is the hedge copy of one that started before it (decision SS3) by what makes one:
 * it started at the hedge line or after, while the first had not had its first byte. The line moves
 * with a call's extra time for a long prompt (`scaledFor`) and a loaded machine fires its timer
 * late, so a copy past the line plus a second was counted as a second call ("telegram:
 * provider-style retry", and one call: 2). A call started after the first's first byte is never
 * its copy.
 */
function hedgeCopyOf(
  first: Pick<WireRecord, "at" | "firstByteMs" | "totalMs">,
  copy: Pick<WireRecord, "at">,
  hedgeAfterMs: number
) {
  const gap = copy.at - first.at;
  const stillWaiting =
    first.firstByteMs > 0 ? gap < first.firstByteMs : gap < first.totalMs;
  return gap >= hedgeAfterMs && stillWaiting;
}

/** A request's own words, byte for byte, as one key: a copy of a call sends the same. */
function requestKey(body: Buffer) {
  return createHash("sha256").update(body).digest("hex");
}

interface Hold {
  readonly reached: PromiseWithResolvers<undefined>;
  readonly released: PromiseWithResolvers<undefined>;
  readonly afterTextEvents: number;
  tries: number;
  /** Let go: a copy of the call it caught that comes after goes as any call does. */
  done: boolean;
}

const hopHeaders: ReadonlySet<string> = new Set([
  "host",
  "connection",
  "content-length",
]);

const stepTraceBody = z.object({ input: z.array(z.json()) });

/**
 * One model request's `input`, as a line `eval:steps --runs` reads (STC5). Each request repeats the
 * run so far, so the scorer keeps the last one of a turn. A body that is not a responses request
 * with an input list is left out.
 */
export function stepTraceLine(path: string, body: Buffer, at: number) {
  if (!path.split("?")[0]?.endsWith("/responses")) return undefined;
  try {
    const parsed = stepTraceBody.safeParse(JSON.parse(body.toString("utf8")));
    return parsed.success
      ? `${JSON.stringify({ id: String(at), input: parsed.data.input })}\n`
      : undefined;
  } catch {
    return undefined;
  }
}

function keepStepTrace(file: string, path: string, body: Buffer, at: number) {
  const line = stepTraceLine(path, body, at);
  if (line !== undefined) appendFileSync(file, line);
}

/**
 * How long after the look back's last call ended its next step may still start one (`lookBackSettled`):
 * 52 ms under the v0.33.39 final gate's load, between its note-taker's end and the question after it,
 * which reads only the database in between. A wait, not a proof: the question, once started, is a
 * turn's call in flight, which `turnCallsInFlight` sees.
 */
const lookBackStepMs = 1000;

export async function startTraceProxy(options: {
  readonly logPath?: string;
  /**
   * Hosts a fake answers, for a vendor nobody here may really call. What goes to one is
   * for that fake to report, so `records` stays what really left this machine.
   */
  readonly fakes?: Readonly<Record<string, typeof fetch>>;
  /** Strings a test planted. Each record says which it held, and holds none of them. */
  readonly planted?: readonly string[];
  /** Strings to note the presence of, which nothing else treats as a leak. */
  readonly watch?: readonly string[];
  /** What marks a call as one made off a turn's path. See `background`. */
  readonly background?: readonly string[];
  /** What marks a call of the look back after a turn. See `lookBackSettled`. */
  readonly lookBack?: readonly string[];
  /** What a run may spend on a real vendor. See `scripts/lib/live-budget.ts`. */
  readonly budget?: LiveBudget;
  /**
   * Where to keep each model request's wire `input`, one `{ id, input }` line per request, for
   * `pnpm eval:steps --runs <file>` to score the run's steps offline (VR item 4, STC5). Made-up
   * people only, so it may keep their words. Off unless a run names a file.
   */
  readonly stepTracePath?: string | undefined;
}): Promise<TraceProxy> {
  const records: WireRecord[] = [];
  let injections: Injection[] = [];
  let forcedDecision: ForcedDecision | undefined;
  let hold: Hold | undefined;
  /**
   * The call the last hold caught, by its very request, so a copy of it while it is held (the hedge,
   * decision SS3, sends the same request again) is held with it.
   */
  let caught:
    | { readonly hold: Hold; readonly request: string; readonly path: string }
    | undefined;
  let emptyReplyPending = false;
  let breakPending = false;
  const scripted: ((model: string) => string)[] = [];

  const record = (entry: WireRecord) => {
    records.push(entry);
    if (options.logPath) {
      appendFileSync(options.logPath, `${JSON.stringify(entry)}\n`);
    }
  };

  async function answerFromFake(
    fake: typeof fetch,
    target: string,
    request: IncomingMessage,
    body: Buffer,
    response: ServerResponse
  ) {
    try {
      const headers = new Headers();
      for (const [name, values] of Object.entries(request.headersDistinct)) {
        if (values && !hopHeaders.has(name)) {
          headers.set(name, values.join(", "));
        }
      }
      const upstream = await fake(target, {
        method: request.method ?? "POST",
        headers,
        body: body.length > 0 ? new Uint8Array(body) : undefined,
      });
      response.writeHead(upstream.status, {
        "content-type":
          upstream.headers.get("content-type") ?? "application/octet-stream",
      });
      if (upstream.body) {
        for await (const chunk of upstream.body) response.write(chunk);
      }
      response.end();
    } catch {
      response.destroy();
    }
  }

  async function forward(
    request: IncomingMessage,
    body: Buffer,
    response: ServerResponse
  ) {
    const started = Date.now();
    const url = request.url ?? "/";
    const slash = url.indexOf("/", 1);
    const host = url.slice(1, slash === -1 ? undefined : slash);
    const path = slash === -1 ? "/" : url.slice(slash);
    const fake = options.fakes?.[host];
    if (fake) {
      await answerFromFake(
        fake,
        `https://${host}${path}`,
        request,
        body,
        response
      );
      return;
    }
    const outline = outlineOf(body);
    if (options.stepTracePath !== undefined) {
      keepStepTrace(options.stepTracePath, path, body, started);
    }
    const sentText = body.toString("latin1");
    const base = {
      at: started,
      host,
      path: loggablePath(path),
      method: request.method ?? "POST",
      planted: (options.planted ?? []).filter((text) =>
        sentText.includes(text)
      ),
      watched: (options.watch ?? []).filter((text) => sentText.includes(text)),
      background: (options.background ?? []).some((text) =>
        sentText.includes(text)
      ),
      ...outline,
    };
    // What a test does to the next call is meant for a turn's, never for one made after it.
    const testable = !base.background;

    if (testable && forcedDecision && path.endsWith("/decisions")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          answers: [
            {
              type: "choice",
              name: "route",
              choice: forcedDecision.route,
              confidence: 1,
            },
            {
              type: "choice",
              name: "reaction",
              choice: forcedDecision.reaction ?? "none",
              confidence: 1,
            },
            ...carefulReadingsOf(body, forcedDecision),
          ],
          usage: { input_tokens: 0, output_tokens: 0 },
        })
      );
      record({
        ...base,
        status: 200,
        injected: true,
        firstByteMs: 0,
        totalMs: Date.now() - started,
      });
      return;
    }

    const answer =
      testable && path.endsWith("/responses") ? scripted.shift() : undefined;
    if (answer) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(answer(outline.model ?? "unknown"));
      record({
        ...base,
        status: 200,
        injected: true,
        firstByteMs: 0,
        totalMs: Date.now() - started,
      });
      return;
    }

    if (testable && emptyReplyPending && path.endsWith("/responses")) {
      emptyReplyPending = false;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(emptyReplyEvents(outline.model ?? "unknown"));
      record({
        ...base,
        status: 200,
        injected: true,
        firstByteMs: 0,
        totalMs: Date.now() - started,
      });
      return;
    }

    const injection = injections.find(
      (item) =>
        testable &&
        item.remaining > 0 &&
        (!item.pathSuffix || path.endsWith(item.pathSuffix)) &&
        (!item.model || item.model === outline.model)
    );
    if (injection) {
      injection.remaining -= 1;
      if (injection.firstModelOnly) injection.model ??= outline.model;
      response.writeHead(injection.status, {
        "content-type": "application/json",
      });
      response.end(
        JSON.stringify({
          error: { message: "Injected by the test.", type: "server_error" },
        })
      );
      record({
        ...base,
        status: injection.status,
        injected: true,
        firstByteMs: 0,
        totalMs: Date.now() - started,
      });
      return;
    }

    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (hopHeaders.has(name)) continue;
      const single = z.string().safeParse(value);
      if (single.success) headers.set(name, single.data);
    }
    let firstByteMs = 0;
    let tail = "";
    const held = testable && path.endsWith("/responses") ? hold : undefined;
    if (held) {
      held.tries -= 1;
      if (held.tries === 0) hold = undefined;
      caught = { hold: held, request: requestKey(body), path };
    }
    // A copy of the call a hold caught, while it is held (the hedge at 2.5 s, decision SS3): held
    // with it, whole, as a slow vendor is slow for both. Let through, the copy's answer reached the
    // server before the newer message a stale-reply scenario sends, so its premise never held under
    // load ("imessage: stale reply", two model calls, got 1).
    const copyOf =
      held === undefined &&
      testable &&
      path.endsWith("/responses") &&
      caught !== undefined &&
      !caught.hold.done &&
      caught.path === path &&
      caught.request === requestKey(body)
        ? caught.hold
        : undefined;
    const breakHere = testable && breakPending && path.endsWith("/responses");
    if (breakHere) breakPending = false;
    try {
      const send = options.budget ? options.budget.asVendor(fetch) : fetch;
      const upstream = await send(`https://${host}${path}`, {
        method: request.method,
        headers,
        body: body.length > 0 ? new Uint8Array(body) : undefined,
      });
      // The whole answer is read first, then released: a reply that had finished when
      // something newer arrived.
      const chunks: Uint8Array[] = [];
      const holdWhole = held?.afterTextEvents === 0 || copyOf !== undefined;
      if (holdWhole) {
        if (upstream.body) {
          for await (const chunk of upstream.body) chunks.push(chunk);
        }
        held?.reached.resolve(undefined);
        await (held ?? copyOf)?.released.promise;
      }
      response.writeHead(upstream.status, {
        "content-type":
          upstream.headers.get("content-type") ?? "application/json",
      });
      const pass = (chunk: Uint8Array) => {
        firstByteMs ||= Date.now() - started;
        response.write(chunk);
        tail = (tail + Buffer.from(chunk).toString("latin1")).slice(-8000);
      };
      for (const chunk of chunks) pass(chunk);
      let textEventsLeft = held?.afterTextEvents ?? 0;
      if (upstream.body && !holdWhole) {
        for await (const chunk of upstream.body) {
          const bytes = Buffer.from(chunk);
          const textAt = bytes.indexOf("response.output_text.delta");
          if (breakHere && textAt !== -1) {
            // Text flowed, and then the connection went away with no ending.
            const eventEnd = bytes.indexOf("\n\n", textAt);
            pass(eventEnd === -1 ? bytes : bytes.subarray(0, eventEnd + 2));
            await new Promise((resolve) => {
              setTimeout(resolve, 30);
            });
            response.destroy();
            record({
              ...base,
              status: 200,
              injected: true,
              firstByteMs,
              totalMs: Date.now() - started,
            });
            return;
          }
          if (textEventsLeft === 0 || textAt === -1) {
            pass(chunk);
            continue;
          }
          // Up to the end of the last event wanted, in case the whole answer came in one read.
          let cut = 0;
          let nextText = textAt;
          while (nextText !== -1 && textEventsLeft > 0) {
            const eventEnd = bytes.indexOf("\n\n", nextText);
            cut = eventEnd === -1 ? bytes.length : eventEnd + 2;
            textEventsLeft -= 1;
            nextText = bytes.indexOf("response.output_text.delta", cut);
          }
          if (textEventsLeft > 0) {
            pass(chunk);
            continue;
          }
          pass(bytes.subarray(0, cut));
          held?.reached.resolve(undefined);
          await held?.released.promise;
          if (cut < bytes.length) pass(bytes.subarray(cut));
        }
      }
      response.end();
      record({
        ...base,
        status: upstream.status,
        injected: false,
        firstByteMs,
        totalMs: Date.now() - started,
        ...usageFrom(tail),
      });
    } catch (cause) {
      // Why a call never reached the vendor, once in the run's output: a 502 of our own says
      // nothing else (the whole-system part's every reply failed this way, 2026-12-01).
      process.stderr.write(
        `trace proxy: ${request.method ?? "POST"} ${host}${loggablePath(path)} did not reach the vendor: ${cause instanceof Error ? `${cause.name}: ${cause.message}${cause.cause instanceof Error ? ` (${cause.cause.message})` : ""}` : "unknown"}\n`
      );
      response.writeHead(502);
      response.end();
      record({
        ...base,
        status: 502,
        injected: false,
        firstByteMs,
        totalMs: Date.now() - started,
      });
    }
  }

  /** The sockets going through now, which closing the proxy ends: an upgraded one outlives it. */
  const tunnels = new Set<Duplex>();

  /**
   * A vendor's socket, such as the speech model's (FI8), taken to the real host and back,
   * byte for byte, with no compression asked for so its messages can be read on the way. It is
   * on the wire record like any call, the words it carried checked for what a test planted, and
   * what the vendor said it used counted on the live budget. A fake answers fetch, not a socket,
   * so a host with one, a budget that is spent and a host that refused the key are each refused.
   */
  function tunnel(request: IncomingMessage, client: Duplex, head: Buffer) {
    const started = Date.now();
    const url = request.url ?? "/";
    const slash = url.indexOf("/", 1);
    const host = url.slice(1, slash === -1 ? undefined : slash);
    const path = slash === -1 ? "/" : url.slice(slash);
    const model =
      new URL(path, "https://socket.invalid").searchParams.get("model") ??
      undefined;
    const sent: string[] = [];
    let done = "";
    let status = 502;
    let firstByteMs = 0;
    let finished = false;
    tunnels.add(client);
    const finish = () => {
      if (finished) return;
      finished = true;
      tunnels.delete(client);
      const sentText = sent.join("\n");
      const usage = usageFrom(done);
      record({
        at: started,
        host,
        path: loggablePath(path),
        // Not a page read: it carries words to the vendor, as a POST does.
        method: "WEBSOCKET",
        planted: (options.planted ?? []).filter((text) =>
          sentText.includes(text)
        ),
        watched: (options.watch ?? []).filter((text) =>
          sentText.includes(text)
        ),
        background: (options.background ?? []).some((text) =>
          sentText.includes(text)
        ),
        status,
        injected: false,
        firstByteMs,
        totalMs: Date.now() - started,
        ...usage,
      });
      if (usage.outputTokens !== undefined) {
        options.budget?.note({ model, ...usage });
      }
    };
    const refuse = (code: number) => {
      status = code;
      client.end(
        `HTTP/1.1 ${String(code)} Refused\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`
      );
      finish();
    };
    if (options.fakes?.[host] !== undefined) {
      refuse(502);
      return;
    }
    if (options.budget?.reached()) {
      refuse(429);
      return;
    }
    if (options.budget?.refusedKeys().has(host)) {
      refuse(401);
      return;
    }
    // A host is a name, with a port only where it is not 443.
    const named = new URL(`https://${host}`);
    const connection: ConnectionOptions = {
      host: named.hostname,
      port: Number(named.port || 443),
      ALPNProtocols: ["http/1.1"],
    };
    // A name goes as the server's name; an address cannot be one.
    if (isIP(named.hostname) === 0) connection.servername = named.hostname;
    const upstream = connectTls(connection);
    tunnels.add(upstream);
    const fromClient = textMessages((text) => {
      sent.push(text);
    });
    const fromVendor = textMessages((text) => {
      if (/"type":\s*"response\.done"/u.test(text)) done = text;
      if (/insufficient_quota|billing_hard_limit/u.test(text)) {
        options.budget?.noteQuotaGone();
      }
    });
    let handshake: Buffer | undefined = Buffer.alloc(0);
    upstream.on("data", (chunk: Buffer) => {
      firstByteMs ||= Date.now() - started;
      client.write(chunk);
      if (handshake === undefined) {
        fromVendor(chunk);
        return;
      }
      handshake = Buffer.concat([handshake, chunk]);
      const end = handshake.indexOf("\r\n\r\n");
      if (end === -1) return;
      status = Number(
        /^HTTP\/1\.1 (\d{3})/u.exec(handshake.toString("latin1"))?.[1] ?? 502
      );
      if (status === 401) options.budget?.noteKeyRefused(host);
      const rest = handshake.subarray(end + 4);
      handshake = undefined;
      if (rest.length > 0) fromVendor(rest);
    });
    client.on("data", (chunk: Buffer) => {
      upstream.write(chunk);
      fromClient(chunk);
    });
    const end = () => {
      tunnels.delete(upstream);
      upstream.destroy();
      client.destroy();
      finish();
    };
    upstream.on("close", end);
    client.on("close", end);
    upstream.on("error", end);
    client.on("error", end);
    const headerLines = Object.entries(request.headersDistinct).flatMap(
      ([name, values]) =>
        name === "host" || name === "sec-websocket-extensions" || !values
          ? []
          : values.map((value) => `${name}: ${value}`)
    );
    upstream.write(
      `${request.method ?? "GET"} ${path} HTTP/1.1\r\nhost: ${host}\r\n${headerLines.join("\r\n")}\r\n\r\n`
    );
    if (head.length > 0) {
      upstream.write(head);
      fromClient(head);
    }
  }

  let inFlight = 0;
  let lookBackInFlight = 0;
  let lookBackEndedAt = 0;
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      const text = body.toString("latin1");
      const counted = !(options.background ?? []).some((marker) =>
        text.includes(marker)
      );
      const lookBack = (options.lookBack ?? []).some((marker) =>
        text.includes(marker)
      );
      if (counted) inFlight += 1;
      if (lookBack) lookBackInFlight += 1;
      void forward(request, body, response).finally(() => {
        if (counted) inFlight -= 1;
        if (lookBack) {
          lookBackInFlight -= 1;
          lookBackEndedAt = Date.now();
        }
      });
    });
  });

  server.on(
    "upgrade",
    (request: IncomingMessage, client: Duplex, head: Buffer) => {
      tunnel(request, client, head);
    }
  );

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z.object({ port: z.number() }).parse(server.address());

  return {
    origin: `http://127.0.0.1:${String(port)}`,
    records,
    mark: () => ({
      index: records.length,
      at: Date.now(),
      [takenByTheProxy]: true,
    }),
    since: (mark) => recordsSince(records, mark),
    forceDecision(answer) {
      forcedDecision = answer;
    },
    inject({ count, ...injection }) {
      injections.push({ ...injection, remaining: count });
    },
    clearInjections() {
      injections = [];
    },
    injectEmptyReply() {
      emptyReplyPending = true;
    },
    releaseHold() {
      const held = hold;
      hold = undefined;
      for (const each of [held, caught?.hold]) {
        if (each === undefined) continue;
        each.done = true;
        each.released.resolve(undefined);
      }
    },
    turnCallsInFlight: () => inFlight,
    lookBackSettled: () =>
      lookBackInFlight === 0 && Date.now() - lookBackEndedAt >= lookBackStepMs,
    breakNextResponse() {
      breakPending = true;
    },
    scriptNextResponse(answer) {
      scripted.push(answer);
    },
    holdNextResponse(holdOptions) {
      const next: Hold = {
        reached: Promise.withResolvers<undefined>(),
        released: Promise.withResolvers<undefined>(),
        afterTextEvents: holdOptions?.afterTextEvents ?? 0,
        tries: holdOptions?.tries ?? 1,
        done: false,
      };
      hold = next;
      return {
        reached: next.reached.promise,
        release: () => {
          if (hold === next) hold = undefined;
          next.done = true;
          next.released.resolve(undefined);
        },
      };
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const open of tunnels) open.destroy();
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}
