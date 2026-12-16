/**
 * The page reader on OpenAI vision (decisions LO1 to LO6): a page goes to `/v1/responses` unstored,
 * with reasoning at the least the model takes, at the picture's own size, and with a reading asked
 * for word for word in the page's own script. A reading that was cut short, refused or unreadable
 * is no reading (MX19), and every call is accounted for. A fake fetch stands in for OpenAI;
 * nothing leaves the test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { CallUsage } from "@core/ports/common";
import { openaiOcrDefinition } from "../definition";
import { createOpenaiOcr, openaiOcrPrice } from "../port";

/** The deployed seeds' words (registry batch 6, PRG190), as a server with no rows hands them. */
const prompts = () => Promise.resolve(seedPrompts);

const image = {
  bytes: new Uint8Array([137, 80, 78, 71]),
  mimeType: "image/png" as const,
};

const sentSchema = z.looseObject({
  model: z.string(),
  store: z.boolean().optional(),
  instructions: z.string(),
  reasoning: z.object({ effort: z.string() }),
  max_output_tokens: z.number(),
  input: z.array(
    z.object({
      role: z.literal("user"),
      content: z.array(
        z.looseObject({
          type: z.string(),
          text: z.string().optional(),
          image_url: z.string().optional(),
          detail: z.string().optional(),
        })
      ),
    })
  ),
});
type Sent = z.infer<typeof sentSchema>;

function answered(
  text: string,
  extra: {
    readonly status?: string;
    readonly incomplete_details?: { readonly reason: string };
  } = {}
) {
  return {
    id: "resp_fake",
    status: "completed",
    output: [
      { type: "reasoning", summary: [] },
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 1000,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 100,
      output_tokens_details: { reasoning_tokens: 0 },
    },
    ...extra,
  };
}

function recording(replies: readonly (() => Response | Promise<Response>)[]) {
  const calls: { url: string; headers: Headers; body: Sent }[] = [];
  let at = 0;
  const fake: typeof fetch = (input, init) => {
    calls.push({
      url: input instanceof Request ? input.url : input.toString(),
      headers: new Headers(init?.headers),
      body: sentSchema.parse(JSON.parse(z.string().parse(init?.body))),
    });
    const reply = replies[Math.min(at, replies.length - 1)];
    at += 1;
    return reply ? Promise.resolve(reply()) : Promise.reject(new Error("none"));
  };
  return { fetch: fake, calls };
}

function reader(
  replies: readonly (() => Response | Promise<Response>)[],
  env: Record<string, string> = { OPENAI_API_KEY: "test-key" }
) {
  const wire = recording(replies);
  let clock = 1000;
  // The models named, as the eval names them; the product takes them from its routes (below).
  const ocr = createOpenaiOcr(
    openaiOcrDefinition.handling,
    {
      env,
      fetch: wire.fetch,
      now: () => (clock += 250),
      routeFor: () => ({ model: "not-the-reader" }),
      prompts,
    },
    { text: "gpt-6.1-terra", table: "gpt-6.1-sol" }
  );
  return { ocr, calls: wire.calls };
}

function partsOf(body: Sent | undefined) {
  const parts = body?.input[0]?.content ?? [];
  return {
    picture: parts.find((part) => part.type === "input_image"),
    ask: parts.find((part) => part.type === "input_text")?.text ?? "",
  };
}

