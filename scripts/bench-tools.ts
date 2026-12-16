/**
 * `pnpm bench:tools`: how much the tool list on a request costs the first words back, measured on
 * the real vendor with everything else held still. One fixed system prompt, made up from our own
 * authored instructions, one made-up message, and the agent's own tool definitions, sent as arms
 * that differ only in how many tools ride along and which route's settings they go with. Arms are
 * interleaved call by call, so a slow minute at the vendor lands on every arm alike.
 *
 *   pnpm bench:tools                  n = 15 per arm
 *   pnpm bench:tools --n 20 --out f   more, and the rows to a file
 *   pnpm bench:tools --arms reply-none,coord-deferred   only those arms
 *   pnpm bench:tools --finds 3        also each deferred family's message, 3 times eager and
 *                                     3 deferred: which tool came back, and how long it took
 *
 * The arms beside the tool list are the reply route on the fast service tier and on Luna, and
 * the coordinator with its families behind hosted tool search (`coord-deferred`): a few tools
 * eager, the rest in namespaces of under 10 with `defer_loading`, so the model sees a family's
 * name and description until it needs one (decision SP9). Every row prints the cached share,
 * and how much of the wait for headers was outside the vendor's own processing.
 *
 * It reads only made-up content, under the live budget, and stores nothing at the vendor.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { startLiveBudget } from "./lib/live-budget.ts";
import { processEnvironment } from "../shared/environment/process.ts";
import { deployedBody } from "@config/prompts/seeds";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at === -1 ? undefined : argv[at + 1];
};
const perArm = Number(option("n") ?? 15);
const out = option("out");
const onlyArms = option("arms")?.split(",");
const findsPerFamily = Number(option("finds") ?? 0);

const apiKey = processEnvironment().OPENAI_API_KEY ?? "";
// The tool modules validate the environment when imported, and open nothing until a tool runs.
processEnvironment().DATABASE_URL ??=
  "postgresql://bench:bench@127.0.0.1:9/bench";
const budget = startLiveBudget({ label: "bench:tools", estimateUsd: 0.15 });
const send = budget.guard(fetch);

interface WireTool {
  readonly type: "function";
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
  readonly strict: false;
  readonly defer_loading?: true;
}

/** A family of deferred tools, as hosted tool search takes them. */
interface WireNamespace {
  readonly type: "namespace";
  readonly name: string;
  readonly description: string;
  readonly tools: readonly WireTool[];
}

type WireEntry = WireTool | WireNamespace | { readonly type: "tool_search" };

const authoredTool = z.looseObject({
  description: z.string(),
  inputSchema: z.custom<z.ZodType>((value) => value instanceof z.ZodType),
});

/**
 * Every tool a module exports by name, as the wire carries it. A file whose default export is a
 * plain tool is named after the file, as the framework names it.
 */
async function toolsOf(file: string): Promise<readonly WireTool[]> {
  const loaded = z
    .record(z.string(), z.json().or(z.unknown()))
    .parse(await import(join(repositoryRoot, "agent/tools", `${file}.ts`)));
  return Object.entries(loaded).flatMap(([name, value]) => {
    const parsed = authoredTool.safeParse(value);
    if (!parsed.success) return [];
    return [
      {
        type: "function" as const,
        name:
          name === "default"
            ? file
            : name.replaceAll(
                /[A-Z]/gu,
                (letter) => `_${letter.toLowerCase()}`
              ),
        description: parsed.data.description,
        parameters: z.toJSONSchema(parsed.data.inputSchema),
        strict: false as const,
      },
    ];
  });
}

const modules = [
  "schedules",
  "booking",
  "purchases",
  "calendar",
  "gmail",
  "replies",
  "commitment",
  "connections",
  "vault",
  "contacts",
];
/** Files with one plain tool as their default export, which the deferred arms keep eager. */
const singleToolModules = [
  "time_at",
  "web_search",
  "web_fetch",
  "ask_question",
  "set_time_zone",
  "read_parked",
];

/**
 * The families a coordinator call defers, by tool name, each under 10 tools, with what the
 * model reads before it loads one. What is in no family stays eager. The product does not send
 * this: measured here it saved too little on a plain turn for what it cost a turn that needed a
 * family (decision SP9), so it stays an arm to measure again from a host near the vendor.
 */
