/**
 * `pnpm eval:case`: sentence case against lowercase. Both answer the same made-up conversations
 * on the real reply route, each from its own prompt, and then a judge on a real model reads them
 * in random order as three different people: once with the words each wrote, and once with the
 * same words only cased differently, so that case can be told from whatever else the prompt
 * changes. Lowercase goes through `settleCase`, as it does in production. It prints what the
 * decision quotes. It uses a real key and costs real money.
 *
 *   pnpm eval:case                 everything
 *   pnpm eval:case --judge deep    with the dearer model as the judge
 *   pnpm eval:case --json out.json every reply and every score, for reading afterwards
 */
import { writeFileSync } from "node:fs";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { effectiveLlmRoute, llmAdaptersOf } from "@core/control-plane/chain";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { LlmMessage } from "@core/ports/llm";
import { buildTurnContext } from "@core/turn/context";
import { languageNote } from "@core/turn/language";
import { composeBubbles, settleCase, wordsIn } from "@core/turn/style-guard";
import { caseConversations } from "@evals/case/conversations";
import type { CaseConversation } from "@evals/case/conversations";
import {
  asSentenceCase,
  judgeAnswerSchema,
  judgePrompt,
  lowercaseFirst,
  rubricPersonas,
  summarizeCase,
  unshuffled,
} from "@evals/case/rubric";
import type { JudgedPair } from "@evals/case/rubric";
import { breaksCase } from "@evals/tone/checks";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import { startLiveBudget } from "./lib/live-budget";
import { caseEvalUsd } from "./lib/live-estimate";
import { fixturePrompts, fixtureText } from "../tests/helpers/registered-text";
import { deployedBody, promptSeeds } from "@config/prompts/seeds";
import { seedSnapshot } from "@core/control-plane/registry/snapshot";

/** The deployed seeds, which every turn note here is filled from (registry batch 5). */
const notePrompts = seedSnapshot(promptSeeds).view();

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const market = "in";
/** The route the judge reads on. `deep` is the dearer model, to see whether the judge decides this. */
const judgeRoute = option("judge") === "deep" ? "deep" : "coordinator";
const file = (() => {
  const tree = setAtPath(
    controlPlaneTree(controlPlane),
    `markets.${market}.status`,
    "internal"
  );
  const result = validateControlPlane(tree);
  if (!result.ok) throw new Error(result.issues.join("\n"));
  return result.plane;
})();

// Two replies a conversation and a judgment per persona for each comparison, priced on the routes
// they run on, with the caps this script sets: 400 tokens a reply, 300 a judgment.
const answering = llmAdaptersOf(file, market)[0] ?? "openai";
const liveBudget = startLiveBudget({
  label: "eval:case",
  estimateUsd: caseEvalUsd({
    conversations: caseConversations.length,
    personas: rubricPersonas.length,
    reply: {
      adapter: answering,
      model: effectiveLlmRoute(file, market, answering, "reply").model,
      inputTokens: 2000,
      outputTokens: 400,
    },
    judge: {
      adapter: answering,
      model: effectiveLlmRoute(file, market, answering, judgeRoute).model,
      inputTokens: 2500,
      outputTokens: 300,
    },
  }),
});

const composition = createComposition({
  file,
  registry: adapterRegistry,
  readEnv: readEnvironmentVariable,
  production: false,
  fetch: liveBudget.guard(fetch),
  // An eval's own words, its fixtures, which the gate holds in a measuring run alone (PRG95).
  measuredPrompts: fixturePrompts,
});
const stack = composition.stackFor(market, { asDeployment: true });

const root = deployedBody("instruction/role.root").replaceAll(
  "{{product.name}}",
  file.product.name
);
const safety = deployedBody("instruction/root");
const lowerLine =
  'Write in lowercase, even to start a sentence, and say "i". Names, titles, acronyms and exact details keep their capitals.';
if (!root.includes(lowerLine)) {
  throw new Error("The prompt no longer has the line this compares.");
}
const prompts = {
  lowercase: `${safety}\n\n${root}`,
  sentence: `${safety}\n\n${root.replace(
    lowerLine,
    "Write in normal sentence case with ordinary punctuation, the way a capable person texts."
  )}`,
} as const;

function ctl() {
  return { market, signal: AbortSignal.timeout(60_000) };
}

function asText(role: "user" | "assistant", text: string): LlmMessage {
  return { role, content: [{ type: "text", text }] };
}

/** What the turn would be told, for a conversation with nothing else going on. */
function noteFor(conversation: CaseConversation) {
  return buildTurnContext(notePrompts, {
    now: Date.UTC(2026, 10, 6, 13, 0),
    timezone: "Asia/Kolkata",
    zoneBasis: "assumed",
    route: "chat",
    disclosedThisTurn: false,
    unansweredEarlier: false,
    writtenIn: languageNote(notePrompts, conversation.said),
  }).join("\n");
}

async function reply(
  conversation: CaseConversation,
  style: keyof typeof prompts
) {
  const { text } = await stack.llm.complete(
    {
      route: "reply",
      maxOutputTokens: 400,
      messages: [
        {
          role: "system",
          content: [
            {
              type: "text",
              text: fixtureText(`case-${style}`, prompts[style]),
            },
          ],
        },
        ...conversation.earlier.map((line, index) =>
          asText(index % 2 === 0 ? "user" : "assistant", line)
        ),
        asText("user", `${noteFor(conversation)}\n\n${conversation.said}`),
      ],
    },
    ctl()
  );
  const clean = text.replaceAll(/\[\[\s*work\s*\]\]/giu, "").trim();
  return {
    raw: clean,
    seen: (style === "lowercase" ? settleCase(clean) : clean).trim(),
  };
}