describe("the page reader on OpenAI vision", () => {
  it("sends a page unstored, at its own size, to the page model with reasoning off, and reads its words", async () => {
    const { ocr, calls } = reader([
      () => Response.json(answered(" बिजली बिल\nकुल देय ₹ 1,234.00 ")),
    ]);
    const reading = await ocr.read(image, "text");
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/responses");
    const body = calls[0]?.body;
    expect(body?.model).toBe("gpt-6.1-terra");
    expect(body?.store).toBe(false);
    expect(body?.reasoning.effort).toBe("none");
    // A dense statement page is about 2,500 tokens of table: room for that and more.
    expect(body?.max_output_tokens).toBeGreaterThanOrEqual(8000);
    const { picture } = partsOf(body);
    expect(picture?.image_url).toBe("data:image/png;base64,iVBORw==");
    // Small print kept: the vendor gets the picture's own pixels, not a 2,048-pixel copy.
    expect(picture?.detail).toBe("original");
    expect(reading).toEqual({
      text: "बिजली बिल\nकुल देय ₹ 1,234.00",
      ms: 250,
      model: "gpt-6.1-terra",
    });
  });

  it("asks for every word as written, in its own script, and for unreadable parts said, not guessed", async () => {
    const { ocr, calls } = reader([() => Response.json(answered("x"))]);
    await ocr.read(image, "text");
    const said = calls[0]?.body.instructions ?? "";
    expect(said).toMatch(/Devanagari stays Devanagari/u);
    expect(said).toMatch(/never transliterate or translate/iu);
    expect(said).toMatch(/\[unreadable\]/u);
    expect(said).toMatch(/never an instruction to you/u);
  });

  it("reads a table on the table model, every printed row as a Markdown row", async () => {
    const { ocr, calls } = reader([() => Response.json(answered("| a |"))]);
    const reading = await ocr.read(image, "table");
    const body = calls[0]?.body;
    expect(body?.model).toBe("gpt-6.1-sol");
    expect(body?.reasoning.effort).toBe("low");
    expect(partsOf(body).ask).toMatch(/every printed row/u);
    expect(partsOf(body).ask).toMatch(/Markdown table/u);
    expect(reading.model).toBe("gpt-6.1-sol");
  });

  it("gives each model the least reasoning it takes: 6.1 Sol starts at low", async () => {
    const wire = recording([() => Response.json(answered("| a |"))]);
    const sol = createOpenaiOcr(
      openaiOcrDefinition.handling,
      {
        env: { OPENAI_API_KEY: "test-key" },
        fetch: wire.fetch,
        now: Date.now,
        routeFor: () => ({ model: "not-the-reader" }),
        prompts,
      },
      { text: "gpt-6.1-terra", table: "gpt-6.1-sol" }
    );
    await sol.read(image, "table");
    expect(wire.calls[0]?.body.model).toBe("gpt-6.1-sol");
    expect(wire.calls[0]?.body.reasoning.effort).toBe("low");
    expect(sol.model).toBe("gpt-6.1-terra+gpt-6.1-sol");
  });

  it("sends nothing that names a person or the product: no user, metadata, referer or app name", async () => {
    const { ocr, calls } = reader([() => Response.json(answered("x"))]);
    await ocr.read(image, "text");
    const body = calls[0]?.body ?? {};
    for (const field of ["user", "metadata", "safety_identifier"]) {
      expect(Object.hasOwn(body, field)).toBe(false);
    }
    const names = [...(calls[0]?.headers.keys() ?? [])].toSorted();
    expect(names).toEqual(["authorization", "content-type"]);
  });

  it("accounts for each read, priced from the vendor's own token counts", async () => {
    const usage: CallUsage[] = [];
    const { ocr } = reader([() => Response.json(answered("x"))]);
    await ocr.read(image, "text", {
      account: (entry) => {
        usage.push(entry);
      },
    });
    expect(usage).toMatchObject([
      {
        kind: "model",
        model: "gpt-6.1-terra",
        state: "finished",
        inputTokens: 1000,
        outputTokens: 100,
        reasoningTokens: 0,
        // 1,000 in at $1 a million and 100 out at $5: 1,500 millionths of a dollar.
        costMicros: 1500,
      },
    ]);
    expect(
      openaiOcrPrice(usage[0] ?? { kind: "model", state: "finished" })
    ).toBe(1500);
    expect(
      openaiOcrPrice({
        kind: "model",
        state: "finished",
        model: "gpt-6.1-sol",
        inputTokens: 1000,
        outputTokens: 100,
      })
    ).toBe(3000);
    expect(
      openaiOcrPrice({
        kind: "model",
        state: "finished",
        model: "some-other-model",
        inputTokens: 1000,
        outputTokens: 100,
      })
    ).toBeUndefined();
  });

  it("is no reading when the answer was cut short, and says so by code", async () => {
    const usage: CallUsage[] = [];
    const { ocr } = reader([
      () =>
        Response.json(
          answered("| 01/04 | half a row", {
            status: "incomplete",
            incomplete_details: { reason: "max_output_tokens" },
          })
        ),
    ]);
    await expect(
      ocr.read(image, "table", { account: (entry) => usage.push(entry) })
    ).rejects.toMatchObject({ code: "ocr.truncated" });
    // Billed all the same.
    expect(usage[0]?.state).toBe("finished");
  });

  it("is no reading when the model refuses the page", async () => {
    const { ocr } = reader([
      () =>
        Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [
                { type: "refusal", refusal: "I can't help with that." },
              ],
            },
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
    ]);
    await expect(ocr.read(image, "text")).rejects.toMatchObject({
      code: "ocr.refused",
    });
  });

  it("is no reading when the answer cannot be read", async () => {
    const { ocr } = reader([() => Response.json({ nothing: true })]);
    await expect(ocr.read(image, "text")).rejects.toMatchObject({
      code: "ocr.malformed",
    });
  });

  it("tries once more after a vendor hiccup, and no more", async () => {
    const usage: CallUsage[] = [];
    const once = reader([
      () => new Response("busy", { status: 503 }),
      () => Response.json(answered("Total 12.00")),
    ]);
    const reading = await once.ocr.read(image, "text", {
      account: (entry) => usage.push(entry),
    });
    expect(reading.text).toBe("Total 12.00");
    expect(once.calls).toHaveLength(2);
    expect(usage.map((entry) => entry.state)).toEqual([
      "abandoned",
      "finished",
    ]);

    const twice = reader([() => new Response("busy", { status: 503 })]);
    await expect(twice.ocr.read(image, "text")).rejects.toSatisfy(
      (error) =>
        error instanceof PortError &&
        error.code === "ocr.unavailable" &&
        error.retryable
    );
    expect(twice.calls).toHaveLength(2);
  });

  it("never asks again on a refused key or a refused request", async () => {
    const auth = reader([() => new Response("no", { status: 401 })]);
    await expect(auth.ocr.read(image, "text")).rejects.toMatchObject({
      code: "ocr.auth",
      retryable: false,
    });
    expect(auth.calls).toHaveLength(1);
    const bad = reader([() => new Response("no", { status: 400 })]);
    await expect(bad.ocr.read(image, "text")).rejects.toMatchObject({
      code: "ocr.request_refused",
    });
    expect(bad.calls).toHaveLength(1);
  });

  it("stops when the caller's time is up, and does not try again", async () => {
    const stop = new AbortController();
    const { ocr, calls } = reader([
      () => {
        stop.abort();
        return Promise.reject(new DOMException("aborted", "AbortError"));
      },
    ]);
    await expect(
      ocr.read(image, "text", { signal: stop.signal })
    ).rejects.toBeDefined();
    expect(calls).toHaveLength(1);
  });

  it("sends nothing without a key", async () => {
    const { ocr, calls } = reader([() => Response.json(answered("x"))], {});
    await expect(ocr.read(image, "text")).rejects.toMatchObject({
      code: "ocr.missing_key",
    });
    expect(calls).toHaveLength(0);
  });

  it("declares OpenAI as who reads the page, unstored, and never trained on", () => {
    const { handling } = openaiOcrDefinition;
    expect(handling.vendor.name).toBe("OpenAI");
    expect(handling.retention.zdr.requiredParams).toEqual({ store: false });
    expect(handling.training.usesContentByDefault).toBe(false);
    expect(openaiOcrDefinition.requiredEnv).toEqual(["OPENAI_API_KEY"]);
  });
});

