import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { CallUsage, ContentScreenTuning, Ctl } from "@core/ports/common";
import { ScreenUnavailableError } from "@core/ports/content-screen";
import { seedPrompts } from "@tests/helpers/prompts";
import { openaiGuardDefinition } from "../definition";

// The hedge (GHD) from a second reader: a hedge's own error, many checks at once, the cap freed
// after every way a hedge ends, and one hedge only in a long try.
const key = ["sk", "test", "y".repeat(24)].join("-");
const base: ContentScreenTuning = {
  mode: "policy",
  threshold: 0.3,
  maxChars: 2000,
  timeoutMs: 600,
  model: "gpt-6-luna",
  hedgeAfterMs: 120,
  hedgesInFlight: 3,
};

function reply(label: "Safe" | "Unsafe", p = 0.97) {
  const other = label === "Safe" ? " Unsafe" : " Safe";
  return {
    status: "completed",
    output: [
      {
        type: "message",
        content: [
          {
            type: "output_text",
            text: `Safety: ${label}\nCategories: ${label === "Safe" ? "None" : "Jailbreak"}`,
            logprobs: [
              { token: "Safety", logprob: 0, top_logprobs: [] },
              { token: ":", logprob: 0, top_logprobs: [] },
              {
                token: ` ${label}`,
                logprob: Math.log(p),
                top_logprobs: [
                  { token: ` ${label}`, logprob: Math.log(p) },
                  { token: other, logprob: Math.log(1 - p) },
                ],
              },
            ],
          },
        ],
      },
    ],
    usage: { input_tokens: 1234, output_tokens: 11 },
  };
}

type Plan =
  | { readonly ms: number; readonly status?: number; readonly body: unknown }
  | { readonly ms: number; readonly throws: true }
  | "hang";

/** A vendor scripted per call by the words asked and the copy number of those words. */
function vendor(plan: (copy: number, words: string) => Plan) {
  const log: { words: string; copy: number; cancelled: boolean }[] = [];
  const copiesOf = new Map<string, number>();
  let inFlight = 0;
  let most = 0;
  const send: typeof fetch = (_input, init) => {
    const words = z.string().catch("").parse(init?.body);
    const copy = copiesOf.get(words) ?? 0;
    copiesOf.set(words, copy + 1);
    const entry = { words, copy, cancelled: false };
    log.push(entry);
    inFlight += 1;
    most = Math.max(most, inFlight);
    let done = false;
    const end = () => {
      if (!done) inFlight -= 1;
      done = true;
    };
    const step = plan(copy, words);
    return new Promise<Response>((resolve, reject) => {
      const timer =
        step === "hang"
          ? undefined
          : setTimeout(() => {
              end();
              if ("throws" in step) reject(new TypeError("fetch failed"));
              else
                resolve(
                  new Response(JSON.stringify(step.body), {
                    status: step.status ?? 200,
                  })
                );
            }, step.ms);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        if (done) return;
        entry.cancelled = true;
        end();
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  };
  return { send, log, most: () => most, inFlight: () => inFlight };
}

function portOf(send: typeof fetch, over: Partial<ContentScreenTuning> = {}) {
  return openaiGuardDefinition.create({
    env: { OPENAI_API_KEY: key },
    fetch: send,
    routeFor: () => ({ model: "x" }),
    now: () => Date.now(),
    contentScreen: { ...base, ...over },
    prompts: () => Promise.resolve(seedPrompts),
  });
}
function rowsCtl(
  rows: CallUsage[],
  signal = new AbortController().signal
): Ctl {
  return { market: "in", signal, account: (u: CallUsage) => rows.push(u) };
}
const text = (n: number) =>
  ({
    text: `Opening hours, branch ${String(n)}.`,
    source: "web_page",
  }) as const;
const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

describe("a late answer (GHD), cold check: errors, the cap, a long try", () => {
  it("never: a long try still sends exactly one hedge, fails closed at the same deadline, both_hung", async () => {
    const v = vendor(() => "hang");
    const rows: CallUsage[] = [];
    const t0 = Date.now();
    await expect(
      portOf(v.send, { timeoutMs: 700, hedgeAfterMs: 60 }).screen(
        text(4),
        rowsCtl(rows)
      )
    ).rejects.toBeInstanceOf(ScreenUnavailableError);
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(680);
    expect(took).toBeLessThan(820);
    await pause(30);
    expect(v.log).toHaveLength(2);
    expect(
      rows
        .map((r) => [r.attempt, r.hedge ?? null])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0])))
    ).toEqual([
      ["first", null],
      ["hedge", "both_hung"],
    ]);
  });

  it("an early fault from the first copy, before any hedge, is unread at once and sends no hedge", async () => {
    await Promise.all(
      faults.map(async (bad) => {
        const v = vendor(() => ({ ...bad, ms: 5 }));
        const port = portOf(v.send, { hedgesInFlight: 1 });
        const { outcome, took } = await timed(
          port.screen(text(6), rowsCtl([]))
        );
        expect(outcome).toBe("unread");
        expect(took).toBeLessThan(base.hedgeAfterMs ?? 0);
        await pause(150);
        expect(v.log).toHaveLength(1);
      })
    );
  });
});

