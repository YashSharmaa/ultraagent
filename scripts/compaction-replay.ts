/**
 * `pnpm eval:compaction <gaps.json>`: real gaps between messages, as times and
 * nothing else, through the channel's two ways of starting a compaction (CX-QUIET-COMPACT,
 * decision CS4): as a turn ends, as before, and once the conversation has been quiet for the
 * production spell, at once at the cap. It prints the turns that waited behind a summary under
 * each, with their exact intervals, and exits 1 when the quiet rule misses its line. No model, no
 * network, $0.
 *
 * The file is what a read-only export of a deployment's own rows gives, timestamps and closed
 * codes only (read from that database read-only):
 *
 *   {
 *     "summaryMs": 10000,               t_c, from the summary calls' own spans (CX-COUNT)
 *     "turnMs": 2500,                   a message to its turn's end
 *     "conversations": [
 *       { "arrivals": [ms, ...],        each message's arrival, in order
 *         "routes": ["chat", "tools"],  each turn's route code, as triage tagged it
 *         "growth": [400, 1600] }       optional: tokens each turn added, from the spans
 *     ]
 *   }
 *
 * Without `growth`, a chat turn adds 400 tokens and a tools or work turn 1,500, the context
 * review's figures, and a summary leaves 2,340 (what gives its 4.9 compactions a hundred chat
 * turns). The lines are the review's conservative ones: 10,500 to ask, a cap of 18,880, and the
 * framework's own line one full-size tool result past it.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { quietSpellMs } from "@core/turn/compaction";
import { replayQuiet, totalOf } from "@evals/compaction/quiet";
import type { QuietPolicy } from "@evals/compaction/quiet";
import { exactInterval } from "@evals/stats/binomial";

const fileSchema = z.object({
  summaryMs: z.number().positive(),
  turnMs: z.number().nonnegative(),
  conversations: z.array(
    z.object({
      arrivals: z.array(z.number()),
      routes: z.array(z.enum(["chat", "tools", "work"])),
      growth: z.array(z.number().nonnegative()).optional(),
    })
  ),
});

const lines = {
  afterSummary: 2340,
  soonAt: 10_500,
  capAt: 18_880,
  lineAt: 26_880,
} as const;
const growthOf = { chat: 400, tools: 1500, work: 1500 } as const;
/** The plan's pass lines: turns that wait, at most this share after. */
const passAt = { chat: 0.0019, tool: 0.019 } as const;

const path = process.argv[2];
if (path === undefined) {
  console.error("Usage: pnpm eval:compaction <gaps.json>");
  process.exit(2);
}
const file = fileSchema.parse(JSON.parse(readFileSync(path, "utf8")));

function percent(share: number) {
  return `${(share * 100).toFixed(2)}%`;
}

/** Every conversation under one rule, with the turns that waited told apart by their kind. */
function replay(policy: QuietPolicy) {
  const byKind = {
    chat: { waited: 0, turns: 0 },
    tool: { waited: 0, turns: 0 },
  };
  const results = file.conversations.map((conversation) => {
    const result = replayQuiet({
      arrivals: conversation.arrivals,
      turnMs: file.turnMs,
      summaryMs: file.summaryMs,
      growth: (turn) =>
        conversation.growth?.[turn] ??
        growthOf[conversation.routes[turn] ?? "chat"],
      ...lines,
      policy,
      quietMs: quietSpellMs,
    });
    const waited = new Set(result.waitedTurns);
    for (const [turn, route] of conversation.routes.entries()) {
      const kind = byKind[route === "chat" ? "chat" : "tool"];
      kind.turns += 1;
      if (waited.has(turn)) kind.waited += 1;
    }
    return result;
  });
  return { total: totalOf(results), byKind };
}

let missed = false;
for (const policy of ["at_once", "quiet"] as const) {
  const { total, byKind } = replay(policy);
  console.log(
    `${policy}: ${String(total.compactions)} compactions over ${String(total.turns)} turns, ${String(total.pastTheLine)} past the framework's line`
  );
  for (const kind of ["chat", "tool"] as const) {
    const { waited, turns } = byKind[kind];
    const { low, high } = exactInterval(waited, turns);
    const share = turns === 0 ? 0 : waited / turns;
    console.log(
      `  ${kind} turns that waited behind a summary: ${String(waited)} of ${String(turns)}, ${percent(share)} (95% exact ${percent(low)} to ${percent(high)})`
    );
    if (policy === "quiet" && turns > 0 && share > passAt[kind]) missed = true;
  }
}
process.exit(missed ? 1 : 0);
