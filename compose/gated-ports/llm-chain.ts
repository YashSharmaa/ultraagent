/**
 * A market's chain for a model call. A model fails while it is streaming, long after any
 * gate call has returned, so the chain has to be driven from inside the call itself:
 * policy is asked again each time, each adapter is tried in the market's order, and the
 * moment one has produced output there is nothing left to fail over to.
 *
 * It holds the framework's call as an opaque value and passes it through unread.
 */
import { z } from "zod";
import { routeChain, sessionLedger } from "@config/settings";
import { EmptyChainError, PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { isDrivableModel, LlmUnavailableError } from "@core/ports/llm";
import { extraTimeFor } from "@core/ports/llm-route/model";
import type {
  DrivableModel,
  ModelCall,
  ModelObservation,
  RuntimeModelBinding,
  RuntimeModelRequest,
} from "@core/ports/llm";
import { moveReasonOfFailure } from "@core/telemetry/moves";
import type { registryTextKinds } from "@core/telemetry/counters";
import { failureReasonOf } from "../gate";
import type { GateSeat, PortGate, RouteMove } from "../gate";

/** Applied when no adapter states a budget. The same default an adapter uses. */
const defaultBudgetMs = 60_000;

/**
 * The prompt registry's runtime gate (design 5.3, decisions PRG20 and PRG22): a call's texts that
 * came in as plain words, one point per kind with any, labelled with the market and population. A
 * metric, and on `decide` and `complete` a refusal of a plain question or system part since every
 * batch landed (`RegistryUnregisteredError`, PRG197, PRG211). Every model call the gate makes
 * counts here: `decide` and `complete` (`gatedLlmPort`), and each call the framework drives on a
 * bound model (`bindRouteChain`: the root's turns, the subagents', the code agent's, the default
 * provider's), once per attempt the gate admits.
 */
export function noteUnregistered(
  gate: PortGate,
  ctl: Ctl,
  counts: Readonly<Partial<Record<(typeof registryTextKinds)[number], number>>>
) {
  for (const [kind, count] of Object.entries(counts)) {
    if (count === 0) continue;
    gate.telemetry.metric("registry.unregistered", count, {
      market: ctl.market,
      population: ctl.trace?.population,
      kind,
    });
  }
  // Registered text the live registry does not hold goes to no model as registered: the call
  // throws before it goes, in production too since every batch landed (design 5.3, decisions PRG94,
  // PRG197 and PRG211: deny by default).
  if ((counts.stray ?? 0) > 0) {
    throw new RegistryStrayError();
  }
}

/**
 * A call carried a question, a system part or a tool's description as plain words, which only came
 * round the type (by `any` or a cast): it goes to no model, in every composition (the registry
 * release, decisions PRG197 and PRG211; a tool's description on `complete` too since the release's
 * fix made `LlmTool.description` registered text by type, PRG215). A bound model's own count stays
 * a count, since the framework hands every text over as a string (`bindRouteChain`), but for a
 * session no person writes into once `sessionLedger.unknown` is `refuse`: there a text the ledger
 * at the model's door lacks refuses its call (registry batch 7b, PRG246).
 */
export class RegistryUnregisteredError extends PortError {
  constructor() {
    super(
      "registry.unregistered",
      "A model call carried model-facing words that are not the prompt registry's.",
      { retryable: false }
    );
    this.name = "RegistryUnregisteredError";
  }
}

/** A call carried registered text whose artifact or words the live registry does not hold. */
class RegistryStrayError extends PortError {
  constructor() {
    super(
      "registry.stray",
      "A model call carried registered text the live prompt registry does not hold.",
      { retryable: false }
    );
    this.name = "RegistryStrayError";
  }
}

type LlmSeat = GateSeat<"llm">;

/**
 * A clock on one adapter's chance to produce output. It stops once it has: when the route says its
 * first output came, held or not (decision BV2), or when the call comes back.
 */
function firstOutputWindow(parent: AbortSignal | undefined, ms: number) {
  const controller = new AbortController();
  let elapsed = false;
  let begun = false;
  const timer = setTimeout(() => {
    elapsed = true;
    controller.abort(new DOMException("Window elapsed.", "TimeoutError"));
  }, ms);
  const follow = () => {
    controller.abort(parent?.reason);
  };
  if (parent?.aborted) follow();
  else parent?.addEventListener("abort", follow, { once: true });
  return {
    signal: controller.signal,
    get elapsed() {
      return elapsed;
    },
    /** Its first output came, which a held reply or a summary keeps from the person until whole. */
    get begun() {
      return begun;
    },
    began() {
      begun = true;
      clearTimeout(timer);
    },
    stopClock() {
      clearTimeout(timer);
    },
    release() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", follow);
    },
  };
}