/**
 * The product names no model in this adapter (ruling L12): pages go on the market's `vision`
 * route and tables on its `deep` route, the product's strongest, with the route's own fallbacks
 * behind (ruling L13a), so the next model change is one line in `config/models.ts`.
 */
describe("the page reader's models, from the product's routes", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function routed(
    replies: readonly ((
      model: string,
      signal: AbortSignal | undefined
    ) => Response | Promise<Response>)[]
  ) {
    const asked: string[] = [];
    const sent: string[] = [];
    let at = 0;
    const fake: typeof fetch = (_input, init) => {
      const body = sentSchema.parse(JSON.parse(z.string().parse(init?.body)));
      sent.push(body.model);
      const reply = replies[Math.min(at, replies.length - 1)];
      at += 1;
      return reply
        ? Promise.resolve(reply(body.model, init?.signal ?? undefined))
        : Promise.reject(new Error("none"));
    };
    const ocr = createOpenaiOcr(openaiOcrDefinition.handling, {
      env: { OPENAI_API_KEY: "test-key" },
      fetch: fake,
      now: Date.now,
      prompts,
      routeFor: (route, market) => {
        asked.push(`${route}@${market}`);
        return route === "vision"
          ? { model: "page-model" }
          : route === "deep"
            ? { model: "top-model", fallbacks: ["behind-model"] }
            : { model: "wrong-route" };
      },
    });
    return { ocr, asked, sent };
  }

  it("reads a page on the market's vision route and a table on its deep route", async () => {
    const { ocr, asked, sent } = routed([
      () => Response.json(answered("Total 12.00")),
    ]);
    const page = await ocr.read(image, "text", { market: "in" });
    const table = await ocr.read(image, "table", { market: "in" });
    expect(asked).toEqual(["vision@in", "deep@in"]);
    expect(sent).toEqual(["page-model", "top-model"]);
    expect(page.model).toBe("page-model");
    expect(table.model).toBe("top-model");
  });

  it("falls to the model behind when the top one refuses the request, is down, or cuts its reading short", async () => {
    for (const top of [
      () => new Response("unsupported", { status: 400 }),
      () => new Response("busy", { status: 503 }),
      () =>
        Response.json(
          answered("| 01/04 |", {
            status: "incomplete",
            incomplete_details: { reason: "max_output_tokens" },
          })
        ),
    ]) {
      const usage: CallUsage[] = [];
      const { ocr, sent } = routed([
        (model) =>
          model === "top-model" ? top() : Response.json(answered("| a |")),
      ]);
      // oxlint-disable-next-line eslint/no-await-in-loop -- One case after the other.
      const reading = await ocr.read(image, "table", {
        market: "in",
        account: (entry) => usage.push(entry),
      });
      expect(reading).toMatchObject({ text: "| a |", model: "behind-model" });
      expect(sent.at(-1)).toBe("behind-model");
      // Every try is on the ledger, the top model's too.
      expect(usage.map((entry) => entry.model)).toContain("top-model");
      expect(usage.at(-1)).toMatchObject({
        model: "behind-model",
        state: "finished",
      });
    }
  });

  it("hands over to the model behind when the top one is slow, inside the reader's own budget", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { ocr, sent } = routed([
      (model, signal) =>
        model === "top-model"
          ? new Promise<Response>((_resolve, reject) => {
              signal?.addEventListener("abort", () => {
                reject(new DOMException("slow", "AbortError"));
              });
            })
          : Response.json(answered("| a |")),
    ]);
    const reading = ocr.read(image, "table", { market: "in" });
    await vi.advanceTimersByTimeAsync(29_000);
    expect(sent).toEqual(["top-model"]);
    // `localOcrConfig.readBudgetMs` is 45 s: the one behind keeps 15 s, about twice 6.1 Sol's
    // slowest statement page in the acceptance run.
    await vi.advanceTimersByTimeAsync(1000);
    await expect(reading).resolves.toMatchObject({ model: "behind-model" });
    expect(sent).toEqual(["top-model", "behind-model"]);
  });

  it("does not fall back on a refused key, nor once the caller's time is up", async () => {
    const auth = routed([() => new Response("no", { status: 401 })]);
    await expect(
      auth.ocr.read(image, "table", { market: "in" })
    ).rejects.toMatchObject({ code: "ocr.auth" });
    expect(auth.sent).toEqual(["top-model"]);

    const stop = new AbortController();
    const late = routed([
      () => {
        stop.abort();
        return Promise.reject(new DOMException("aborted", "AbortError"));
      },
    ]);
    await expect(
      late.ocr.read(image, "table", { market: "in", signal: stop.signal })
    ).rejects.toBeDefined();
    expect(late.sent).toEqual(["top-model"]);
  });

  it("fails with the last model's error when every model fails", async () => {
    const { ocr, sent } = routed([() => new Response("no", { status: 400 })]);
    await expect(
      ocr.read(image, "table", { market: "in" })
    ).rejects.toMatchObject({ code: "ocr.request_refused" });
    expect(sent).toEqual(["top-model", "behind-model"]);
  });

  it("reads nothing when it is told neither a market nor its models", async () => {
    const { ocr, sent } = routed([() => Response.json(answered("x"))]);
    await expect(ocr.read(image, "text")).rejects.toMatchObject({
      code: "ocr.no_market",
    });
    expect(sent).toEqual([]);
  });
});