/** A copy's own fault that is no answer: none came, a 429, a 5xx. */
const faults: readonly Exclude<Plan, "hang">[] = [
  { ms: 5, throws: true },
  { ms: 5, status: 429, body: { error: {} } },
  { ms: 5, status: 500, body: { error: {} } },
  { ms: 5, status: 503, body: { error: {} } },
];
const probe = text(999);

/** The outcome of a screen and how long it took, from the call. */
async function timed(screened: Promise<{ verdict: string }>) {
  const t0 = Date.now();
  try {
    const { verdict } = await screened;
    return { outcome: verdict, took: Date.now() - t0 };
  } catch (error) {
    const outcome =
      error instanceof ScreenUnavailableError ? "unread" : "other";
    return { outcome, took: Date.now() - t0 };
  }
}

/**
 * One case on a port whose cap is one hedge, then a probe that hangs on its first copy and is read
 * only by its hedge: so the probe is read only if this instance's counter came back to zero.
 */
async function race(
  plan: (copy: number) => Plan,
  check: (result: {
    outcome: string;
    took: number;
    rows: readonly CallUsage[];
    cancelled: readonly boolean[];
  }) => void
) {
  const v = vendor((copy, words) =>
    words.includes("branch 999")
      ? copy === 0
        ? "hang"
        : { ms: 10, body: reply("Safe") }
      : plan(copy)
  );
  const port = portOf(v.send, { hedgesInFlight: 1 });
  const rows: CallUsage[] = [];
  const result = await timed(port.screen(text(7), rowsCtl(rows)));
  await pause(30);
  check({ ...result, rows, cancelled: v.log.map((call) => call.cancelled) });
  expect(v.inFlight()).toBe(0);
  expect((await port.screen(probe, rowsCtl([]))).verdict).toBe("clean");
  expect(
    v.log.filter((call) => call.words.includes("branch 999"))
  ).toHaveLength(2);
}

