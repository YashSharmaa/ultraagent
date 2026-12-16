import {
  defineMemoryProvider,
  type MemoryOperationContext,
  type MemoryScopeContext,
} from "eve/memory";
import { z } from "zod";
import { withCodedFailure, withoutNul } from "@agent/lib/coded-failure";
import { lookBackAfterTurn } from "@agent/lib/memory/open-loops";
import {
  incognitoOn,
  personalMemoryOff,
} from "@agent/lib/messaging/attributes";
import {
  memoryConsentAsking,
  memoryConsentGate,
  noteHealthConsent,
} from "@agent/lib/messaging/health";
import { memoryGate, savedWords } from "@agent/lib/messaging/taint";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { openWorkIndex } from "@config/settings";
import { resolveModeValue } from "@agent/lib/mode";
import {
  findWorkstreams,
  forgetWorkstream,
  readWorkstream,
  recallWorkstreams,
  saveWorkstream,
} from "@db/services/workstreams";
import {
  findWorkstreamsSchema,
  forgetWorkstreamSchema,
  saveWorkstreamSchema,
  workstreamIdSchema,
} from "@shared/workstreams/schema";
import { registeredTool } from "@agent/lib/registry/define";
import { registeredMemory } from "@agent/lib/registry/definitions";
import { recalledMessage, recallSession } from "@agent/lib/memory/recall-words";

function interactiveWorkstreamScope(
  context: Pick<MemoryScopeContext, "session">
) {
  const caller = context.session.auth.current;
  if (
    caller?.principalType !== "user" ||
    !z.string().min(1).safeParse(caller.attributes.workspaceId).success
  )
    return null;
  const scope = scopeFromPrincipal(caller);
  return resolveModeValue(context, { interactive: scope });
}

/** A field cut to its cap, with an ellipsis where it was cut. */
function clipped(text: string | undefined, chars: number) {
  if (text === undefined || text.length <= chars) return text;
  return `${text.slice(0, chars - 1).trimEnd()}…`;
}

/**
 * The open-work index as a turn recalls it: its newest items, each field clipped (F71, decision
 * CSP3). It only has to say which item is which: `workstreams__read` reads one whole.
 */
function indexForRecall(
  index: Awaited<ReturnType<typeof recallWorkstreams>>
): Awaited<ReturnType<typeof recallWorkstreams>> {
  const kept = index.items.slice(0, openWorkIndex.items);
  return {
    items: kept.map((item) => ({
      ...item,
      title: clipped(item.title, openWorkIndex.titleChars),
      objective: clipped(item.objective, openWorkIndex.objectiveChars),
      nextStep: clipped(item.nextStep, openWorkIndex.nextStepChars),
    })),
    hasMore: index.hasMore || index.items.length > kept.length,
  };
}

async function recall(context: MemoryOperationContext) {
  const scope = interactiveWorkstreamScope(context);
  if (!scope) return null;
  context.abortSignal.throwIfAborted();
  const index = await withCodedFailure(() =>
    recallWorkstreams(scope, context.memory.scope.key)
  );
  context.abortSignal.throwIfAborted();
  // Always supersede the index, including when every workstream was closed or forgotten. Its words
  // are the registry's (`note/memory.workstreams`), through the door, recorded first (PRG256).
  const { prompts, ledger } = await recallSession(context.session.auth);
  return {
    messages: [
      await recalledMessage(
        "workstreams-index",
        prompts.text("note/memory.workstreams", {
          index: JSON.stringify(indexForRecall(index)),
        }),
        ledger
      ),
    ],
  };
}

/** A field read as a sentence of its own. */
const asSentence = (text: string) =>
  /[.!?…]$/u.test(text) ? text : `${text}.`;

/**
 * What a person reads of a piece of work being kept, when they are asked (SXS2-C2-9): its name and
 * what it is for, its notes, its next step and what each source said, in the words written for
 * them. Never its id (a slug such as "acme-logistics-pilot"), its status or when its sources were
 * seen, which the acceptance run's question showed as "acme-logistics-pilot. Acme Logistics pilot.
 * ... pilot.. active. ... and 94 more characters". Every field of words stays in it, since what a
 * question asks about can be in any of them: a display without the notes asked for consent to
 * keep a line about diabetes and quoted none of it (its cold check). What is judged stays every
 * field (`savedWords`), and the question is quoted around what it asks about.
 */
