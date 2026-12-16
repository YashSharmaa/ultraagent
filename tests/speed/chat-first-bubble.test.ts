/**
 * C1 of the beta-one plan (fix-list F14, reply speed): a plain reply's first bubble when it settles,
 * not when the whole reply is done. Decisions BOB2 to BOB4.
 *
 * Step 1, the shadow mark, changes nothing that is sent: the reply route's held stream reports
 * `first_bubble_settled`, a time and never words, the moment its text first holds a settled first
 * bubble (`firstBubbleOf`) that is not the work sentinel and claims nothing kept, impossible or
 * done. Today the route reports no such thing, so the cases marked "fails today" fail; the guards
 * beside them pass today and must still pass once step 1 is built.
 *
 * C1's conditions (plan section 2): for a turn whose first bubble had settled, the lane counts the
 * re-runs, failovers and refusals that came after it, so the mark has to come before each of those
 * in the route's own observations. Those cases fail today too.
 *
 * Step 2 (the bubble actually sent early on the chat route, behind `chatFirstBubbleEarly`) is built
 * only on its condition. Its one case that can run today, at the first-bubble sender, fails today;
 * the cases that need the route to let a held reply's first bubble through cannot be driven
 * without step 2's code, and wait on `stepTwoBuilt`.
 *
 * Made-up words only. No vendor, no network.
 */
import { describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { z } from "zod";
import { bubbleCap } from "@config/settings";
import { llmRouteSpecSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import type { ModelObservation } from "@core/ports/llm";
import { workSentinel } from "@core/ports/llm";
import { createRouteModel } from "@core/ports/llm-route/model";
import type { RoutePart, RouteRuntime } from "@core/ports/llm-route/model";
import { firstBubbleOf } from "@core/turn/style-guard";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { burstNote } from "@tests/helpers/turn-notes";

/**
 * Set once C1 step 1 (the `first_bubble_settled` shadow mark) was built (phase B1, 2026-11-19).
 * The cold verifier sets it back on a tree without the mark and watches the "fails today" cases
 * fail.
 */
const stepOneBuilt = true;

/**
 * Set once C1 step 2 was built (phase B1, 2026-11-19, behind `chatFirstBubbleEarly`, decision
 * BOB12). The cold verifier sets it back on a tree without it and watches its cases fail.
 */
const stepTwoBuilt = true;

const usage = { inputTokens: { total: 900 }, outputTokens: { total: 60 } };

/** One step of a vendor's stream: a part, a pause before the next, or the stream failing. */
type Step =
  | { readonly kind: "part"; readonly part: RoutePart }
  | { readonly kind: "wait"; readonly ms: number }
  | { readonly kind: "fail" };

/** A part in the shape a vendor adapter hands over: plain data with its type. */
type WirePart = RoutePart & Readonly<Record<string, JsonValue>>;

const part = (value: WirePart): Step => ({ kind: "part", part: value });
const fail: Step = { kind: "fail" };

const finish = (unified = "stop") =>
  part({ type: "finish", finishReason: { unified }, usage });

/** Words as the model writes them, each followed by a pause. */
interface Piece {
  readonly words: string;
  readonly waitMs: number;
}

const textOf = (pieces: readonly Piece[]) =>
  pieces.map(({ words }) => words).join("");

/** A text part of these pieces, as a vendor streams it. */
const text = (pieces: readonly Piece[]) => [
  part({ type: "text-start", id: "t" }),
  ...pieces.flatMap((piece): Step[] => [
    part({ type: "text-delta", id: "t", delta: piece.words }),
    { kind: "wait", ms: piece.waitMs },
  ]),
  part({ type: "text-end", id: "t" }),
];

const once = (words: string): readonly Piece[] => [{ words, waitMs: 0 }];

/** A vendor's stream, one part at a time, with the pauses a real one has between them. */
function timedStream(steps: readonly Step[], signal?: AbortSignal) {
  const queue = [...steps];
  return new ReadableStream<RoutePart>({
    async pull(controller) {
      for (;;) {
        if (signal?.aborted === true) {
          controller.error(new DOMException("Stopped.", "AbortError"));
          return;
        }
        const step = queue.shift();
        if (step === undefined) {
          controller.close();
          return;
        }
        if (step.kind === "wait") {
          // oxlint-disable-next-line eslint/no-await-in-loop -- A stream's parts come one at a time.
          await new Promise((resolve) => {
            setTimeout(resolve, step.ms);
          });
          continue;
        }
        if (step.kind === "fail") {
          controller.error(new Error("The connection was reset."));
          return;
        }
        controller.enqueue(step.part);
        return;
      }
    },
  });
}

/** A reply of two bubbles, written over about 200 ms, whose first bubble settles about halfway. */
const firstWords = "Yes, 3pm works for the call with Sam.";
const twoBubbles: readonly Piece[] = [
  { words: "Yes, 3pm works ", waitMs: 20 },
  { words: "for the call with Sam.", waitMs: 20 },
  { words: "\n\nI moved the dentist ", waitMs: 20 },
  { words: "to Thursday at 10.", waitMs: 20 },
  { words: " The reminder goes ", waitMs: 60 },
  { words: "the night before.", waitMs: 60 },
];
const twoBubblesText = textOf(twoBubbles);

/**
 * The same shape with no digit and no number word in it. The route's output guard holds a reply
 * from its first digit or number word to the end of its part, which keeps card details out of the
 * framework's rows and is never loosened (decision BOB13), so only a first bubble with none can go
 * early: C1 step 2's route cases need this one. Its rest claims nothing done either, which would end
 * the reply at its first bubble (`claimsDoneInWords`).
 */
const plainWords = "Yes, that works for the call with Sam.";
const plainBubbles: readonly Piece[] = [
  { words: "Yes, that works ", waitMs: 20 },
  { words: "for the call with Sam.", waitMs: 20 },
  { words: "\n\nThe dentist is on ", waitMs: 20 },
  { words: "Thursday morning.", waitMs: 20 },
  { words: " Want the afternoon ", waitMs: 60 },
  { words: "kept clear?", waitMs: 60 },
];
const plainBubblesText = textOf(plainBubbles);

interface Script {
  /** One for each time the route opens a stream, in order. */
  readonly streams: readonly (readonly Step[])[];
  /** C1 step 2: the agent asked for the settled first bubble to go early. */
  readonly release?: boolean;
  /** A second copy of a call with no first byte by then (the hedge). */
  readonly hedgeAfterMs?: number;
  /** The route a held reply is re-run on has no tools either (a crisis pause's, PSC3). */
  readonly toolsOff?: boolean;
  /** The vendor marks a refusal in its raw events (`{ refusal: true }` here). */
  readonly refusalChunks?: boolean;
  /** What the turn's replies already sent, as the agent read it from the record (BOV10). */
  readonly alreadySaid?: readonly string[];
  /** The call's history, where a case needs more than one message from the person. */
  readonly prompt?: CallPrompt;
}

/** A call's history, in the framework's own shape. */
type CallPrompt = Parameters<
  ReturnType<typeof createRouteModel>["doStream"]
>[0]["prompt"];

/** What one opened stream was asked: its prompt, as the fake vendor received it. */
interface Asked {
  readonly prompt: readonly {
    readonly role: string;
    readonly content: unknown;
  }[];
}

interface Seen {
  readonly type: ModelObservation["type"];
  readonly at: number;
  readonly reason?: string | undefined;
  readonly released?: number | undefined;
}

/** A vendor's raw event that marks a refusal, in the fake's own shape. */
const refusalChunk = z.looseObject({ refusal: z.literal(true) });

/** Every part of one type the route handed over. */
const ofType = (parts: readonly { readonly part: RoutePart }[], type: string) =>
  parts.filter(({ part: one }) => one.type === type);

/** The chat route's model (tools off, so its reply is held whole), on a fake vendor. */
function chatRoute(script: Script) {
  const streams = [...script.streams];
  const observed: Seen[] = [];
  const opened: number[] = [];
  const asked: Asked[] = [];
  const inner = {
    specificationVersion: "v3",
    provider: "fake",
    modelId: "fake",
    supportedUrls: {},
    doStream: (
      call: { readonly abortSignal?: AbortSignal } & Partial<Asked>
    ) => {
      opened.push(performance.now());
      asked.push({ prompt: call.prompt ?? [] });
      // A stream that opens with a pause is a vendor slow to send its first byte.
      const [head, ...tail] = streams.shift() ?? [];
      if (head?.kind === "wait") {
        return new Promise<{ stream: ReadableStream<RoutePart> }>((resolve) => {
          setTimeout(() => {
            resolve({ stream: timedStream(tail, call.abortSignal) });
          }, head.ms);
        });
      }
      return Promise.resolve({
        stream: timedStream(
          head === undefined ? [] : [head, ...tail],
          call.abortSignal
        ),
      });
    },
    doGenerate: () => Promise.reject(new Error("The chat route streams.")),
  };
  const runtime: RouteRuntime = {
    vendor: {
      open: () => inner,
      prepare: ({ call }) => ({ call, degraded: [] }),
      bindingOptions: () => ({}),
      // Where the script says so, the vendor marks a refusal in a raw event of its own.
      isRefusalChunk: (raw: JsonValue) =>
        script.refusalChunks === true && refusalChunk.safeParse(raw).success,
    },
    market: "us",
    route: "reply",
    spec: llmRouteSpecSchema.parse({
      model: "fake",
      toolChoice: "none",
      hedgeAfterMs: script.hedgeAfterMs,
    }),
    // A held reply that asks for tools re-runs on the route with them.
    // The registry's words for the route's own notes (registry batch 6, PRG190).
    words: seedPrompts,
    toolsSpec: () =>
      llmRouteSpecSchema.parse(
        script.toolsOff === true
          ? { model: "fake", toolChoice: "none" }
          : { model: "fake" }
      ),
    now: () => performance.now(),
    observe: (observation: ModelObservation) => {
      observed.push({
        type: observation.type,
        at: observation.at,
        reason: "reason" in observation ? observation.reason : undefined,
        released:
          observation.type === "first_bubble_settled"
            ? observation.released
            : undefined,
      });
    },
    // The founders' shape, as the agent hands it in for a person's turn (BOB3).
    firstBubble: {
      allowance: "text",
      cap: bubbleCap,
      release: script.release,
      alreadySaid: script.alreadySaid,
    },
  };
  return { model: createRouteModel(runtime), observed, opened, asked };
}

/** Everything the route hands the framework, and when each part reached it. */
async function readAll(stream: ReadableStream<RoutePart>) {
  const parts: { readonly part: RoutePart; readonly at: number }[] = [];
  const reader = stream.getReader();
  /* oxlint-disable eslint/no-await-in-loop -- A stream is read one part at a time. */
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return parts;
    parts.push({ part: value, at: performance.now() });
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

async function run(script: Script, abortSignal?: AbortSignal) {
  const { model, observed, opened, asked } = chatRoute(script);
  const result = await model.doStream({
    prompt: script.prompt ?? [
      { role: "user", content: [{ type: "text", text: "made up" }] },
    ],
    abortSignal,
  });
  const parts = await readAll(result.stream);
  return { observed, parts, opened, asked };
}

/** When the first observation of this type came, as the route reports it. */
const at = (observed: readonly Seen[], type: string) =>
  observed.find((observation) => observation.type === type)?.at;

const textDelta = z.looseObject({
  type: z.literal("text-delta"),
  delta: z.string(),
});

const deltasOf = (parts: readonly { readonly part: RoutePart }[]) =>
  parts
    .map(({ part: one }) => textDelta.safeParse(one).data?.delta ?? "")
    .join("");

describe("the fixture", () => {
  it("settles a first bubble before the reply is whole, at the founders' cap", () => {
    // Up to the end of its line, the blank line included.
    expect(firstBubbleOf(twoBubblesText, "text", bubbleCap)?.trimEnd()).toBe(
      firstWords
    );
    expect(firstBubbleOf(twoBubblesText, "text")?.trimEnd()).toBe(firstWords);
    // Not yet while only the first sentence and the start of the second are written.
    expect(
      firstBubbleOf(`${firstWords}\n\nI moved the dentist `, "text", bubbleCap)
    ).toBeUndefined();
  });
});

describe("C1 step 1: the shadow mark on a held chat reply", () => {
  it.skipIf(!stepOneBuilt)(
    "fails today: a held reply of two bubbles reports first_bubble_settled before it finishes",
    async () => {
      const { observed } = await run({
        streams: [[...text(twoBubbles), finish()]],
      });
      const settled = at(observed, "first_bubble_settled");
      const finished = at(observed, "finished");
      expect(finished).toBeDefined();
      expect(settled).toBeDefined();
      // The rest took about 140 ms more to write, which is what step 2 would save.
      expect((finished ?? 0) - (settled ?? 0)).toBeGreaterThan(80);
      expect(settled ?? 0).toBeGreaterThan(at(observed, "first_text") ?? 0);
    }
  );

  it("guard: what the framework is handed is unchanged, the whole reply after it finished", async () => {
    const { observed, parts } = await run({
      streams: [[...text(twoBubbles), finish()]],
    });
    expect(deltasOf(parts)).toBe(twoBubblesText);
    const firstDelta = parts.find(({ part: one }) => one.type === "text-delta");
    // Held whole: no word reaches the framework before the model's last token (SP4).
    expect(firstDelta?.at ?? 0).toBeGreaterThanOrEqual(
      at(observed, "finished") ?? Number.POSITIVE_INFINITY
    );
  });

  it("guard: a reply of one bubble is never marked", async () => {
    const { observed } = await run({
      streams: [
        [
          ...text([
            { words: "Yes, 3pm ", waitMs: 20 },
            { words: "works.", waitMs: 0 },
          ]),
          finish(),
        ],
      ],
    });
    expect(at(observed, "finished")).toBeDefined();
    expect(at(observed, "first_bubble_settled")).toBeUndefined();
  });

  it("guard: a first bubble that claims it kept something is never marked", async () => {
    const { observed } = await run({
      streams: [
        [
          ...text([
            { words: "Noted, I'll remember Sam prefers mornings.", waitMs: 20 },
            { words: "\n\nI moved the dentist to Thursday at 10.", waitMs: 20 },
            { words: " The reminder goes the night before.", waitMs: 0 },
          ]),
          finish(),
        ],
        // The re-run with tools that a kept claim hands over to.
        [...text(once("Saved it.")), finish()],
      ],
    });
    expect(at(observed, "first_bubble_settled")).toBeUndefined();
  });

  it("guard: the work sentinel is never marked", async () => {
    const { observed } = await run({
      streams: [
        [...text(once(workSentinel)), finish()],
        [...text(once("Looking now.")), finish()],
      ],
    });
    expect(at(observed, "rerun_with_tools")).toBeDefined();
    expect(at(observed, "first_bubble_settled")).toBeUndefined();
  });
});

describe("C1's conditions: what came after a settled first bubble, in the route's own order", () => {
  it.skipIf(!stepOneBuilt)(
    "fails today: a rest that writes the work sentinel re-runs after the mark",
    async () => {
      const { observed } = await run({
        streams: [
          [
            ...text([...twoBubbles, { words: ` ${workSentinel}`, waitMs: 0 }]),
            finish(),
          ],
          [...text(once("Checking the calendar now.")), finish()],
        ],
      });
      const rerun = at(observed, "rerun_with_tools");
      expect(rerun).toBeDefined();
      expect(at(observed, "first_bubble_settled")).toBeLessThan(rerun ?? 0);
    }
  );

  it.skipIf(!stepOneBuilt)(
    "fails today: a rest that claims it kept something re-runs after the mark",
    async () => {
      const { observed } = await run({
        streams: [
          [
            ...text([
              ...twoBubbles,
              { words: " I've noted that Sam prefers mornings.", waitMs: 0 },
            ]),
            finish(),
          ],
          [...text(once("Saved.")), finish()],
        ],
      });
      const rerun = at(observed, "rerun_with_tools");
      expect(rerun).toBeDefined();
      expect(at(observed, "first_bubble_settled")).toBeLessThan(rerun ?? 0);
    }
  );

  it.skipIf(!stepOneBuilt)(
    "fails today: a stream that fails after the mark fails over after it",
    async () => {
      const { observed } = await run({
        streams: [
          // Cut after the second bubble's first sentence, once the first bubble has settled.
          [...text(twoBubbles.slice(0, 5)), fail],
          [...text(twoBubbles), finish()],
          [...text(twoBubbles), finish()],
        ],
      });
      // The route tried again, as it does today.
      expect(
        observed.some(({ type }) => type === "retry" || type === "failover")
      ).toBe(true);
      const settled = at(observed, "first_bubble_settled");
      expect(settled).toBeDefined();
      const after = observed.filter(
        (observation) =>
          (observation.type === "retry" || observation.type === "failover") &&
          observation.at > (settled ?? Number.POSITIVE_INFINITY)
      );
      expect(after.length).toBeGreaterThan(0);
    }
  );

  it.skipIf(!stepOneBuilt)(
    "fails today: a content-filter finish after the mark is told apart",
    async () => {
      const { observed } = await run({
        streams: [[...text(twoBubbles), finish("content-filter")]],
      });
      expect(at(observed, "first_bubble_settled")).toBeLessThan(
        at(observed, "finished") ?? 0
      );
    }
  );
});

/** The words the route released before the model finished, and everything it handed over. */
const early = (
  parts: readonly { readonly part: RoutePart; readonly at: number }[],
  finishedAt: number
) => deltasOf(parts.filter(({ at: when }) => when < finishedAt));

describe("C1 step 2: the first bubble sent early on the chat route (built only on its condition)", () => {
  /** The bubble as `firstBubbleOf` settles it: its words and the blank line after them. */
  const plainBubble = firstBubbleOf(plainBubblesText, "text", bubbleCap) ?? "";

  it("the fixture: the plain reply settles the same first bubble, with no digit for the guard to hold", () => {
    expect(plainBubble.trimEnd()).toBe(plainWords);
  });

  it.skipIf(!stepTwoBuilt)(
    "the route lets a held chat reply's settled first bubble through before it finishes, each word once, in order",
    async () => {
      const { observed, parts } = await run({
        release: true,
        streams: [[...text(plainBubbles), finish()]],
      });
      const firstDelta = parts.find(
        ({ part: one }) => one.type === "text-delta"
      );
      const finished = at(observed, "finished") ?? 0;
      expect(firstDelta?.at ?? Number.POSITIVE_INFINITY).toBeLessThan(finished);
      // Exactly the bubble went early, and the rest only once the reply was whole.
      expect(early(parts, finished)).toBe(plainBubble);
      expect(deltasOf(parts)).toBe(plainBubblesText);
      expect(
        observed.find(({ type }) => type === "first_bubble_settled")?.released
      ).toBe(plainBubble.length);
      expect(at(observed, "first_bubble_cut")).toBeUndefined();
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "guard: with the switch off, nothing goes before the reply is whole (today's held reply)",
    async () => {
      const { observed, parts } = await run({
        streams: [[...text(plainBubbles), finish()]],
      });
      expect(early(parts, at(observed, "finished") ?? 0)).toBe("");
      expect(deltasOf(parts)).toBe(plainBubblesText);
      expect(
        observed.find(({ type }) => type === "first_bubble_settled")?.released
      ).toBeUndefined();
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "guard: a first bubble with a digit stays held whole, since the card guard holds it and is never loosened (BOB13)",
    async () => {
      const { observed, parts } = await run({
        release: true,
        streams: [[...text(twoBubbles), finish()]],
      });
      expect(early(parts, at(observed, "finished") ?? 0)).toBe("");
      expect(deltasOf(parts)).toBe(twoBubblesText);
      expect(
        observed.find(({ type }) => type === "first_bubble_settled")?.released
      ).toBe(0);
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "guard: a first bubble that claims it kept something is never let go early, and the reply re-runs whole as today",
    async () => {
      const { parts, opened } = await run({
        release: true,
        streams: [
          [
            ...text([
              {
                words: "Noted, I'll remember Sam prefers mornings.",
                waitMs: 20,
              },
              {
                words: "\n\nI moved the dentist to Thursday morning.",
                waitMs: 20,
              },
              { words: " The reminder goes the night before.", waitMs: 0 },
            ]),
            finish(),
          ],
          [...text(once("Saved it.")), finish()],
        ],
      });
      expect(opened).toHaveLength(2);
      expect(deltasOf(parts)).toBe("Saved it.");
    }
  );

  /** What the run with tools says once it carries on from the bubble. */
  const carriedOn = "The calendar shows Thursday morning free.";

  /**
   * The person's view of a reply whose rest asked for tools (or broke) after its bubble went: the
   * bubble once, then the run with tools carrying on from it in the same stream, so the bubble is
   * never a promise nobody keeps and nothing is said twice (decision BOV3). Before BOV3 the reply
   * ended at the bubble and no tool ran.
   */
  async function carriedOnAfterTheBubble(
    rest: readonly Piece[],
    end: readonly Step[] = [finish()]
  ) {
    const { observed, parts, opened, asked } = await run({
      release: true,
      streams: [
        [...text([...plainBubbles, ...rest]), ...end],
        [...text(once(carriedOn)), finish()],
      ],
    });
    // The bubble, said once, and then the answer from the run with tools, once.
    expect(deltasOf(parts)).toBe(`${plainBubble}${carriedOn}`);
    // One hand-over to the run with tools, and no retry, failover or hedge of the bubble.
    expect(opened).toHaveLength(2);
    expect(at(observed, "rerun_with_tools")).toBeDefined();
    expect(
      observed.filter(({ type }) =>
        ["retry", "failover", "hedge"].includes(type)
      )
    ).toEqual([]);
    expect(at(observed, "first_bubble_cut")).toBeUndefined();
    // One text part, the one the bubble began: begun once, ended once, so the sender reads the
    // run's words as the rest of the bubble's part, never as a new reply.
    expect(ofType(parts, "text-start")).toHaveLength(1);
    expect(ofType(parts, "text-end")).toHaveLength(1);
    expect(ofType(parts, "error")).toHaveLength(0);
    expect(ofType(parts, "finish")).toHaveLength(1);
    expect(parts.at(-1)?.part.type).toBe("finish");
    // The run with tools was told what already went, word for word, as its own words, and to
    // carry on from there without saying it again.
    const second = asked[1]?.prompt ?? [];
    const said = second.findLast(({ role }) => role === "assistant");
    expect(JSON.stringify(said?.content)).toContain(
      JSON.stringify(plainBubble.trimEnd()).slice(1, -1)
    );
    expect(second.at(-1)?.role).toBe("system");
    expect(JSON.stringify(second.at(-1)?.content)).toMatch(/never repeat/iu);
    return deltasOf(parts);
  }

  it.skipIf(!stepTwoBuilt)(
    "a rest that writes the work sentinel after the bubble went carries on with tools: the bubble once, then the answer",
    async () => {
      expect(
        await carriedOnAfterTheBubble([
          { words: ` ${workSentinel}`, waitMs: 0 },
        ])
      ).toBe(`${plainBubble}${carriedOn}`);
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "a rest that claims it kept something carries on with tools, so the keeping is done, not only said",
    async () => {
      expect(
        await carriedOnAfterTheBubble([
          { words: " I've noted that Sam prefers mornings.", waitMs: 0 },
        ])
      ).toBe(`${plainBubble}${carriedOn}`);
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "a rest that says it cannot do something carries on with tools, with the cannot never sent",
    async () => {
      expect(
        await carriedOnAfterTheBubble([
          { words: " I can't send a calendar invite directly.", waitMs: 0 },
        ])
      ).toBe(`${plainBubble}${carriedOn}`);
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "a claim of something done only in the rest is never sent: it carries on with tools, and its words go through every check",
    async () => {
      expect(
        await carriedOnAfterTheBubble([
          { words: " I've emailed Sam the new time.", waitMs: 0 },
        ])
      ).toBe(`${plainBubble}${carriedOn}`);
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "a stream that breaks after the bubble went carries on from it, never a retry or failover that says it twice",
    async () => {
      expect(await carriedOnAfterTheBubble([], [fail])).toBe(
        `${plainBubble}${carriedOn}`
      );
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "where the run that carries on fails too, the reply ends at the bubble: said once, a finish and never an error the framework would run again",
    async () => {
      const { observed, parts } = await run({
        release: true,
        streams: [
          [
            ...text([
              ...plainBubbles,
              { words: ` ${workSentinel}`, waitMs: 0 },
            ]),
            finish(),
          ],
          [fail],
          [fail],
          [fail],
        ],
      });
      expect(deltasOf(parts)).toBe(plainBubble);
      expect(ofType(parts, "error")).toHaveLength(0);
      expect(ofType(parts, "text-end")).toHaveLength(1);
      expect(parts.at(-1)?.part.type).toBe("finish");
      expect(
        observed.find(({ type }) => type === "first_bubble_cut")?.reason
      ).toBe("failed");
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "where the run that carries on breaks after its own words began, the reply ends there: each word once, never an error",
    async () => {
      const { observed, parts } = await run({
        release: true,
        streams: [
          [
            ...text([
              ...plainBubbles,
              { words: ` ${workSentinel}`, waitMs: 0 },
            ]),
            finish(),
          ],
          [
            part({ type: "text-start", id: "t" }),
            part({ type: "text-delta", id: "t", delta: "The calendar " }),
            fail,
          ],
        ],
      });
      expect(deltasOf(parts)).toBe(`${plainBubble}The calendar `);
      expect(ofType(parts, "error")).toHaveLength(0);
      expect(ofType(parts, "text-end")).toHaveLength(1);
      expect(ofType(parts, "finish")).toHaveLength(1);
      expect(parts.at(-1)?.part.type).toBe("finish");
      expect(
        observed.find(({ type }) => type === "first_bubble_cut")?.reason
      ).toBe("failed");
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "a refusal finish after the bubble went says the rest as a held reply with text says it today, once",
    async () => {
      const { observed, parts, opened } = await run({
        release: true,
        streams: [[...text(plainBubbles), finish("content-filter")]],
      });
      expect(deltasOf(parts)).toBe(plainBubblesText);
      expect(opened).toHaveLength(1);
      expect(at(observed, "first_bubble_cut")).toBeUndefined();
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "a tool call on a route with tools off after the bubble went ends the reply at the bubble (M11c)",
    async () => {
      const { observed, parts, opened } = await run({
        release: true,
        streams: [
          [
            ...text(plainBubbles),
            part({
              type: "tool-call",
              toolCallId: "c1",
              toolName: "remember",
              input: "{}",
            }),
            finish("tool-calls"),
          ],
        ],
      });
      expect(deltasOf(parts)).toBe(plainBubble);
      expect(opened).toHaveLength(1);
      expect(ofType(parts, "tool-call")).toHaveLength(0);
      expect(
        observed.find(({ type }) => type === "first_bubble_cut")?.reason
      ).toBe("tool");
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "a person's stop after the bubble went reaches the framework as a stop, never as a complete reply, and nothing carries on (M13)",
    async () => {
      const stop = new AbortController();
      const { model, observed, opened } = chatRoute({
        release: true,
        streams: [
          [...text(plainBubbles), finish()],
          [...text(once(carriedOn)), finish()],
        ],
      });
      const result = await model.doStream({
        prompt: [
          { role: "user", content: [{ type: "text", text: "made up" }] },
        ],
        abortSignal: stop.signal,
      });
      const reader = result.stream.getReader();
      const seen: RoutePart[] = [];
      const ended = (async () => {
        for (;;) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- A stream is read one part at a time.
          const { done, value } = await reader.read();
          if (done) return "complete";
          seen.push(value);
          if (value.type === "text-delta") stop.abort();
        }
      })();
      await expect(ended).rejects.toMatchObject({ name: "AbortError" });
      expect(seen.some(({ type }) => type === "finish")).toBe(false);
      expect(opened).toHaveLength(1);
      expect(at(observed, "rerun_with_tools")).toBeUndefined();
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "a hedge never wins after the bubble went: the copy that let its bubble go is the answer, and the other is stopped",
    async () => {
      const slow: readonly Piece[] = [
        { words: "Sure, that works ", waitMs: 200 },
        { words: "for the call with Sam.", waitMs: 20 },
        { words: "\n\nA different second bubble.", waitMs: 20 },
        { words: " And more words.", waitMs: 0 },
      ];
      const { parts, opened, observed } = await run({
        release: true,
        // The first copy has no first byte by then, so a second is asked for.
        hedgeAfterMs: 30,
        streams: [
          [{ kind: "wait", ms: 60 }, ...text(plainBubbles), finish()],
          [...text(slow), finish()],
        ],
      });
      expect(opened).toHaveLength(2);
      expect(at(observed, "hedge")).toBeDefined();
      // One copy's words, once, in order, whichever won.
      expect(deltasOf(parts)).toBe(plainBubblesText);
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "the hedge copy that lets its bubble go first is the answer: its words once, and only its bubble's length is reported",
    async () => {
      const quick: readonly Piece[] = [
        { words: "Sure, that suits ", waitMs: 5 },
        { words: "the call with Sam fine.", waitMs: 5 },
        { words: "\n\nThursday morning is clear.", waitMs: 5 },
        { words: " Want it held?", waitMs: 0 },
      ];
      const { parts, opened, observed } = await run({
        release: true,
        hedgeAfterMs: 30,
        streams: [
          // The first copy has no first byte for a long while; the hedge copy answers at once.
          [{ kind: "wait", ms: 250 }, ...text(plainBubbles), finish()],
          [...text(quick), finish()],
        ],
      });
      expect(opened).toHaveLength(2);
      expect(deltasOf(parts)).toBe(textOf(quick));
      const released = observed.filter(
        ({ type, released: count }) =>
          type === "first_bubble_settled" && (count ?? 0) > 0
      );
      expect(released.map(({ released: count }) => count)).toEqual([
        (firstBubbleOf(textOf(quick), "text", bubbleCap) ?? "").length,
      ]);
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "guard: a first bubble that claims something done is never let go early: the reply is held whole, as today (M8)",
    async () => {
      const { observed, parts } = await run({
        release: true,
        streams: [
          [
            ...text([
              { words: "I've emailed Sam the new time.", waitMs: 20 },
              { words: "\n\nThe dentist is on Thursday morning.", waitMs: 20 },
              { words: " Want the afternoon kept clear?", waitMs: 0 },
            ]),
            finish(),
          ],
        ],
      });
      expect(early(parts, at(observed, "finished") ?? 0)).toBe("");
      expect(at(observed, "first_bubble_settled")).toBeUndefined();
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "guard: a first bubble that says it cannot do something is never let go early: the reply re-runs with tools whole, as today (M9c)",
    async () => {
      const { observed, parts, opened } = await run({
        release: true,
        streams: [
          [
            ...text([
              { words: "I can't send a calendar invite directly.", waitMs: 20 },
              { words: "\n\nThe dentist is on Thursday morning.", waitMs: 20 },
              { words: " Want the afternoon kept clear?", waitMs: 0 },
            ]),
            finish(),
          ],
          [...text(once(carriedOn)), finish()],
        ],
      });
      expect(opened).toHaveLength(2);
      expect(deltasOf(parts)).toBe(carriedOn);
      expect(at(observed, "first_bubble_settled")).toBeUndefined();
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "guard: a re-run held whole (a crisis pause's route has no tools) never lets a first bubble go, since a first attempt went before it (M14)",
    async () => {
      const { observed, parts } = await run({
        release: true,
        toolsOff: true,
        streams: [
          [
            ...text([
              {
                words: "Noted, I'll remember Sam prefers mornings.",
                waitMs: 20,
              },
              { words: "\n\nThe dentist is on Thursday morning.", waitMs: 0 },
            ]),
            finish(),
          ],
          [...text(plainBubbles), finish()],
        ],
      });
      const lastFinished = observed.findLast(({ type }) => type === "finished");
      expect(early(parts, lastFinished?.at ?? 0)).toBe("");
      expect(deltasOf(parts)).toBe(plainBubblesText);
      expect(
        observed.filter(
          ({ type, released: count }) =>
            type === "first_bubble_settled" && (count ?? 0) > 0
        )
      ).toEqual([]);
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "guard: a reply the vendor marked as a refusal before its bubble settled is never let go early (M14b)",
    async () => {
      const { observed, parts } = await run({
        release: true,
        refusalChunks: true,
        streams: [
          [
            part({ type: "raw", rawValue: { refusal: true } }),
            ...text(plainBubbles),
            finish(),
          ],
        ],
      });
      expect(early(parts, at(observed, "finished") ?? 0)).toBe("");
      expect(
        observed.find(({ type }) => type === "first_bubble_settled")?.released
      ).toBe(0);
    }
  );
});

/** A person's message in a call's history. */
const person = (words: string) => ({
  role: "user" as const,
  content: [{ type: "text" as const, text: words }],
});
/** The model's own words in a call's history. */
const ours = (words: string) => ({
  role: "assistant" as const,
  content: [{ type: "text" as const, text: words }],
});
/** The two messages a told call ends with: the words as its own, then the note (BOV10). */
function toldAtTheEnd(prompt: Asked["prompt"]) {
  const [said, note] = prompt.slice(-2);
  return {
    said: said?.role === "assistant" ? JSON.stringify(said.content) : "",
    note: note?.role === "system" ? JSON.stringify(note.content) : "",
  };
}

describe("a call run again after a bubble went: replay-aware (BOV10)", () => {
  /** The bubble that went before the process stopped, or before a stop or steer. */
  const wentBefore = "Sure thing.";

  it("a call whose history lacks words the turn already sent is told them as its own last words, and lets nothing go early", async () => {
    const { observed, parts, asked } = await run({
      release: true,
      alreadySaid: [wentBefore],
      streams: [[...text(plainBubbles), finish()]],
    });
    const told = toldAtTheEnd(asked[0]?.prompt ?? []);
    expect(told.said).toContain(wentBefore);
    expect(told.note).toMatch(/already been sent/iu);
    expect(told.note).toMatch(/never repeat/iu);
    // Held whole, as a reply that let nothing go: no bubble of its own goes early.
    expect(early(parts, at(observed, "finished") ?? 0)).toBe("");
    expect(deltasOf(parts)).toBe(plainBubblesText);
    expect(
      observed.filter(
        ({ type, released }) =>
          type === "first_bubble_settled" && (released ?? 0) > 0
      )
    ).toEqual([]);
  });

  it("a person's steer after the bubble: the new call is told what went before their newest message", async () => {
    const { asked } = await run({
      alreadySaid: [wentBefore],
      prompt: [person("Move the call with Sam."), person("Actually, Friday.")],
      streams: [[...text(plainBubbles), finish()]],
    });
    const told = toldAtTheEnd(asked[0]?.prompt ?? []);
    expect(told.said).toContain(wentBefore);
    expect(told.note).toMatch(/already been sent/iu);
  });

  it("guard: a later step of the same turn, whose history holds the words already, is told nothing more", async () => {
    const prompt: CallPrompt = [
      person("Move the call with Sam."),
      ours(`${wentBefore}\n\nLet me look at the calendar.`),
    ];
    const { asked } = await run({
      alreadySaid: [wentBefore],
      prompt,
      streams: [[...text(plainBubbles), finish()]],
    });
    expect(asked[0]?.prompt).toHaveLength(prompt.length);
  });

  it("guard: the same words said on an earlier turn are not this turn's, so the call is still told", async () => {
    const { asked } = await run({
      alreadySaid: [wentBefore],
      prompt: [
        person("Hi."),
        ours(wentBefore),
        person("Move the call with Sam."),
      ],
      streams: [[...text(plainBubbles), finish()]],
    });
    const told = toldAtTheEnd(asked[0]?.prompt ?? []);
    expect(told.said).toContain(wentBefore);
    expect(told.note).toMatch(/already been sent/iu);
  });

  it("guard: words the sender only reworded (a dash, a capital) still count as held, and add no note", async () => {
    const prompt: CallPrompt = [
      person("Move the call with Sam."),
      ours("Sure thing — let me look."),
    ];
    const { asked } = await run({
      alreadySaid: ["sure thing, let me look"],
      prompt,
      streams: [[...text(plainBubbles), finish()]],
    });
    expect(asked[0]?.prompt).toHaveLength(prompt.length);
  });

  it("a told call that then asks for tools re-runs still told what went, so the run with tools never says it again either", async () => {
    const { asked, parts } = await run({
      alreadySaid: [wentBefore],
      streams: [
        [...text(once(workSentinel)), finish()],
        [...text(once("The calendar shows Friday free.")), finish()],
      ],
    });
    expect(asked).toHaveLength(2);
    const second = JSON.stringify(asked[1]?.prompt ?? []);
    expect(second).toContain(wentBefore);
    expect(second).toMatch(/already been sent/iu);
    expect(deltasOf(parts)).toBe("The calendar shows Friday free.");
  });

  it("guard: with nothing said yet, the call is asked exactly as before", async () => {
    const { asked } = await run({
      alreadySaid: [],
      streams: [[...text(plainBubbles), finish()]],
    });
    expect(asked[0]?.prompt).toHaveLength(1);
  });
});

describe("a burst answered in threads never lets a lead-in go early (BOV12)", () => {
  it("where the turn was asked for thread marks, the first bubble is held with the reply, as today", async () => {
    const note = burstNote(["Move the call with Sam", "Is it raining"]) ?? "";
    const { observed, parts } = await run({
      release: true,
      prompt: [{ role: "user", content: [{ type: "text", text: note }] }],
      streams: [[...text(plainBubbles), finish()]],
    });
    expect(early(parts, at(observed, "finished") ?? 0)).toBe("");
    // Asked to go early and held, so the lane counts it as held, not as never asked.
    expect(
      observed.find(({ type }) => type === "first_bubble_settled")?.released
    ).toBe(0);
  });

  it("guard: a burst note on an earlier turn holds nothing back on this one", async () => {
    const note = burstNote(["Move the call with Sam", "Is it raining"]) ?? "";
    const { observed } = await run({
      release: true,
      prompt: [
        { role: "user", content: [{ type: "text", text: note }] },
        { role: "assistant", content: [{ type: "text", text: "Done." }] },
        { role: "user", content: [{ type: "text", text: "Thanks." }] },
      ],
      streams: [[...text(plainBubbles), finish()]],
    });
    expect(
      observed.find(({ type }) => type === "first_bubble_settled")?.released
    ).toBeGreaterThan(0);
  });
});

/** The market's switches the first-bubble sender reads. */
interface SenderFeatures {
  readonly chatFirstBubbleEarly: boolean;
  readonly firstBubbleEarly: boolean;
  readonly judgeChatReplies?: boolean;
}

// The first-bubble sender, at its own boundary: what it sends, and nothing reaches a channel.
const sent = vi.hoisted(() => {
  const parts: string[] = [];
  const texts: string[] = [];
  const threads: (string | undefined)[] = [];
  const features: SenderFeatures = {
    chatFirstBubbleEarly: false,
    firstBubbleEarly: false,
  };
  return {
    parts,
    texts,
    /** The message each early bubble was threaded to. */
    threads,
    features,
    /** How often the sender read the control plane, which a held chat reply must not wait on. */
    planReads: 0,
  };
});

vi.mock("@agent/lib/messaging/outbound", () => ({
  deliverText: (
    turn: TurnAttributes,
    given: { readonly partId: string; readonly text: string }
  ) => {
    sent.threads.push(turn.threadTo);
    sent.parts.push(given.partId);
    sent.texts.push(given.text);
    return Promise.resolve();
  },
  roomForOptional: () => Promise.resolve(true),
  // The module's own reading of a turn said whole (a crisis pause, or a referral's hold, BOV1).
  saidWholeOnly: (turn: TurnAttributes) =>
    turn.crisis === true || turn.eqMode === "held",
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  logFailure: () => undefined,
  recordTag: () => undefined,
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: {
      effective: () => {
        sent.planReads += 1;
        return Promise.resolve({
          plane: { markets: { us: { features: sent.features } } },
        });
      },
    },
  },
}));

const { beginWriting, keepWriting, noteReleasedBubble, restOfPart } =
  await import("@agent/lib/messaging/first-bubble");

const turnOn = (route: "chat" | "tools"): TurnAttributes => ({
  channel: "telegram",
  conversationId: "c",
  conversation: { channel: "telegram", conversationId: "t" },
  market: "us",
  route,
  turnKey: `turn-${route}-${crypto.randomUUID()}`,
  inboundId: 1n,
  subjectHash: "f".repeat(16),
});

/**
 * The reply as the framework hands it over, a delta at a time, then complete. `noted` is the chat
 * route's note that it let the first bubble go (C1 step 2): on that route the reply is held whole,
 * so only a bubble the route let go can go early (BOB14).
 */
async function written(route: "chat" | "tools", partId: string, noted = false) {
  const turn = turnOn(route);
  if (noted) {
    noteReleasedBubble(
      turn.turnKey,
      (firstBubbleOf(twoBubblesText, "text", bubbleCap) ?? "").length
    );
  }
  const [first, ...rest] = twoBubbles;
  beginWriting(turn, partId, first?.words ?? "");
  for (const piece of rest) keepWriting(turn, partId, piece.words);
  return restOfPart(turn, partId, twoBubblesText);
}

describe("C1 step 2 at the first-bubble sender", () => {
  // Needs step 2's code: the `chatFirstBubbleEarly` switch and the chat route in the sender.
  it.skipIf(!stepTwoBuilt)(
    "fails today: on the chat route with chatFirstBubbleEarly on, the first bubble goes before the part completes",
    async () => {
      sent.parts.length = 0;
      sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: false };
      const rest = await written("chat", "p1", true);
      expect(sent.parts).toEqual(["p1-first"]);
      expect(rest.early).toBe(true);
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "guard: with chatFirstBubbleEarly on and no bubble the route let go, a chat reply is said whole, never split here (BOB13, BOB14)",
    async () => {
      // The route held this reply whole (a digit in its first bubble, or a re-run with tools,
      // which streams): splitting it here would send early what the route kept back.
      sent.parts.length = 0;
      sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: false };
      const rest = await written("chat", "p7");
      expect(sent.parts).toEqual([]);
      expect(rest).toEqual({ text: twoBubblesText, early: false });
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "guard: a chat reply the route did not let go never waits on the control plane before it is sent (BOB14)",
    async () => {
      sent.parts.length = 0;
      sent.planReads = 0;
      sent.features = { chatFirstBubbleEarly: false, firstBubbleEarly: false };
      await written("chat", "p8");
      sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: false };
      await written("chat", "p9");
      expect(sent.planReads).toBe(0);
      expect(sent.parts).toEqual([]);
    }
  );

  it("guard: with chatFirstBubbleEarly on and firstBubbleEarly off, a route with tools sends nothing early", async () => {
    sent.parts.length = 0;
    sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: false };
    const rest = await written("tools", "p2");
    expect(sent.parts).toEqual([]);
    expect(rest.early).toBe(false);
  });

  /** The released bubble, as the route lets it go: its words, then nothing until the reply is whole. */
  const releasedBubble =
    firstBubbleOf(plainBubblesText, "text", bubbleCap) ?? "";

  it.skipIf(!stepTwoBuilt)(
    "as the route let it go: once the bubble's characters have arrived, it goes, before anything after it is written",
    async () => {
      sent.parts.length = 0;
      sent.texts.length = 0;
      sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: false };
      const turn = turnOn("chat");
      // The route's note, which the agent's observer passes on (a count, never words).
      noteReleasedBubble(turn.turnKey, releasedBubble.length);
      beginWriting(turn, "p4", releasedBubble.slice(0, 10));
      keepWriting(turn, "p4", releasedBubble.slice(10));
      await vi.waitFor(() => {
        expect(sent.parts).toEqual(["p4-first"]);
      });
      expect(sent.texts).toEqual([releasedBubble]);
      // The rest, once the reply is whole, without the bubble.
      const rest = await restOfPart(turn, "p4", plainBubblesText);
      expect(rest.early).toBe(true);
      expect(rest.text).toBe(plainBubblesText.slice(releasedBubble.length));
    }
  );

  it.skipIf(!stepTwoBuilt)(
    "a reply the route ended at its first bubble has nothing more to send",
    async () => {
      sent.parts.length = 0;
      sent.texts.length = 0;
      sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: false };
      const turn = turnOn("chat");
      noteReleasedBubble(turn.turnKey, releasedBubble.length);
      beginWriting(turn, "p5", releasedBubble);
      const rest = await restOfPart(turn, "p5", releasedBubble.trimEnd());
      expect(sent.texts).toEqual([releasedBubble]);
      // The channel says nothing more for an early part whose rest is empty.
      expect(rest.early).toBe(true);
      expect(rest.text.trim()).toBe("");
    }
  );

  it("guard: with chatFirstBubbleEarly off, a bubble the route noted is not sent early here", async () => {
    sent.parts.length = 0;
    sent.texts.length = 0;
    sent.features = { chatFirstBubbleEarly: false, firstBubbleEarly: true };
    const turn = turnOn("chat");
    noteReleasedBubble(turn.turnKey, releasedBubble.length);
    beginWriting(turn, "p6", releasedBubble);
    const rest = await restOfPart(turn, "p6", plainBubblesText);
    expect(sent.parts).toEqual([]);
    expect(rest).toEqual({ text: plainBubblesText, early: false });
  });

  /** The released bubble, noted and written whole, on a chat turn with these attributes. */
  async function noted(extra: Partial<TurnAttributes>, partId: string) {
    sent.parts.length = 0;
    sent.texts.length = 0;
    sent.threads.length = 0;
    const turn = { ...turnOn("chat"), ...extra };
    noteReleasedBubble(turn.turnKey, releasedBubble.length);
    beginWriting(turn, partId, releasedBubble);
    keepWriting(turn, partId, plainBubblesText.slice(releasedBubble.length));
    return restOfPart(turn, partId, plainBubblesText);
  }

  it("guard: on a turn where a referral was given (held), a bubble the route noted is not sent early here (M16)", async () => {
    sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: false };
    const rest = await noted({ eqMode: "held" }, "p10");
    expect(sent.parts).toEqual([]);
    expect(rest).toEqual({ text: plainBubblesText, early: false });
  });

  it("guard: where a market checks a plain reply whole, a bubble the route noted is not sent early here (M27)", async () => {
    sent.features = {
      chatFirstBubbleEarly: true,
      firstBubbleEarly: false,
      judgeChatReplies: true,
    };
    const rest = await noted({}, "p11");
    expect(sent.parts).toEqual([]);
    expect(rest).toEqual({ text: plainBubblesText, early: false });
  });

  it("guard: on a crisis turn, a bubble the route noted is not sent early here (M27b)", async () => {
    sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: false };
    const rest = await noted({ crisis: true }, "p12");
    expect(sent.parts).toEqual([]);
    expect(rest).toEqual({ text: plainBubblesText, early: false });
  });

  it("in a group, the early bubble goes to the message the turn answers, as the rest does", async () => {
    sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: false };
    const rest = await noted({ threadTo: "asked-in-the-room" }, "p13");
    expect(sent.texts).toEqual([releasedBubble]);
    expect(sent.threads).toEqual(["asked-in-the-room"]);
    expect(rest.early).toBe(true);
  });

  it("guard: on the chat route only the route's own length is cut, never a bubble the sender settles by itself (M28, BOB14)", async () => {
    sent.parts.length = 0;
    sent.texts.length = 0;
    sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: false };
    const turn = turnOn("chat");
    // The route noted more than the first bubble the sender could settle from the words alone, and
    // a delta that ends a sentence arrives before the noted length has.
    const whole = `${releasedBubble}Fine. More words follow here.`;
    const length = releasedBubble.length + 10;
    noteReleasedBubble(turn.turnKey, length);
    beginWriting(turn, "p14", releasedBubble);
    // The sender alone could settle the first bubble here ("Fine. M" begins a next sentence).
    keepWriting(turn, "p14", "Fine. M");
    keepWriting(turn, "p14", "ore words follow here.");
    await vi.waitFor(() => {
      expect(sent.parts).toEqual(["p14-first"]);
    });
    expect(sent.texts).toEqual([whole.slice(0, length)]);
    await restOfPart(turn, "p14", whole);
  });

  it("guard: on a route with tools, a crisis turn sends nothing early, as before C1 (M27b)", async () => {
    sent.parts.length = 0;
    sent.features = { chatFirstBubbleEarly: false, firstBubbleEarly: true };
    const turn = { ...turnOn("tools"), crisis: true };
    const [first, ...more] = twoBubbles;
    beginWriting(turn, "p16", first?.words ?? "");
    for (const piece of more) keepWriting(turn, "p16", piece.words);
    const rest = await restOfPart(turn, "p16", twoBubblesText);
    expect(sent.parts).toEqual([]);
    expect(rest.early).toBe(false);
  });

  it("the first note of a turn stands: a hedged copy that lost cannot move the cut after the winner's note (BOV4)", async () => {
    sent.parts.length = 0;
    sent.texts.length = 0;
    sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: false };
    const turn = turnOn("chat");
    noteReleasedBubble(turn.turnKey, releasedBubble.length);
    // The losing copy's note, in the moment before it is stopped.
    noteReleasedBubble(turn.turnKey, 7);
    beginWriting(turn, "p15", releasedBubble);
    await vi.waitFor(() => {
      expect(sent.texts).toEqual([releasedBubble]);
    });
    await restOfPart(turn, "p15", plainBubblesText);
  });

  /** The rest of a chat reply whose bubble went, as the run that carried on from it wrote it. */
  async function restAfter(
    carried: string,
    partId: string,
    route: "chat" | "tools" = "chat"
  ) {
    sent.parts.length = 0;
    sent.texts.length = 0;
    sent.features = { chatFirstBubbleEarly: true, firstBubbleEarly: true };
    const turn = turnOn(route);
    noteReleasedBubble(turn.turnKey, releasedBubble.length);
    beginWriting(turn, partId, releasedBubble);
    await vi.waitFor(() => {
      expect(sent.texts).toEqual([releasedBubble]);
    });
    return restOfPart(turn, partId, `${releasedBubble}${carried}`);
  }

  it("a carried-on rest that says the bubble again word for word drops the repeat: each word once (BOV11)", async () => {
    const rest = await restAfter(
      "yes that works for the call with Sam! The calendar shows Thursday free.",
      "p17"
    );
    expect(rest.text).toBe("The calendar shows Thursday free.");
  });

  it("guard: a rest whose own first sentence only starts with the bubble's words keeps them (BOV11)", async () => {
    const carried =
      "Yes, that works for the call with Sam, and for the dentist too.";
    const rest = await restAfter(carried, "p18");
    expect(rest.text).toBe(carried);
  });

  it("guard: a rest that says something else entirely is sent as written (BOV11)", async () => {
    const rest = await restAfter("The calendar shows Thursday free.", "p19");
    expect(rest.text).toBe("The calendar shows Thursday free.");
  });

  it("guard: with both off, the chat route sends nothing early", async () => {
    sent.parts.length = 0;
    sent.features = { chatFirstBubbleEarly: false, firstBubbleEarly: false };
    const rest = await written("chat", "p3");
    expect(sent.parts).toEqual([]);
    expect(rest).toEqual({ text: twoBubblesText, early: false });
  });
});