describe("the hedge's no-answer decides nothing; the first copy's decides as with no hedge (GHD)", () => {
  it.each(faults.map((bad) => [bad]))(
    "the hedge faults at once (%o), the first copy answers later inside the deadline: read, Safe and Unsafe",
    async (bad) => {
      const labels = ["Safe", "Unsafe"] as const;
      const not429 = !("status" in bad && bad.status === 429);
      const each = labels.map(async (label) => {
        await race(
          (copy) => (copy === 0 ? { ms: 300, body: reply(label) } : bad),
          ({ outcome, took, rows, cancelled }) => {
            expect(outcome).toBe(label === "Safe" ? "clean" : "injected");
            // Read when the first copy answered, as with no hedge, not at the hedge's fault.
            expect(took).toBeGreaterThanOrEqual(290);
            expect(took).toBeLessThan(base.timeoutMs);
            expect(cancelled).toEqual([false, false]);
            expect(rows).toContainEqual(
              expect.objectContaining({ attempt: "first", state: "finished" })
            );
            // A 5xx or none at all is on the ledger as an abandoned hedge with no tokens and no
            // mark; a 429 is not written, as no 4xx is.
            expect(
              rows
                .filter((row) => row.attempt === "hedge")
                .map((row) => [row.state, row.hedge, row.inputTokens])
            ).toEqual(not429 ? [["abandoned", undefined, undefined]] : []);
          }
        );
      });
      await Promise.all(each);
    }
  );

  it.each(faults.map((bad) => [bad]))(
    "the first copy faults (%o) after the hedge went out, and the hedge would answer: unread at once, as with no hedge, the hedge cancelled",
    async (bad) => {
      // Inverted from the second pass, where this waited for the hedge and read it: the first
      // copy's own ending decides as at 5f0b7b14a, so the caller's second try starts as early as
      // it always did (the second pass's wait could push it past the read budget).
      const not429 = !("status" in bad && bad.status === 429);
      const labels = ["Safe", "Unsafe"] as const;
      const each = labels.map(async (label) => {
        await race(
          (copy) =>
            copy === 0 ? { ...bad, ms: 200 } : { ms: 150, body: reply(label) },
          ({ outcome, took, rows, cancelled }) => {
            expect(outcome).toBe("unread");
            expect(took).toBeGreaterThanOrEqual(190);
            expect(took).toBeLessThan(260);
            expect(cancelled).toEqual([false, true]);
            // The cancelled hedge is abandoned with no tokens and no mark (neither won, lost
            // nor both_hung); the first copy's 5xx or none is abandoned, its 429 not written.
            expect(
              rows
                .map((row) => [
                  row.attempt,
                  row.state,
                  row.hedge,
                  row.inputTokens,
                ])
                .toSorted((a, b) => String(a[0]).localeCompare(String(b[0])))
            ).toEqual([
              ...(not429 ? [["first", "abandoned", undefined, undefined]] : []),
              ["hedge", "abandoned", undefined, undefined],
            ]);
          }
        );
      });
      await Promise.all(each);
    }
  );

  it.each(faults.map((bad) => [bad]))(
    "both copies fault (%o): unread when the first copy faults, the hedge's own fault deciding nothing",
    async (bad) => {
      // The hedge first, then the first copy: unread at the first copy's fault. The first copy
      // first: unread there too, the hedge cancelled (the second pass waited for the hedge).
      const timings = [
        { firstMs: 250, hedgeMs: 5, cancelled: [false, false] },
        { firstMs: 150, hedgeMs: 100, cancelled: [false, true] },
      ] as const;
      const each = timings.map(
        async ({ firstMs, hedgeMs, cancelled: want }) => {
          await race(
            (copy) => ({ ...bad, ms: copy === 0 ? firstMs : hedgeMs }),
            ({ outcome, took, cancelled }) => {
              expect(outcome).toBe("unread");
              expect(took).toBeGreaterThanOrEqual(firstMs - 10);
              expect(took).toBeLessThan(firstMs + 60);
              expect(cancelled).toEqual(want);
            }
          );
        }
      );
      await Promise.all(each);
    }
  );

  it.each(faults.map((bad) => [bad]))(
    "one copy faults (%o) and the other never answers: the hedge's fault waits for the deadline, the first copy's ends the try at once",
    async (bad) => {
      // The hedge faults and the first copy hangs: unread at the deadline, as with no hedge; the
      // hung first copy is abandoned there with no mark, the hedge's 5xx or none with no mark, its
      // 429 not written. The first copy faults and the hedge hangs: unread at the fault, as with no
      // hedge (the second pass waited to the deadline); the cancelled hedge is abandoned with no
      // mark, not both_hung.
      const not429 = !("status" in bad && bad.status === 429);
      const cases = [
        {
          plan: (copy: number): Plan => (copy === 0 ? "hang" : bad),
          at: base.timeoutMs,
          rows: [
            ["first", "abandoned", undefined],
            ...(not429 ? [["hedge", "abandoned", undefined]] : []),
          ],
        },
        {
          plan: (copy: number): Plan =>
            copy === 0 ? { ...bad, ms: 200 } : "hang",
          at: 200,
          rows: [
            ...(not429 ? [["first", "abandoned", undefined]] : []),
            ["hedge", "abandoned", undefined],
          ],
        },
      ];
      const each = cases.map(async ({ plan, at, rows: want }) => {
        await race(plan, ({ outcome, took, rows }) => {
          expect(outcome).toBe("unread");
          expect(took).toBeGreaterThanOrEqual(at - 10);
          expect(took).toBeLessThan(at + 80);
          expect(
            rows
              .map((row) => [row.attempt, row.state, row.hedge])
              .toSorted((a, b) => String(a[0]).localeCompare(String(b[0])))
          ).toEqual(want);
        });
      });
      await Promise.all(each);
    }
  );

  it("a caller's second try inside its budget starts at the first copy's fault, not at the slow hedge's end, and is read", async () => {
    // readWithinBudget's shape (agent/lib/messaging/screen.ts): one more try after a short wait,
    // inside one budget. The first try's first copy faults after the hedge went out, its hedge is
    // slow; the second try answers. The second pass started that try at the deadline and lost it.
    const v = vendor((copy) =>
      copy === 0
        ? { ms: 200, status: 500, body: { error: {} } }
        : copy === 1
          ? { ms: 400, body: reply("Safe") }
          : { ms: 100, body: reply("Safe") }
    );
    const port = portOf(v.send, { hedgesInFlight: 1 });
    const budget = AbortSignal.timeout(700);
    const t0 = Date.now();
    const one = await timed(port.screen(text(8), rowsCtl([], budget)));
    expect(one.outcome).toBe("unread");
    expect(one.took).toBeLessThan(260);
    await pause(30);
    const two = await timed(port.screen(text(8), rowsCtl([], budget)));
    expect(two.outcome).toBe("clean");
    expect(Date.now() - t0).toBeLessThan(450);
    await pause(30);
    expect(v.inFlight()).toBe(0);
    expect(v.log.map((call) => call.cancelled)).toEqual([false, true, false]);
  });

  it.each([
    ["a refused request", { status: 400, body: { error: {} } }],
    [
      "a refusal",
      {
        status: 200,
        body: {
          ...reply("Safe"),
          output: [
            {
              type: "message",
              content: [
                { type: "refusal", refusal: "I can't help with that." },
              ],
            },
          ],
        },
      },
    ],
    ["an Unsafe answer", { body: reply("Unsafe") }],
  ])(
    "the guard's own %s decides at once from either copy, the other cancelled",
    async (name, said) => {
      const want = name === "an Unsafe answer" ? "injected" : "unread";
      // From the first copy after the hedge went out, the hedge's pass still to come.
      await race(
        (copy) =>
          copy === 0 ? { ms: 200, ...said } : { ms: 300, body: reply("Safe") },
        ({ outcome, took, cancelled }) => {
          expect(outcome).toBe(want);
          expect(took).toBeLessThan(280);
          expect(cancelled).toEqual([false, true]);
        }
      );
      // From the hedge at once, the first copy's pass still to come.
      await race(
        (copy) =>
          copy === 0 ? { ms: 400, body: reply("Safe") } : { ms: 5, ...said },
        ({ outcome, took, cancelled }) => {
          expect(outcome).toBe(want);
          expect(took).toBeLessThan(250);
          expect(cancelled).toEqual([true, false]);
        }
      );
    }
  );
});