const families = {
  travel: {
    description:
      "Flights, stays, restaurants and tables, events, places and rides: search them and book them.",
    tools:
      /^(?:book_travel|find_events|find_places|find_table|ride_link|search_flights|search_stays)$/u,
  },
  purchases: {
    description:
      "Buying things for them, what they bought, returns and cancellations, spend limits, and how paying works.",
    tools:
      /^(?:buy|cancel_purchase|finish_purchase|how_paying_works|return_purchase|set_spend_limits|what_did_you_buy)$/u,
  },
  calendar: {
    description:
      "Their Google Calendar: list, create, change and delete events, and check when they are free.",
    tools: /^calendar_/u,
  },
  email: {
    description:
      "Their Gmail: search, read a thread, read a sign-in code, draft, send and update mail.",
    tools: /^gmail_/u,
  },
  schedules: {
    description:
      "Reminders and check-ins that repeat or run later: create, list, change and answer them.",
    tools:
      /^(?:create_schedule|list_schedules|update_schedule|answer_schedule)$/u,
  },
  replying: {
    description:
      "Replying from their own chat account on their behalf: list their chats, choose one, send a reply, and the reply link.",
    tools:
      /^(?:on_behalf_chats|on_behalf_choose|on_behalf_reply|reply_link_tool)$/u,
  },
  accounts: {
    description:
      "Connecting or disconnecting their Google account, and setting up or importing the vault that holds their sign-ins.",
    tools:
      /^(?:google_connect|google_disconnect|request_vault_import|request_vault_setup)$/u,
  },
} satisfies Readonly<
  Record<string, { readonly description: string; readonly tools: RegExp }>
>;

/** The same tools, a few eager and the rest in families behind hosted tool search. */
function deferred(tools: readonly WireTool[]): readonly WireEntry[] {
  const eager = tools.filter(
    (tool) =>
      !Object.values(families).some((family) => family.tools.test(tool.name))
  );
  const spaces = Object.entries(families).map(
    ([name, family]): WireNamespace => ({
      type: "namespace",
      name,
      description: family.description,
      tools: tools
        .filter((tool) => family.tools.test(tool.name))
        .map((tool) =>
          Object.assign({}, tool, { defer_loading: true as const })
        ),
    })
  );
  return [
    ...eager,
    ...spaces.filter((space) => space.tools.length > 0),
    { type: "tool_search" },
  ];
}

/** One made-up message per family, and the tool that should answer it. */
const findsFor = {
  travel: [
    "find me a flight from sydney to melbourne next friday morning",
    "search_flights",
  ],
  purchases: ["what did i buy last week?", "what_did_you_buy"],
  calendar: ["what's on my calendar tomorrow?", "calendar_list_events"],
  email: ["search my email for the invoice from acme", "gmail_search"],
  schedules: [
    "remind me every monday at 9am to water the plants",
    "create_schedule",
  ],
  replying: ["show me my telegram chats i could reply to", "on_behalf_chats"],
  accounts: ["connect my google account please", "google_connect"],
} satisfies Readonly<Record<keyof typeof families, readonly [string, string]>>;

/** Our own authored prompt, about the size of what the agent sends, with nothing about anyone. */
const instructions = (
  [
    "instruction/root",
    "instruction/execution-safety",
    "instruction/message-style",
    "instruction/worker-coordination",
  ] as const
)
  .map((id) => deployedBody(id))
  .join("\n\n");

const history = [
  { role: "user", content: "hey, what's a good name for a grey cat?" },
  {
    role: "assistant",
    content: "pebble, or smoke if you want something moody.",
  },
  { role: "user", content: "haha ok. what about an orange one?" },
];

interface Arm {
  readonly name: string;
  readonly tools: readonly WireEntry[];
  readonly reasoning: "none" | "low";
  readonly toolChoice: "none" | "auto";
  readonly model?: string;
  readonly serviceTier?: "fast";
}

interface Row {
  readonly arm: string;
  readonly tools: number;
  readonly toolChars: number;
  readonly firstTextMs: number;
  /** The first function call the model started, and which. NaN and undefined for none. */
  readonly firstCallMs: number;
  readonly called?: string | undefined;
  readonly searched: boolean;
  readonly totalMs: number;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  /** The wait for headers less what the vendor said it spent: the network and its edge. */
  readonly outsideMs: number;
  readonly message?: string;
}

const itemSchema = z.looseObject({
  type: z.string(),
  name: z.string().optional(),
});