function workShown(input: z.infer<typeof saveWorkstreamSchema>) {
  // What the framework hands over is the checked input; anything else is shown as it is judged.
  const content = saveWorkstreamSchema.shape.content.safeParse(input.content);
  if (!content.success) return savedWords(input);
  const { title, objective, notes, nextStep, sources } = content.data;
  return [
    `${title}: ${asSentence(objective)}`,
    notes === "" ? "" : asSentence(notes),
    nextStep === "" ? "" : `Next: ${asSentence(nextStep)}`,
    ...sources.map(({ observation, reference }) =>
      asSentence(`${observation} (${reference})`)
    ),
  ]
    .filter((part) => part !== "")
    .join(" ");
}

/** Keeping detailed notes on a piece of work, which nothing in incognito offers. */
function saveTool(
  scope: NonNullable<ReturnType<typeof interactiveWorkstreamScope>>,
  key: string
) {
  return registeredTool("tool/workstreams.save", {
    inputSchema: saveWorkstreamSchema,
    approval: {
      request: memoryConsentGate(savedWords),
      prompt: memoryConsentAsking(savedWords, workShown),
    },
    execute: async (input, ctx) => {
      await noteHealthConsent(ctx.session.auth, savedWords(input));
      return withCodedFailure(() =>
        saveWorkstream(
          scope,
          key,
          withoutNul(input),
          `${ctx.session.id}:${ctx.callId}`,
          ctx.session.id
        )
      );
    },
  });
}

// Its description is its seed's as deployed (`memory/workstreams`).
export default registeredMemory("memory/workstreams", {
  // Named, as the profile's is, because the framework's default digests the folder this runs
  // from, and a move would leave everyone's open work behind (cold audit 71).
  // `db/migrations/0072_*` moved every row here.
  namespace: "workstreams-v1",
  scope(context) {
    if (personalMemoryOff(context.session.auth)) return null;
    return interactiveWorkstreamScope(context)?.workspaceId ?? null;
  },
  provider: defineMemoryProvider({
    recall: { "turn.started": recall },
    capture: {
      // What a turn left open is noted after it, so a model answering a text need not stop to.
      // Nothing is noted from a turn in incognito (decision RR13), which keeps nothing.
      "turn.completed": (context) => {
        const scope = interactiveWorkstreamScope(context);
        if (scope && !incognitoOn(context.session.auth)) {
          lookBackAfterTurn(context, scope);
        }
      },
    },
    async tools(context) {
      const scope = interactiveWorkstreamScope(context);
      if (!scope) return null;
      const key = context.memory.scope.key;
      // In incognito it still reads and forgets, and keeps nothing new (RR13, as the profile's).
      const keeps = !incognitoOn(context.session.auth);
      return {
        find: registeredTool("tool/workstreams.find", {
          inputSchema: findWorkstreamsSchema,
          execute: (input) =>
            withCodedFailure(() =>
              findWorkstreams(scope, key, withoutNul(input))
            ),
        }),
        read: registeredTool("tool/workstreams.read", {
          inputSchema: z.strictObject({ id: workstreamIdSchema }),
          execute: ({ id }) =>
            withCodedFailure(() => readWorkstream(scope, key, withoutNul(id))),
        }),
        // oxlint-disable-next-line anti-slop/no-conditional-empty-object-spread -- Leaving the tool out is the point: incognito offers no way to keep.
        ...(keeps ? { save: saveTool(scope, key) } : {}),
        forget: registeredTool("tool/workstreams.forget", {
          inputSchema: forgetWorkstreamSchema,
          approval: {
            request: memoryGate(() => ""),
            prompt: () => "Okay to forget this for good?",
          },
          execute: (input, ctx) =>
            withCodedFailure(() =>
              forgetWorkstream(
                scope,
                key,
                withoutNul(input),
                `${ctx.session.id}:${ctx.callId}`
              )
            ),
        }),
      };
    },
  }),
});
