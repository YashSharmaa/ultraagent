/**
 * What went over a chat-completions wire in an eval, counted at the egress below the adapter's own
 * guard (decision LS9): each parameter the calls carried, the calls with tools and the ones among
 * them that asked for every parameter to be taken, the calls pinned to named providers or filtered
 * by precision, cache breakpoints and whether any asked to live past five minutes, and the prompt
 * tokens read from cache and written to it. It answers "which parameters do our calls carry", which
 * the OpenRouter round left to the first live run (B3X10), at $0 on the bodies our own code writes.
 *
 * Counts and the vendor's parameter names only. A body is parsed for its keys, never kept, and no
 * word of a message is read; a stream is read on a copy for its last usage, and passes on as it came.
 */
import { z } from "zod";
import type { WireTally } from "../../evals/providers/scorecard.ts";

/** What a call may carry, by the vendor's names. */
const counted = [
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "stop",
  "seed",
  "response_format",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "reasoning_effort",
  "verbosity",
] as const;

const requestSchema = z.looseObject({
  tools: z.array(z.unknown()).optional(),
  provider: z
    .looseObject({
      only: z.array(z.string()).optional(),
      quantizations: z.array(z.string()).optional(),
      require_parameters: z.boolean().optional(),
    })
    .optional(),
  cache_control: z.looseObject({ ttl: z.string().optional() }).optional(),
  // Any shape: only a part's breakpoint is read, so an odd message never stops the count.
  messages: z.array(z.unknown()).optional(),
});

/** A message whose content is parts, as far as their breakpoints go. */
const partsSchema = z.looseObject({
  content: z.array(
    z.looseObject({
      cache_control: z.looseObject({ ttl: z.string().optional() }).optional(),
    })
  ),
});

const usageSchema = z.looseObject({
  usage: z.looseObject({
    prompt_tokens: z.number().nonnegative().optional(),
    prompt_tokens_details: z
      .looseObject({
        cached_tokens: z.number().nonnegative().optional(),
        cache_write_tokens: z.number().nonnegative().optional(),
      })
      .optional()
      .nullable(),
  }),
});

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function emptyTally(): Mutable<WireTally> {
  return {
    calls: 0,
    parameters: {},
    withTools: 0,
    requireParameters: 0,
    pinned: 0,
    precisionFiltered: 0,
    cacheBreakpoints: 0,
    cacheLongLived: 0,
    promptTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
  };
}

/** Each cache breakpoint a call asked for, at the top or on a part, with its life. */
function breakpointsOf(body: z.infer<typeof requestSchema>) {
  const onParts = (body.messages ?? []).flatMap((message) => {
    const parts = partsSchema.safeParse(message);
    return parts.success
      ? parts.data.content.flatMap((part) =>
          part.cache_control === undefined ? [] : [part.cache_control]
        )
      : [];
  });
  return [
    ...(body.cache_control === undefined ? [] : [body.cache_control]),
    ...onParts,
  ];
}

/** The usage an answer reported, parsed where the bytes come in. */
function usageIn(text: string) {
  try {
    const parsed = usageSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.usage : undefined;
  } catch {
    // Not JSON: no usage in it.
    return undefined;
  }
}

/** Read in the background; a read that fails counts nothing and stops nothing. */
async function keep(read: Promise<void>) {
  try {
    await read;
  } catch {
    // An answer cut short says nothing about usage.
  }
}

/** A fetch that counts what goes out through it and what came back, and passes everything on. */
export function wireRecorder(egress: typeof fetch) {
  const tally = emptyTally();
  const parameters: Record<string, number> = {};
  const reading: Promise<void>[] = [];

  const noteUsage = (usage: z.infer<typeof usageSchema>["usage"]) => {
    tally.promptTokens += usage.prompt_tokens ?? 0;
    tally.cachedTokens += usage.prompt_tokens_details?.cached_tokens ?? 0;
    tally.cacheWriteTokens +=
      usage.prompt_tokens_details?.cache_write_tokens ?? 0;
  };

  /** The last usage a stream carried, read from its copy. */
  const readStream = async (copy: ReadableStream<Uint8Array>) => {
    const text = await new Response(copy).text();
    const usages = text
      .split("\n")
      .filter((line) => line.startsWith("data:") && line.includes('"usage"'))
      .flatMap((line) => {
        const usage = usageIn(line.slice("data:".length));
        return usage === undefined ? [] : [usage];
      });
    const last = usages.at(-1);
    if (last !== undefined) noteUsage(last);
  };

  /** A whole answer's usage, read from its copy. */
  const readWhole = async (copy: Response) => {
    const usage = usageIn(await copy.text());
    if (usage !== undefined) noteUsage(usage);
  };

  const fetchThrough: typeof fetch = async (target, init) => {
    const raw = z.string().safeParse(init?.body);
    const body = raw.success
      ? requestSchema.safeParse(JSON.parse(raw.data))
      : undefined;
    if (body?.success === true) {
      const sent = body.data;
      tally.calls += 1;
      for (const name of counted) {
        if (sent[name] !== undefined && sent[name] !== null) {
          parameters[name] = (parameters[name] ?? 0) + 1;
        }
      }
      const tools = (sent.tools?.length ?? 0) > 0;
      if (tools) tally.withTools += 1;
      if (tools && sent.provider?.require_parameters === true) {
        tally.requireParameters += 1;
      }
      if ((sent.provider?.only?.length ?? 0) > 0) tally.pinned += 1;
      if (sent.provider?.quantizations !== undefined) {
        tally.precisionFiltered += 1;
      }
      const breakpoints = breakpointsOf(sent);
      if (breakpoints.length > 0) tally.cacheBreakpoints += 1;
      if (breakpoints.some(({ ttl }) => ttl !== undefined && ttl !== "5m")) {
        tally.cacheLongLived += 1;
      }
    }
    const response = await egress(target, init);
    if (!response.ok || response.body === null) return response;
    if (response.headers.get("content-type")?.includes("event-stream")) {
      const [passed, copy] = response.body.tee();
      reading.push(keep(readStream(copy)));
      return new Response(passed, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }
    reading.push(keep(readWhole(response.clone())));
    return response;
  };

  return {
    fetch: fetchThrough,
    /** The counts, once every answer in flight has been read. */
    async tally(): Promise<WireTally> {
      await Promise.all(reading);
      return { ...tally, parameters: { ...parameters } };
    },
  };
}
