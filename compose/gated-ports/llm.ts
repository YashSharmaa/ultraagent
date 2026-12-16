import { scanForCards } from "@core/safety/card-guard";
import { workOfDecideFamily } from "@core/telemetry/work";
import { isValueOnly } from "@core/turn/chance";
import { isRegistered } from "@core/ports/registered-text";
import { registeredWithoutCards } from "@core/control-plane/registry/cards";
import type { registryTextKinds } from "@core/telemetry/counters";
import type {
  CompleteRequest,
  DecideQuestion,
  DecideResult,
  LlmMessage,
  LlmPort,
} from "@core/ports/llm";
import type { DecideFamily } from "@core/control-plane/types";
import type { Ctl } from "@core/ports/common";
import type { PortGate } from "../gate";
import {
  bindRouteChain,
  noteUnregistered,
  RegistryUnregisteredError,
} from "./llm-chain";

function requestFeatures(request: CompleteRequest) {
  const hasImage = request.messages.some((message) =>
    message.content.some((part) => part.type === "image")
  );
  // An image is a declared feature whether or not the caller remembers to say so.
  return [
    ...new Set([...(request.features ?? []), ...(hasImage ? ["vision"] : [])]),
  ];
}

/**
 * Whatever a caller read from where, no card goes on to a vendor. See `card-guard`. A system
 * message is scrubbed too: its words are registered, but a seed's slot can carry a person's own,
 * such as what they asked of the email draft writer (PRG40). A registered part stays registered,
 * under its artifact. A plain string that came round the type by `any` is left as it is: the count
 * below names it, and the provider's writer refuses it before any word goes (`registeredWords`).
 */
function withoutCardDetails(
  messages: readonly LlmMessage[]
): readonly LlmMessage[] {
  return messages.map((message) =>
    message.role === "system"
      ? {
          ...message,
          content: message.content.map((part) =>
            isRegistered(part.text)
              ? { ...part, text: registeredWithoutCards(part.text) }
              : part
          ),
        }
      : {
          ...message,
          content: message.content.map((part) =>
            part.type === "text"
              ? { ...part, text: scanForCards(part.text).scrubbed }
              : part
          ),
        }
  );
}

/**
 * A quick decision's cost row says which family it was, on the trace it rides (decision OV4).
 * The safety read and the second reading of age are written as the message's own family, so no
 * row says someone's words tripped one (OV18).
 */
function stampedForDecision(ctl: Ctl, family: DecideFamily | undefined): Ctl {
  return ctl.trace
    ? { ...ctl, trace: { ...ctl.trace, work: workOfDecideFamily(family) } }
    : ctl;
}

/**
 * A quick decision answered with a value and no chance (`DC-MISSING-PROB`): one point a call, by the
 * work code its cost row carries, never by its family, so no point says someone's words were read
 * for safety (OV18). The readers take such an answer as unsettled (decision QQ1); this counts how
 * often they have to, and on what work.
 */
function countValueOnly(
  gate: PortGate,
  ctl: Ctl,
  family: DecideFamily | undefined,
  result: DecideResult
) {
  if (!result.answers.some(isValueOnly)) return;
  gate.telemetry.metric("decide.value_only", 1, {
    market: ctl.market,
    population: ctl.trace?.population,
    kind: workOfDecideFamily(family),
  });
}

/**
 * Which adapter answered a turn's triage (DC-DRIFT-ALARM; decision SQ5): one point a call of the
 * message family on the triage route, labelled with the adapter that served it after any
 * failover. AL19 watches the share each adapter answers, so a Jev that gives up more often, and
 * Decisions taking its place, shows.
 */
function countAnswered(
  gate: PortGate,
  ctl: Ctl,
  request: {
    readonly route: string;
    readonly family?: DecideFamily | undefined;
  },
  adapter: string | undefined
) {
  if (adapter === undefined) return;
  if (request.route !== "triage" || request.family !== "message") return;
  gate.telemetry.metric("triage.answered", 1, {
    market: ctl.market,
    population: ctl.trace?.population,
    adapter,
  });
}

/**
 * A system message's text parts: what the code tells the model, never a person's words. The type
 * takes only registered text there since batch 2, so the gate counts what reaches it by `any`.
 */
function systemTexts(messages: readonly LlmMessage[]): readonly unknown[] {
  return messages.flatMap((message) =>
    message.role === "system" ? message.content.map((part) => part.text) : []
  );
}

/**
 * Every model-facing text a quick question carries: its prompt, and what each answer means. Each is
 * `RegisteredText` by type since batch 1 (decision PRG81); the gate still asks each one, for a
 * caller that reached it through `any` or a cast.
 */
function questionTexts(question: DecideQuestion): readonly unknown[] {
  if (question.kind === "choice") {
    return [
      question.prompt,
      ...question.options.flatMap((option) =>
        option.description === undefined ? [] : [option.description]
      ),
    ];
  }
  if (question.kind === "score") return [question.prompt, ...question.levels];
  return [question.prompt, question.whenTrue, question.whenFalse].filter(
    (text) => text !== undefined
  );
}