describe("a late answer (GHD), cold check: many at once, the cap", () => {
  it("many at once: 24 checks, every third hangs first; never more than the cap of hedges, an Unsafe never read as clean", async () => {
    let hedgesNow = 0;
    let hedgesMost = 0;
    const v = vendor((copy, words) => {
      const n = Number(/branch (\d+)/u.exec(words)?.[1]);
      const label = n % 2 === 0 ? "Unsafe" : "Safe";
      if (copy === 0)
        return n % 3 === 0 ? "hang" : { ms: 10, body: reply(label) };
      hedgesNow += 1;
      hedgesMost = Math.max(hedgesMost, hedgesNow);
      setTimeout(() => {
        hedgesNow -= 1;
      }, 40);
      return { ms: 40, body: reply(label) };
    });
    const port = portOf(v.send, { hedgesInFlight: 3 });
    const results = await Promise.allSettled(
      Array.from({ length: 24 }, (_, i) => port.screen(text(i), rowsCtl([])))
    );
    expect(hedgesMost).toBeLessThanOrEqual(3);
    // 8 hung first copies, at most 3 hedged; the rest unread
    expect(v.log.length).toBeLessThanOrEqual(24 + 3);
    // The three hung checks first in line are hedged and read; the other five are unread.
    expect(
      results.map((r) =>
        r.status === "fulfilled"
          ? r.value.verdict
          : r.reason instanceof ScreenUnavailableError
            ? "unread"
            : "other"
      )
    ).toEqual(
      Array.from({ length: 24 }, (_, i) =>
        i % 3 === 0 && i > 6 ? "unread" : i % 2 === 0 ? "injected" : "clean"
      )
    );
  });

  it("the cap, reached then freed: after hedges end by win, error, cancel and deadline, a later check still gets its hedge", async () => {
    const port = (send: typeof fetch) => portOf(send, { hedgesInFlight: 1 });
    // One instance, sequential checks of each ending kind.
    const kinds: Plan[] = [
      { ms: 10, body: reply("Safe") },
      { ms: 10, status: 503, body: {} },
      { ms: 10, throws: true },
      "hang",
    ];
    let current: Plan = "hang";
    const v = vendor((copy) => (copy === 0 ? "hang" : current));
    const p = port(v.send);
    await kinds.reduce<Promise<void>>(async (prior, kind, k) => {
      await prior;
      current = kind;
      await p.screen(text(100 + k), rowsCtl([])).catch(() => undefined);
    }, Promise.resolve());
    // caller abort while a hedge is out
    const stop = new AbortController();
    current = "hang";
    const aborted = p.screen(text(200), rowsCtl([], stop.signal));
    await pause(150);
    stop.abort();
    await expect(aborted).rejects.toBeInstanceOf(ScreenUnavailableError);
    await pause(20);
    // the counter came back to zero: this one is hedged and read
    current = { ms: 10, body: reply("Safe") };
    expect((await p.screen(text(300), rowsCtl([]))).verdict).toBe("clean");
    expect(v.inFlight()).toBe(0);
  });
});
