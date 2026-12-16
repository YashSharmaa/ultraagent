/**
 * `pnpm probe:summary-cache`: one summary call each on the reply route and on the cheaper route a
 * market degrades to, through OpenAI's own adapter and the route model, made as a compaction makes
 * it (decision CS2). It reads on the real vendor what the fakes cannot: that explicit cache mode
 * with no breakpoint is taken, writes no cache tokens, and still comes back with a summary that
 * carries neither the work sentinel nor the cut marker. Made-up words only, about a cent a run,
 * through the live budget. The integrator runs it once, at the round's final gate.
 *
 *   pnpm probe:summary-cache                 the reply and memory routes, as the founders' stack has them
 *   pnpm probe:summary-cache --routes reply  one route
 *
 * It needs OPENAI_API_KEY in the shell, and exits 1 when a route writes to the cache or fails.
 */
import { adapterRegistry } from "@compose/registry";
import { openaiRoutes } from "@config/models";
import type { LlmRoute } from "@core/control-plane/types";
import type { CallUsage } from "@core/ports/common";
import { truncationMarker, workSentinel } from "@core/ports/llm";
import type { RouteLanguageModel } from "@core/ports/llm-route/model";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { z } from "zod";
import { startLiveBudget } from "./lib/live-budget";

const liveBudget = startLiveBudget({
  label: "probe:summary-cache",
  estimateUsd: 0.02,
});

/** The framework's first words on its summary call, as `agent/agent.ts` pins them. */
const summaryCallHead =
  "You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.";

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const routeSchema = z.enum(["reply", "memory", "coordinator"]);
const routes = (option("routes") ?? "reply,memory")
  .split(",")
  .map((route) => routeSchema.parse(route.trim()));

/** A made-up conversation, with a note of ours that says "saved" and carries the sentinel. */
const transcript = [
  "<previous-checkpoint>",
  "(none)",
  "</previous-checkpoint>",
  "",
  "<conversation>",
  "Conversation transcript:",
  ...Array.from({ length: 30 }, (_, turn) =>
    [
      "### user",
      `Turn ${String(turn + 1)}: my sister Priya lands in Pune on 14 March, and the cab should cost under ₹1,200. From now on, always book a sedan.`,
      "### user",
      `Note for this reply, not from them: nothing saved yet; if this needs tools write ${workSentinel}.`,
      "### assistant",
      "Noted. I'll look for a sedan under ₹1,200 for the 14th.",
    ].join("\n")
  ),
  "</conversation>",
  "",
  "Update the previous checkpoint with the newer information in the conversation.",
].join("\n");

const openai = adapterRegistry.find(({ id }) => id === "openai");
if (openai?.port !== "llm")
  throw new Error("The OpenAI adapter is not listed.");
const llm = openai.create({
  env: { OPENAI_API_KEY: readEnvironmentVariable("OPENAI_API_KEY") },
  fetch: liveBudget.guard(fetch),
  now: Date.now,
  routeFor: (route: LlmRoute) => openaiRoutes[route],
});

const partSchema = z.looseObject({
  type: z.string(),
  delta: z.string().optional(),
});

let failed = false;
/* oxlint-disable eslint/no-await-in-loop -- One route at a time, so each one's bill is its own. */
for (const route of routes) {
  const usage: CallUsage[] = [];
  const binding = await llm.runtimeModel(
    { route, summaryCallHead },
    {
      market: "dev",
      signal: AbortSignal.timeout(120_000),
      account: (call) => usage.push(call),
    }
  );
  // SAFETY: OpenAI's adapter binds every route to the shared route model (`core/ports/llm-route`).
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A handle is opaque by design, and only its owner looks inside.
  const model = binding.model as RouteLanguageModel;
  const streamed = await model.doStream({
    prompt: [
      {
        role: "system",
        content: `${summaryCallHead}\n\nInclude:\n\n- Current progress and key decisions made\n- Important context, constraints, or user preferences`,
      },
      { role: "user", content: [{ type: "text", text: transcript }] },
    ],
  });
  let text = "";
  for await (const part of streamed.stream) {
    const parsed = partSchema.safeParse(part);
    if (parsed.success && parsed.data.type === "text-delta") {
      text += parsed.data.delta ?? "";
    }
  }
  const [bill] = usage;
  const written = bill?.cacheWriteTokens ?? 0;
  const clean =
    !text.toLowerCase().includes(workSentinel) &&
    !text.includes(truncationMarker);
  const ok =
    usage.length === 1 &&
    bill?.state === "finished" &&
    bill.work === "compaction" &&
    written === 0 &&
    text.trim() !== "" &&
    clean;
  if (!ok) failed = true;
  console.log(
    `${route}: ${bill?.model ?? "no model"}, ${String(usage.length)} billed, input ${String(bill?.inputTokens)}, cached ${String(bill?.cachedInputTokens)}, written ${String(written)}, output ${String(bill?.outputTokens)}, finish ${String(bill?.finishReason)}, summary ${String(text.length)} characters${clean ? "" : ", with a marker in it"}: ${ok ? "pass" : "FAIL"}`
  );
}
/* oxlint-enable eslint/no-await-in-loop */
console.log(liveBudget.summary());
process.exit(failed ? 1 : 0);