const usageSchema = z.looseObject({
  type: z.string(),
  item: itemSchema.optional(),
  response: z
    .looseObject({
      usage: z
        .looseObject({
          input_tokens: z.number(),
          output_tokens: z.number(),
          input_tokens_details: z
            .looseObject({ cached_tokens: z.number() })
            .optional(),
        })
        .optional(),
      model: z.string().optional(),
    })
    .optional(),
});

/** How many functions an arm carries, inside a family or not. */
const functionCount = (entries: readonly WireEntry[]) =>
  entries.reduce(
    (sum, entry) =>
      sum +
      (entry.type === "function"
        ? 1
        : entry.type === "namespace"
          ? entry.tools.length
          : 0),
    0
  );

async function once(arm: Arm, said = history): Promise<Row> {
  const started = performance.now();
  const response = await send("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: arm.model ?? "gpt-6.1-terra",
      instructions,
      input: said,
      service_tier: arm.serviceTier,
      // An empty list is left out by the serializer, as the agent leaves it out.
      tools: arm.tools.length > 0 ? arm.tools : undefined,
      tool_choice: arm.tools.length > 0 ? arm.toolChoice : undefined,
      reasoning: { effort: arm.reasoning },
      text: { verbosity: "low" },
      max_output_tokens: 200,
      store: false,
      stream: true,
      // One key per arm, so each arm is warm on its own prefix as it would be in use.
      prompt_cache_key: `bench-tools-${arm.name}`,
    }),
  });
  if (!response.ok || !response.body) {
    throw new Error(
      `HTTP ${String(response.status)}: ${await response.text()}`
    );
  }
  const headersMs = performance.now() - started;
  const processingMs = Number(
    response.headers.get("openai-processing-ms") ?? Number.NaN
  );
  let firstTextMs = Number.NaN;
  let firstCallMs = Number.NaN;
  let called: string | undefined;
  let searched = false;
  let inputTokens = 0;
  let cachedTokens = 0;
  let buffered = "";
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    buffered += decoder.decode(chunk, { stream: true });
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const event = usageSchema.safeParse(JSON.parse(line.slice(6)));
      if (!event.success) continue;
      if (
        event.data.type === "response.output_text.delta" &&
        Number.isNaN(firstTextMs)
      ) {
        firstTextMs = performance.now() - started;
      }
      const item = event.data.item;
      if (event.data.type === "response.output_item.added" && item) {
        if (item.type === "tool_search_call") searched = true;
        if (item.type === "function_call" && called === undefined) {
          called = item.name;
          firstCallMs = performance.now() - started;
        }
      }
      const usage = event.data.response?.usage;
      if (event.data.type === "response.completed" && usage) {
        inputTokens = usage.input_tokens;
        cachedTokens = usage.input_tokens_details?.cached_tokens ?? 0;
        budget.note({
          model: event.data.response?.model ?? "gpt-6.1-terra",
          inputTokens,
          cachedTokens,
          outputTokens: usage.output_tokens,
        });
      }
    }
  }
  const totalMs = Math.round(performance.now() - started);
  return {
    arm: arm.name,
    tools: functionCount(arm.tools),
    toolChars: JSON.stringify(arm.tools).length,
    firstTextMs: Math.round(firstTextMs),
    firstCallMs: Math.round(firstCallMs),
    called,
    searched,
    totalMs,
    inputTokens,
    cachedTokens,
    // The vendor says how long it took to send its headers, so what is left of the wait for them
    // is the network both ways and the vendor's edge.
    outsideMs: Math.round(headersMs - processingMs),
  };
}

/** Of every input token these rows sent, the share the vendor said was cached. */
function cachedShare(mine: readonly Row[]) {
  return (
    mine.reduce((sum, row) => sum + row.cachedTokens, 0) /
    Math.max(
      1,
      mine.reduce((sum, row) => sum + row.inputTokens, 0)
    )
  );
}