async function judged(input: {
  readonly conversation: CaseConversation;
  readonly persona: (typeof rubricPersonas)[number];
  readonly comparison: JudgedPair["comparison"];
  readonly lowercase: string;
  readonly sentence: string;
}): Promise<JudgedPair | undefined> {
  const { conversation, persona, comparison, lowercase, sentence } = input;
  const lowercaseWasFirst = lowercaseFirst(
    `${conversation.id}:${persona.id}:${comparison}`
  );
  const { text } = await stack.llm.complete(
    {
      route: judgeRoute,
      maxOutputTokens: 300,
      messages: [
        asText(
          "user",
          judgePrompt({
            persona,
            earlier: conversation.earlier,
            said: conversation.said,
            first: lowercaseWasFirst ? lowercase : sentence,
            second: lowercaseWasFirst ? sentence : lowercase,
          })
        ),
      ],
    },
    ctl()
  );
  const parsed = judgeAnswerSchema.safeParse(
    JSON.parse(/\{[\s\S]*\}/u.exec(text)?.[0] ?? "null")
  );
  if (!parsed.success) return undefined;
  return {
    conversation: conversation.id,
    kind: conversation.kind,
    persona: persona.id,
    comparison,
    ...unshuffled({ lowercaseWasFirst, answer: parsed.data }),
  };
}

async function inPool<T, R>(
  items: readonly T[],
  size: number,
  work: (item: T) => Promise<R>
) {
  const results: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      /* oxlint-disable eslint/no-await-in-loop -- Each worker holds one call at a time. */
      for (;;) {
        const index = next;
        next += 1;
        const item = items[index];
        if (item === undefined) return;
        results.push(await work(item));
      }
      /* oxlint-enable eslint/no-await-in-loop */
    })
  );
  return results;
}

const written = await inPool(caseConversations, 4, async (conversation) => {
  const started = Date.now();
  const [lowercase, sentence] = await Promise.all([
    reply(conversation, "lowercase"),
    reply(conversation, "sentence"),
  ]);
  return { conversation, lowercase, sentence, ms: Date.now() - started };
});

const comparisons = written.flatMap(({ conversation, lowercase, sentence }) =>
  rubricPersonas.flatMap((persona) => [
    {
      conversation,
      persona,
      comparison: "same_words" as const,
      lowercase: lowercase.seen,
      sentence: asSentenceCase(lowercase.seen),
    },
    {
      conversation,
      persona,
      comparison: "own_prompt" as const,
      lowercase: lowercase.seen,
      sentence: sentence.seen,
    },
  ])
);

const pairs = (await inPool(comparisons, 6, judged)).flatMap(
  (pair) => pair ?? []
);

function bubbleWords(text: string) {
  const { bubbles } = composeBubbles(text);
  return {
    bubbles: bubbles.length,
    words: bubbles.reduce((sum, bubble) => sum + wordsIn(bubble), 0),
  };
}

function median(values: readonly number[]) {
  const sorted = values.toSorted((one, other) => one - other);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

const measured = {
  lowercase: {
    medianWords: median(
      written.map(({ lowercase }) => bubbleWords(lowercase.seen).words)
    ),
    slippedBeforeTheGuard: written.filter(({ lowercase }) =>
      breaksCase(lowercase.raw)
    ).length,
    leftAfterTheGuard: written.filter(({ lowercase }) =>
      breaksCase(lowercase.seen)
    ).length,
  },
  sentence: {
    medianWords: median(
      written.map(({ sentence }) => bubbleWords(sentence.seen).words)
    ),
    slippedBeforeTheGuard: written.filter(({ sentence }) =>
      /(?:^|[.!?]\s+)\p{Ll}/u.test(sentence.raw)
    ).length,
  },
};

const report = {
  conversations: written.length,
  measured,
  all: summarizeCase(pairs),
  sameWords: summarizeCase(
    pairs.filter(({ comparison }) => comparison === "same_words")
  ),
  ownPrompt: summarizeCase(
    pairs.filter(({ comparison }) => comparison === "own_prompt")
  ),
  byKind: Object.fromEntries(
    [...new Set(pairs.map(({ kind }) => kind))].map((kind) => [
      kind,
      summarizeCase(
        pairs.filter(
          (pair) => pair.kind === kind && pair.comparison === "same_words"
        )
      ).rather,
    ])
  ),
  byPersona: Object.fromEntries(
    rubricPersonas.map(({ id }) => [
      id,
      summarizeCase(
        pairs.filter(
          (pair) => pair.persona === id && pair.comparison === "same_words"
        )
      ).rather,
    ])
  ),
};

process.stdout.write(`${JSON.stringify(report, undefined, 1)}\n`);
for (const { conversation, lowercase, sentence } of written) {
  process.stdout.write(
    `\n${conversation.id}: ${conversation.said}\n  lower: ${JSON.stringify(lowercase.seen)}\n  sent:  ${JSON.stringify(sentence.seen)}\n`
  );
}
process.stdout.write(`\n${liveBudget.summary()}\n`);
const output = option("json");
if (output) {
  writeFileSync(
    output,
    JSON.stringify({ report, written, pairs }, undefined, 1)
  );
}