function safely(
  observe: RuntimeModelRequest["observe"],
  observation: ModelObservation
) {
  try {
    observe?.(observation);
  } catch {
    // An observer must never break a model call.
  }
}

function drivable(binding: RuntimeModelBinding): DrivableModel {
  if (!isDrivableModel(binding.model)) {
    throw new PortError(
      "llm.not_drivable",
      "An adapter returned a model that cannot be driven."
    );
  }
  return binding.model;
}

const carriedPrompt = z.looseObject({ prompt: z.array(z.unknown()) });

/** The call is held unread, apart from how much it carries. See `extraTimeFor`. */
function promptOf(call: ModelCall) {
  const carried = carriedPrompt.safeParse(call);
  return carried.success ? carried.data.prompt : undefined;
}

/** This call's own abort. Never a reason to try anyone else. */
function callerGaveUp(call: ModelCall, ctl: Ctl) {
  return call.abortSignal?.aborted === true || ctl.signal.aborted;
}

/** A child holds what it was granted, and a coordinator holds nothing that would hold its turn. */
function grantHolds(
  request: Pick<RuntimeModelRequest, "onlyTools" | "withoutTools">,
  tool: string
) {
  return (
    (request.onlyTools === undefined || request.onlyTools.includes(tool)) &&
    request.withoutTools?.includes(tool) !== true
  );
}