function percentile(values: readonly number[], share: number) {
  const sorted = values
    .filter((value) => !Number.isNaN(value))
    .toSorted((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ??
    Number.NaN
  );
}

async function main() {
  if (apiKey === "") throw new Error("This needs OPENAI_API_KEY.");
  const all = (await Promise.all(modules.map(toolsOf))).flat();
  const full = all.slice(0, 43);
  const everyTool = [
    ...all,
    ...(await Promise.all(singleToolModules.map(toolsOf))).flat(),
  ];
  // About what a plain turn can use: the basics and nothing that waits on a state.
  const few = all.filter((tool) =>
    /^(?:create_schedule|list_schedules|find_places|search_flights|google_connect|contacts_search|how_paying_works|reply_link_tool|on_behalf_chats)$/u.test(
      tool.name
    )
  );
  const allArms: readonly Arm[] = [
    { name: "reply-full", tools: full, reasoning: "none", toolChoice: "none" },
    { name: "reply-few", tools: few, reasoning: "none", toolChoice: "none" },
    { name: "reply-none", tools: [], reasoning: "none", toolChoice: "none" },
    {
      name: "reply-fast",
      tools: [],
      reasoning: "none",
      toolChoice: "none",
      serviceTier: "fast",
    },
    {
      name: "reply-luna",
      tools: [],
      reasoning: "none",
      toolChoice: "none",
      model: "gpt-6-luna",
    },
    { name: "coord-full", tools: full, reasoning: "low", toolChoice: "auto" },
    { name: "coord-few", tools: few, reasoning: "low", toolChoice: "auto" },
    {
      name: "coord-every",
      tools: everyTool,
      reasoning: "low",
      toolChoice: "auto",
    },
    {
      name: "coord-deferred",
      tools: deferred(everyTool),
      reasoning: "low",
      toolChoice: "auto",
    },
  ];
  const arms = allArms.filter(
    (arm) => !onlyArms || onlyArms.includes(arm.name)
  );
  // Warm each arm's prefix once, unmeasured.
  for (const arm of arms) await once(arm); // oxlint-disable-line eslint/no-await-in-loop -- Warming one at a time.
  const rows: Row[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- Interleaved on purpose, one call at a time. */
  for (let index = 0; index < perArm; index += 1) {
    for (const arm of arms) {
      if (budget.reached()) break;
      rows.push(await once(arm));
    }
  }
  const finds: Row[] = [];
  const findArms = allArms.filter(
    (arm) => arm.name === "coord-every" || arm.name === "coord-deferred"
  );
  for (let index = 0; index < findsPerFamily; index += 1) {
    for (const [family, [message]] of Object.entries(findsFor)) {
      for (const arm of findArms) {
        if (budget.reached()) break;
        const row = await once(arm, [{ role: "user", content: message }]);
        finds.push({ ...row, arm: `${arm.name}:${family}`, message });
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  console.log(
    "| arm | tools | tool chars | n | first text p50 | p10 | p90 | total p50 | outside p50 | cached share |"
  );
  console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const arm of arms) {
    const mine = rows.filter((row) => row.arm === arm.name);
    const first = mine.map((row) => row.firstTextMs);
    const total = mine.map((row) => row.totalMs);
    const outside = mine.map((row) => row.outsideMs);
    console.log(
      `| ${arm.name} | ${String(functionCount(arm.tools))} | ${String(mine[0]?.toolChars ?? 0)} | ${String(mine.length)} | ${String(percentile(first, 0.5))} | ${String(percentile(first, 0.1))} | ${String(percentile(first, 0.9))} | ${String(percentile(total, 0.5))} | ${String(percentile(outside, 0.5))} | ${cachedShare(mine).toFixed(2)} |`
    );
  }
  if (finds.length > 0) {
    console.log(
      "\n| family | arm | right tool | searched | first call p50 | p90 | cached share |"
    );
    console.log("| --- | --- | --- | --- | --- | --- | --- |");
    for (const [family, [, wanted]] of Object.entries(findsFor)) {
      for (const arm of findArms) {
        const mine = finds.filter((row) => row.arm === `${arm.name}:${family}`);
        const calls = mine.map((row) => row.firstCallMs);
        const right = mine.filter((row) => row.called === wanted).length;
        const searched = mine.filter((row) => row.searched).length;
        console.log(
          `| ${family} | ${arm.name} | ${String(right)} of ${String(mine.length)} | ${String(searched)} | ${String(percentile(calls, 0.5))} | ${String(percentile(calls, 0.9))} | ${cachedShare(mine).toFixed(2)} |`
        );
      }
    }
  }
  if (out) {
    writeFileSync(out, `${JSON.stringify({ rows, finds }, undefined, 1)}\n`);
  }
  console.log(budget.summary());
}

await main();