/** How many of these texts are plain words, not registered text. */
function plainWords(found: readonly unknown[]) {
  return found.filter((text) => !isRegistered(text)).length;
}

/**
 * The prompt registry's runtime gate on `decide` and `complete` (design 5.3, decision PRG20): how
 * many of a call's model-facing texts (each question's words, each system message's parts, each
 * tool's description) came in as plain words rather than as `RegisteredText`. A question's words
 * are registered text by type since batch 1 (PRG81), system parts since batch 2 (PRG40), and a
 * `complete()` tool's description since the registry release's fix (PRG214), so each counts only
 * where it came round the type, and then refuses the call. A bound model's calls count in
 * `bindRouteChain` (PRG22). Registered text the live registry does not hold counts as `stray` and
 * stops the call (PRG94, PRG211).
 */
function countUnregistered(
  gate: PortGate,
  ctl: Ctl,
  texts: Readonly<
    Record<
      // A session's messages are a bound model's call's alone (PRG225), a person's session's too
      // (PRG257): `decide` and `complete` carry none.
      Exclude<
        (typeof registryTextKinds)[number],
        "stray" | "session" | "person-session"
      >,
      readonly unknown[]
    >
  >
) {
  const strays = (found: readonly unknown[]) =>
    found.filter((text) => isRegistered(text) && !gate.promptsHold(text))
      .length;
  // Registered text the live registry does not hold counts as `stray`, whatever its kind: its
  // artifact is no live seed or row, or its words' digest is not the live one's (PRG94).
  const counts = {
    question: plainWords(texts.question),
    system: plainWords(texts.system),
    tool: plainWords(texts.tool),
    stray: strays(texts.question) + strays(texts.system) + strays(texts.tool),
  };
  noteUnregistered(gate, ctl, counts);
  // Deny by default once counted (design 5.3; the registry release, PRG197 and PRG211; its fix,
  // PRG214): a plain question, system part or tool description goes to no model, in any
  // composition. `LlmTool.description` is registered text by type, so a tool described in code
  // reaches this only round the type.
  if (counts.question > 0 || counts.system > 0 || counts.tool > 0) {
    throw new RegistryUnregisteredError();
  }
}

export function gatedLlmPort(gate: PortGate): LlmPort {
  return {
    decide: async (request, ctl) => {
      countUnregistered(gate, ctl, {
        question: request.questions.flatMap(questionTexts),
        system: systemTexts(request.input),
        tool: [],
      });
      let answeredBy: string | undefined;
      const result = await gate.call(
        "llm",
        {
          channel: request.channel,
          span: "triage.decide",
          pastTheCeiling: request.forSafety ?? request.alreadyPaidFor,
          decideFamily: request.family,
          // A quick question with no family of its own is still asked on its route, so it never
          // reaches the adapters a stack names for another route, such as the founders' reply
          // through OpenRouter (decision BV4). One with a family goes to that family's chain.
          route: request.route,
          carriesPersonWords: request.holdsNoPersonWords !== true,
          // A picture is what `vision` means, on a quick look as much as on a reply.
          features: request.input.some((message) =>
            message.content.some((part) => part.type === "image")
          )
            ? ["vision"]
            : undefined,
        },
        stampedForDecision(ctl, request.family),
        async (port, adapter, watched) => {
          const answer = await port.decide(
            { ...request, input: withoutCardDetails(request.input) },
            watched
          );
          answeredBy = adapter;
          return answer;
        }
      );
      countValueOnly(gate, ctl, request.family, result);
      countAnswered(gate, ctl, request, answeredBy);
      // Which arm of the chain answered, for a reading whose yes counts from a measured arm alone
      // (OA20): the failover's answer is known as the failover's.
      return { ...result, answeredBy };
    },
    // Async, so a refusal by the registry's gate is the call's rejection, never a throw (PRG94).
    complete: async (request, ctl) => {
      countUnregistered(gate, ctl, {
        question: [],
        system: systemTexts(request.messages),
        tool: (request.tools ?? []).map((tool) => tool.description),
      });
      return gate.call(
        "llm",
        {
          features: requestFeatures(request),
          span: "none",
          route: request.route,
          // A group's call stays on the stack's own adapters (BV1, MFA5), and one that does not say
          // it holds no group's words is read as a group's (MFV3).
          inGroup: request.inGroup !== false,
        },
        ctl,
        (port, _adapter, watched, _note, behindIt) =>
          port.complete(
            {
              ...request,
              messages: withoutCardDetails(request.messages),
              behindIt,
            },
            watched
          )
      );
    },
    // The binding says nothing about what a call will use, so each call asks again.
    runtimeModel: (request, ctl) => bindRouteChain(gate, request, ctl),
  };
}