export async function bindRouteChain(
  gate: PortGate,
  request: RuntimeModelRequest,
  ctl: Ctl
): Promise<RuntimeModelBinding> {
  // The route too, since a stack may hand one route to adapters of its own (EQ61), and whether it
  // is a group's, which the founders' own route adapters never take (BV1).
  const action = {
    channel: request.channel,
    route: request.route,
    inGroup: request.inGroup,
  };

  const bind = (
    seat: LlmSeat,
    scope: Ctl = ctl,
    observe: RuntimeModelRequest["observe"] = request.observe,
    started?: () => void,
    behindIt = false
  ) =>
    seat.port().runtimeModel(
      {
        ...request,
        behindIt,
        // Each user text reported by the ledger's keyed digest, as the door wrote it (PRG266).
        ledgerDigest: gate.ledgerDigest(),
        observe: (observation) => {
          gate.noteModelObservation(seat.adapter, observation, ctl);
          observe?.(observation);
        },
        outputStarted: () => {
          started?.();
          request.outputStarted?.();
        },
        admitCall: async (call) => {
          const admission = await gate.admitModelCall(
            seat.adapter,
            call,
            request.channel,
            ctl
          );
          const droppedTools = [
            ...admission.droppedTools,
            ...call.tools.filter((tool) => !grantHolds(request, tool)),
          ];
          if (admission.refusal === undefined) {
            // The framework hands every text over as a string, so none of them is registered
            // text: each system part and each description of a tool that stays on counts; and on
            // a session no person writes into, each message our code sent it (PRG225) that the
            // ledger lacks for that session's conversation, so the door never handed it there
            // (registry batch 7b, PRG246; PRG261); and on a person's own session, each text of the
            // call's own turn the door did not hand it, their words among what it did (PRG257).
            const session = await gate.unknownSessionWords(
              call.codeTexts.session,
              request.ledgerConversation
            );
            const person = await gate.unknownSessionWords(
              call.codeTexts.person,
              request.ledgerConversation
            );
            noteUnregistered(gate, ctl, {
              system: call.codeTexts.system,
              tool: call.codeTexts.describedTools.filter(
                (tool) => !droppedTools.includes(tool)
              ).length,
              session,
              "person-session": person,
            });
            // Such a text came round the door, by a forged type; once a soak shows none, a deploy
            // turns the count into a refusal of the call that carries one (design 3.6), a person's
            // session by a switch of its own, since its soak is its own.
            if (
              (session > 0 && sessionLedger.unknown === "refuse") ||
              (person > 0 && sessionLedger.personUnknown === "refuse")
            ) {
              throw new RegistryUnregisteredError();
            }
          }
          // A step near its limit calls only these, the rest still on the wire (LQC4).
          return {
            ...admission,
            droppedTools,
            callableTools: request.stepTools,
          };
        },
        admitToolCall: async (call) => {
          if (
            !grantHolds(request, call.toolName) ||
            (request.stepTools !== undefined &&
              !request.stepTools.includes(call.toolName))
          ) {
            throw new PortError(
              "llm.tool_not_granted",
              "A model called a tool it does not hold."
            );
          }
          await gate.admitToolCall(seat.adapter, call, request.channel, ctl);
        },
      },
      seat.metered(scope)
    );

  const seats = await gate.seats("llm", action, ctl);

  /** The route went to the next adapter in its chain: counted, so the founders hear why (BM4). */
  const noteMoved = (moved: RouteMove | undefined, to: string) => {
    if (moved) gate.noteRouteMoved({ route: request.route, moved, to }, ctl);
  };

  // One adapter has nothing to fail over to, so the framework holds its model directly.
  const [only] = seats;
  if (only && seats.length === 1) {
    only.used();
    try {
      const binding = await bind(only);
      // Policy kept the route's first adapter off, so this one answers each call it drives.
      noteMoved(only.passedOver, only.adapter);
      return binding;
    } catch (error) {
      only.failed(error);
      throw error;
    }
  }

  const bound: RuntimeModelBinding[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- Binding touches no network, and order is the point. */
  for (const seat of seats) {
    try {
      bound.push(await bind(seat));
    } catch (error) {
      seat.failed(error);
      if (seat === seats.at(-1) && bound.length === 0) throw error;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const [first] = bound;
  if (!first) {
    throw new LlmUnavailableError("no_adapter_bound");
  }

  async function run(
    call: ModelCall,
    invoke: (model: DrivableModel, call: ModelCall) => PromiseLike<object>
  ) {
    // A call that carries a file has longer, here as on the route: see `extraTimeFor`.
    const budgetMs =
      (first?.budgetMs ?? defaultBudgetMs) +
      extraTimeFor(promptOf(call)).budgetMs;
    const until = (start: number) =>
      Math.min(start + budgetMs, ctl.deadlineAt ?? Number.POSITIVE_INFINITY);
    let deadline = until(gate.now());

    let current: readonly LlmSeat[];
    try {
      current = await gate.seats("llm", action, ctl);
    } catch (error) {
      if (error instanceof EmptyChainError) {
        // The channel says why when the turn settles. Nothing else carries the reason.
        safely(request.observe, {
          type: "refused_by_policy",
          at: gate.now(),
          modelId: first?.model.modelId ?? "",
          feature: "chain",
        });
      }
      throw error;
    }

    let lastReason = "budget_exhausted";
    let heldRefusal: ModelObservation | undefined;
    // What the first seat said when it failed, which is why the route moved (BM4).
    let firstFailure: string | undefined;

    /* oxlint-disable eslint/no-await-in-loop -- An adapter gets its turn only when the one before it has failed. */
    for (const [index, seat] of current.entries()) {
      const remaining = deadline - gate.now();
      if (remaining <= 0) break;
      const seatsLeft = current.length - index;
      let binding: RuntimeModelBinding;
      let model: DrivableModel;
      try {
        binding = await bind(
          seat,
          // The caller's own deadline, and not the chain's: the window below holds this adapter to
          // its share until its first output, and from there it has its own route's budgets, as a
          // lone adapter does, so a reply that turns to tools gets its tools route's time and is
          // never cut off by the reply's (decision BV2).
          ctl,
          (observation) => {
            // Only the end of the chain knows whether this stopped the call.
            if (observation.type === "refused_by_policy") {
              heldRefusal = observation;
            } else {
              safely(request.observe, observation);
            }
          },
          // Its first output, held or not, is all this window waits for: a reply held to its end
          // and a summary come back whole, long after they began (decision BV2).
          // The window is set once this adapter is bound (below), before anything can begin.
          () => {
            window.began();
          },
          // Every seat but the last has another behind it, which answers rather than waits (ORV1).
          seatsLeft > 1
        );
        model = drivable(binding);
      } catch (error) {
        // A mistake in one adapter's route table is no reason to stop the others.
        seat.failed(error);
        lastReason = failureReasonOf(error);
        if (index === 0) firstFailure = lastReason;
        continue;
      }
      // Its share of what is left, and never less than it would wait for a first output alone, so a
      // slow answer that would have come is not handed on early; but the one behind keeps enough to
      // answer in (decision ORV9). The last adapter has everything that is left.
      const share = remaining / seatsLeft;
      const ownFirstOutputMs =
        (binding.firstOutputMs ?? 0) +
        extraTimeFor(promptOf(call)).firstOutputMs;
      const window = firstOutputWindow(
        call.abortSignal,
        seatsLeft > 1
          ? Math.max(
              share,
              Math.min(ownFirstOutputMs, remaining - routeChain.behindKeepsMs)
            )
          : share
      );
      try {
        seat.used();
        const result = await invoke(model, {
          ...call,
          abortSignal: window.signal,
        });
        // Output has started, or finished. From here the stream is the only story.
        window.stopClock();
        const [head] = current;
        noteMoved(
          head?.passedOver ??
            (index > 0 && head && firstFailure !== undefined
              ? {
                  adapter: head.adapter,
                  reason: moveReasonOfFailure(firstFailure),
                }
              : undefined),
          seat.adapter
        );
        return result;
      } catch (error) {
        window.release();
        if (callerGaveUp(call, ctl)) throw error;
        seat.failed(error);
        if (error instanceof PortError && !error.retryable) {
          // Only the turn's settlement can say why, and only if it is told.
          if (heldRefusal) safely(request.observe, heldRefusal);
          throw error;
        }
        lastReason = window.elapsed
          ? "first_output_timeout"
          : failureReasonOf(error);
        if (index === 0) firstFailure = lastReason;
        // It began an answer and then failed, and none of it reached the person, who would
        // otherwise be told it failed while the next adapter could still answer: whoever is next
        // has the chain's whole budget again, never just what this one left (decision BV2).
        if (window.begun) deadline = until(gate.now());
        safely(request.observe, {
          type: "failover",
          at: gate.now(),
          modelId: model.modelId,
          reason: lastReason,
        });
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    if (heldRefusal && lastReason === "refused_by_policy") {
      safely(request.observe, heldRefusal);
    }
    // Nobody answered: the call ends as the route's own first adapter would have ended it alone, for
    // its reason, so an adapter behind it that could not help either (its credit gone, its rate
    // limit hit) never changes how a failure is counted or said (decision ORV14).
    throw new LlmUnavailableError(firstFailure ?? lastReason);
  }

  const model: DrivableModel & {
    readonly specificationVersion: string;
    readonly supportedUrls: Readonly<Record<string, never>>;
  } = {
    specificationVersion: drivableIdentity(first).specificationVersion,
    // The framework reads this to apply what it knows about a vendor's models.
    provider: first.model.provider,
    modelId: first.model.modelId,
    // Any adapter may end up serving, so nothing is assumed about fetching a URL.
    supportedUrls: {},
    doGenerate: (call) => run(call, (next, given) => next.doGenerate(given)),
    doStream: (call) => run(call, (next, given) => next.doStream(given)),
  };

  return {
    model,
    // The smallest, because any of them may end up holding this conversation.
    modelContextWindowTokens: Math.min(
      ...bound.map((binding) => binding.modelContextWindowTokens)
    ),
    reasoning: first.reasoning,
    modelOptions: first.modelOptions,
    degraded: first.degraded,
    budgetMs: first.budgetMs,
  };
}

const identitySchema = z.looseObject({
  specificationVersion: z.string(),
});

function drivableIdentity(binding: RuntimeModelBinding) {
  return identitySchema.parse(binding.model);
}
