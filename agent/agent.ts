import { z } from "zod";
import { defineAgent, defineDynamic } from "eve";
import { productionComposition } from "@compose/production";
import { featureOnIn, ownEntry } from "@core/control-plane/decide";
import { EmptyChainError } from "@core/ports/common";
import type { ModelObservation } from "@core/ports/llm";
import { promptCacheKeyFor } from "@agent/lib/messaging/prompt-version";
import { turnPrompts } from "@agent/lib/registry/turn";
import {
  inGroupChat,
  messagingAuthenticator,
  turnAttributes,
} from "@agent/lib/messaging/attributes";
import { saidWholeOnly } from "@agent/lib/messaging/outbound";
import { heldForTheBurst } from "@agent/lib/messaging/burst-hold";
import { noteReleasedBubble } from "@agent/lib/messaging/first-bubble";
import { withToolResultsBounded } from "@agent/lib/messaging/tool-results";
import {
  noteTurnModelCall,
  noteTurnObservation,
} from "@agent/lib/messaging/tool-counts";
import { compactionAsk, inTurnCompactionShare } from "@core/turn/compaction";
import { bubbleCap, depthReply } from "@config/settings";
import { turnToolGrant } from "@agent/lib/turn-tools";
import { recordStage, recordTag, logFailure } from "@agent/lib/messaging/trace";
import { spendCeilingCode } from "@core/turn/delivery";
import { frameworkSelection } from "@agent/lib/runtime-model";
import { withSummariesChecked } from "@agent/lib/orchestration/compaction-check";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { beforeWorkerStep } from "@agent/lib/orchestration/worker";
import { scheduledRunIdentity } from "@agent/lib/schedules/identity";
import {
  beforeRoutineStep,
  routineReadsOnly,
} from "@agent/lib/schedules/limits";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { askedFirst } from "@agent/lib/messaging/asked-first";
import { recommendedGoesAhead } from "@agent/lib/messaging/recommended";
import { pastChatTurnCap } from "@agent/lib/messaging/turn-steps";
import { db } from "@db";
import {
  countTurnToolFault,
  recordConversationTurnError,
  recordTurnProgress,
} from "@db/services/messaging";
import { replyWordsSentOnTurn } from "@db/services/said-on-turn";
import { isScheduledAgentRunLeaseActive } from "@db/services/scheduled-agent-run-leases";

/**
 * The framework's own words at the head of a summary, at the version we pin: after a compaction it
 * replays the last thing they sent, files included, and the route model sends that replay without
 * its documents once a newer message of theirs follows it (decision XD5).
 */
const summaryHead = "Summary of our conversation so far:";

/**
 * The framework's own first words on the call that writes a summary, at the version we pin. The
 * route model gives that call a summary's rules, not a reply's: one try with no sentinel re-run,
 * nothing written to a cache, room for 4,000 tokens and the work label `compaction` (decision CS2).
 */
const summaryCallHead =
  "You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.";

/** Record what the model wrapper reports. Times and closed-set tags, never content. */
function observerFor(turnKey: string, contextWindow: () => number) {
  return (observation: ModelObservation) => {
    switch (observation.type) {
      case "request":
        recordStage(turnKey, "model_request", observation.at);
        return;
      case "first_text":
        recordStage(turnKey, "model_first_text", observation.at);
        return;
      case "first_bubble_settled":
        // C1 step 1's shadow mark, once a turn: the first write wins, so a later attempt's bubble
        // never moves it (BOB2). A row written before it has none, which reads as not measured.
        void recordTurnProgress(db, turnKey, {
          firstStages: { first_bubble_settled: observation.at },
        }).catch((cause: unknown) => {
          logFailure("trace", cause);
        });
        // C1 step 2: where it was asked to go early, whether it did, and how long it was, so the
        // sender can send it as it arrives (BOB12). A count, never words.
        if (observation.released !== undefined) {
          recordTag(
            turnKey,
            "first_bubble_release",
            observation.released > 0 ? "released" : "held"
          );
          if (observation.released > 0) {
            noteReleasedBubble(turnKey, observation.released);
          }
        }
        return;
      case "first_bubble_cut":
        // The reply ended at its early first bubble, and why, by a closed code (BOB12).
        recordTag(turnKey, "first_bubble_cut", observation.reason);
        return;
      case "finished": {
        recordStage(turnKey, "model_finished", observation.at);
        // Soon is once they have gone quiet; now is at the cap, as a turn ends (CS4). Neither is
        // ever taken back by a smaller call later in the same turn.
        const ask = compactionAsk(observation, contextWindow());
        if (ask !== "none") recordTag(turnKey, "compact_soon", "1");
        if (ask === "now") recordTag(turnKey, "compact_now", "1");
        noteTurnObservation(turnKey, observation);
        return;
      }
      case "tool_call_fault":
        // On the turn's row as it happens, since nothing after the stream ever sees it (CS5).
        void countTurnToolFault(db, turnKey, observation.fault).catch(
          (cause: unknown) => {
            logFailure("trace", cause);
          }
        );
        return;
      case "tool_not_granted":
        noteTurnObservation(turnKey, observation);
        return;
      case "rerun_with_tools":
        noteTurnObservation(turnKey, observation);
        recordTag(turnKey, observation.type, observation.modelId);
        // Which kind of hand-over re-ran it, by a closed code, never words (SP-T, decision SPB3).
        recordTag(turnKey, "sentinel_kind", observation.sentinel ?? "unknown");
        return;
      case "tier_degraded":
        recordTag(
          turnKey,
          `degraded_${observation.setting}`,
          `${observation.asked}->${observation.sent}`
        );
        return;
      case "refused_by_policy":
        // The channel says why when the turn settles. Nothing else carries the reason.
        recordTag(turnKey, observation.type, observation.feature);
        void recordConversationTurnError(
          db,
          turnKey,
          observation.feature === "spend_ceiling"
            ? spendCeilingCode
            : "chain.empty"
        ).catch((cause: unknown) => {
          logFailure("turn error", cause);
        });
        return;
      default:
        noteTurnObservation(turnKey, observation);
        recordTag(turnKey, observation.type, observation.modelId);
    }
  };
}

export default defineAgent({
  build: {
    externalDependencies: [
      // A native addon, and two parsers a worker thread finds by their paths on disk.
      "sharp",
      "heic-convert",
      "unpdf",
      // Reads its own font files by their paths on disk.
      "pdfkit",
      // Finds its browser list by its path on disk.
      "playwright-core",
    ],
  },
  defaultTools: false,
  // A routine that only looks something up holds read tools alone: every call the model makes in
  // its run, built-in, connection and subagent calls included, passes this first (RV-2, R6). And
  // nothing irreversible starts in a turn that asked them something and has not heard back (LPA4).
  // A question with the coordinator's own recommended choice, not about their consent or money,
  // goes ahead with that choice and says so (C3).
  approval: (context) =>
    askedFirst(context) ??
    routineReadsOnly(context) ??
    recommendedGoesAhead(context),
  // Sessions live in the cell's own Postgres, so any replica can continue any of them and a
  // crashed one is picked up by the next. See docs/architecture.md 7. The name is this package's
  // own, for the world in `lib/workflow-world.ts`, which is that Postgres world with its queue
  // route shut to anyone outside the process.
  experimental: { workflow: { world: "#workflow-world" } },
  // Eve resolves this before every model call. It reads no database on a normal turn:
  // the market and route arrive with the message, and the control plane is cached.
  // A scheduled run is the one exception, because its lease must be rechecked per step.
  model: defineDynamic(async (ctx) => {
    const scheduledRun = scheduledRunIdentity(ctx.session.auth);
    if (
      scheduledRun &&
      !(await isScheduledAgentRunLeaseActive(
        scheduledRun.runId,
        scheduledRun.leaseToken
      ))
    ) {
      throw new Error("The scheduled run lease is no longer active.");
    }
    // A routine's run is held to its steps and its deadline as a job is (decision NL11).
    const routineStep = scheduledRun
      ? await beforeRoutineStep(scheduledRun)
      : undefined;

    // A worker is asked for every step it takes, and this is where its limits hold.
    const worker = taskWorkerIdentity(ctx.session.auth);
    const step = worker ? await beforeWorkerStep(worker) : routineStep;
    const resolved = await resolveTurnRouting(ctx.session.auth);
    // Past its cap on model calls, a person's turn answers in words: tools off, re-run included.
    const capped =
      !worker &&
      resolved.turnKey !== undefined &&
      pastChatTurnCap(resolved.turnKey);
    const routing = capped
      ? { ...resolved, route: "reply" as const, toolsRoute: "reply" as const }
      : resolved;
    const { turnKey } = routing;
    if (capped && turnKey) recordTag(turnKey, "turn_cap", "1");
    // One more model call on this person's turn, for the row it settles with (CS5).
    if (!worker && turnKey) noteTurnModelCall(turnKey, capped);
    const stack = productionComposition.stackFor(routing.market, {
      asDeployment: routing.asDeployment,
    });
    // What this call may hold, the same grant each tool file's definition reads, so what the
    // framework counts is what can go on the wire (decision EQ90): a worker's own tools, nothing
    // during a crisis pause, a group's tools in a group, and never what would keep a turn open.
    const grant = turnToolGrant(ctx.session.auth);
    let contextWindow = Number.POSITIVE_INFINITY;
    const turn = turnAttributes(ctx.session.auth);
    // A person's own turn, not a worker's, a child's or a crisis pause's: only there is the reply
    // held whole read for its first bubble, and only on the chat route may the beta-one speed
    // switches change it (C1, BOB10).
    const persons =
      !worker &&
      turnKey !== undefined &&
      !ctx.session.parent &&
      turn !== undefined;
    // Read as the gate reads a feature, so a country's kill reaches them; `judgeChatReplies` as the
    // reply check itself reads it, so the two never disagree on a turn. A plane that cannot be read
    // leaves both switches off, as shipped, and never fails the turn before the model is asked: the
    // read is outside the turn's own error handling (BOV2).
    const chatSwitches =
      persons && turn.route === "chat" && turn.crisis !== true
        ? await productionComposition.source.effective().then(
            ({ plane }) => ({
              early:
                featureOnIn(plane, routing.market, "chatFirstBubbleEarly") &&
                ownEntry(plane.markets, routing.market)?.features
                  .judgeChatReplies !== true,
              handOver: featureOnIn(
                plane,
                routing.market,
                "chatSentinelHandOver"
              ),
            }),
            (cause: unknown) => {
              // Logged at the early first bubble's own place, from the closed list (BOV2).
              logFailure("first bubble", cause);
              return undefined;
            }
          )
        : undefined;
    // Where a first bubble may go early, what this turn's replies already put in front of the
    // person, from the record of what was sent (BOV10): a call the framework runs again after a
    // process stopped between a bubble and the rest, or a new call after a stop or steer, is told
    // those words and carries on from them, and lets no bubble of its own go early. Read only with
    // the switch on, so a turn as shipped reads nothing more. A record that cannot be read lets
    // nothing go early on this call, and never fails the turn.
    const alreadySaid =
      chatSwitches?.early === true &&
      turn !== undefined &&
      turnKey !== undefined
        ? await replyWordsSentOnTurn(db, {
            conversationId: turn.conversationId,
            turnKey,
          }).catch((cause: unknown) => {
            logFailure("first bubble", cause);
            return undefined;
          })
        : [];
    // The turn's one view of the prompt registry, pinned for every call on it (design 4): its set
    // labels this call, and its versions make the cache key. Nothing reads its words here yet, so a
    // registry this process cannot read leaves the deployed key and no label, and fails no turn.
    const prompts = await turnPrompts({
      turnKey,
      market: routing.market,
      population: routing.population,
    }).catch((cause: unknown) => {
      logFailure("prompt registry", cause);
      return undefined;
    });
    try {
      const binding = await stack.llm.runtimeModel(
        {
          route: routing.route,
          channel: routing.channel,
          // A worker's, a scheduled run's or a child's session: no person writes into it, so the
          // gate counts every message on it as our code's (registry batch 7, PRG225).
          noPerson: !persons,
          // Whose record of what the door handed it the gate reads (PRG261): the person's own
          // conversation, or the one a worker's task or a routine's run was written under; a
          // child's or the framework's own session names none, so none of its texts is known.
          ledgerConversation: persons
            ? { conversationId: turn.conversationId }
            : step?.ledger,
          // A group's turn carries what others in the room wrote, so it never runs on the founders'
          // own best model, whatever their market's internal stack names (decision BV1).
          inGroup: inGroupChat(ctx.session.auth),
          promptCacheKey: promptCacheKeyFor(prompts),
          toolsRoute: routing.toolsRoute,
          // A step near its limits narrows it further, which only the wire can hear.
          onlyTools: step?.onlyTools ?? grant.only,
          // Near a limit, what this one call may call, every other tool still on the wire so the
          // prompt's cached prefix holds (LQC4).
          stepTools: step?.stepTools,
          withoutTools: grant.without,
          // So a summary's replay of the turn before sends no document again (XD5).
          summaryHead,
          // So the summary call itself runs as a summary, not as a reply (CS2).
          summaryCallHead,
          // A person's held reply is read for its first bubble by the shape the sender packs it to,
          // held to the founders' shape unless they asked for depth (C1, BOB3, FRS1).
          firstBubble: persons
            ? {
                ...(turn.depth === true
                  ? { allowance: "depth" as const }
                  : { allowance: "text" as const, cap: bubbleCap }),
                // C1 step 2, on the chat route only, and never where a market checks a reply whole
                // (`judgeChatReplies`), on a crisis turn or once a referral was given on the turn
                // (`saidWholeOnly`, so EQ state is read where EQ18 lists it, BOV1): there the
                // first bubble goes once settled (BOB12).
                release:
                  chatSwitches?.early === true &&
                  !saidWholeOnly(turn) &&
                  alreadySaid?.length === 0,
                alreadySaid:
                  alreadySaid !== undefined && alreadySaid.length > 0
                    ? alreadySaid
                    : undefined,
              }
            : undefined,
          // A plain reply that writes the work sentinel hands over to tools at once (BOB10).
          handOverAtSentinel: chatSwitches?.handOver === true,
          // More words where they plainly asked for depth, once the setting says so (W37).
          verbosity:
            turn?.depth === true && depthReply.verbosity === "medium"
              ? "medium"
              : undefined,
          observe: turnKey
            ? observerFor(turnKey, () => contextWindow)
            : undefined,
        },
        {
          market: routing.market,
          signal: new AbortController().signal,
          correlationHash: routing.correlationHash,
          deadlineAt: step?.deadlineAt,
          // What this call serves, for whom as a group, and whose account, stamped where routing
          // admitted the turn (observability join J3). `personRef` reaches the cost row and
          // nothing else; none of the three is ever read from what someone said (OV18).
          trace: routing.traceId
            ? {
                traceId: routing.traceId,
                turnKey,
                work: routing.work,
                population: routing.population,
                personRef: routing.personRef,
                artifactSet: prompts?.set,
              }
            : undefined,
        }
      );
      contextWindow = binding.modelContextWindowTokens;
      const selection = frameworkSelection(binding);
      const workspaceId = ctx.session.auth.current?.attributes.workspaceId;
      return {
        ...selection,
        model: heldForTheBurst(
          await withSummariesChecked(
            // Any single tool result is held to one bound on its way to the model (row 17), on
            // every call: a turn routed to a plain reply can re-run with tools on, and the bound
            // does nothing to a call with no result over it (A2B8).
            withToolResultsBounded(selection.model, turnKey),
            turn,
            z.string().safeParse(workspaceId).data
          ),
          turn,
          !ctx.session.parent &&
            ctx.session.auth.current?.authenticator === messagingAuthenticator
        ),
      };
    } catch (error) {
      if (turnKey && error instanceof EmptyChainError) {
        // The channel says why when the turn settles. Nothing else carries the reason.
        await recordConversationTurnError(db, turnKey, error.code).catch(
          (cause: unknown) => {
            logFailure("turn error", cause);
          }
        );
      }
      throw error;
    }
  }),
  // The safety net: a fraction of the model's context window, 95,000 tokens on a one million
  // token window and 99,750 on the 1,050,000 of OpenAI's, inside XI2's 80,000 to 100,000. The
  // framework counts every tool and system instruction a call's definitions resolve to against
  // it, whatever the route model leaves off the wire, and wave 9's tools brought them past the
  // 59,850 that 0.057 gave, so every turn failed (decision XI2). About 55,600 are fixed on a
  // person's turn now, counted per route as the installed version resolves it, since tool schemas
  // name their string formats without zod's regexes (EQ77), and `tool-chokepoints` fails once any
  // route has less than 35,000 tokens left (EQ91, EQ77). A person waits through this one, so
  // normally it never comes up: the channel compacts between turns once what was said is past
  // about 10,000 tokens, as a turn ends (XD5). The summary call runs on the turn's own route, so
  // its reasoning effort is the route's, set by the model wrapper.
  compaction: {
    threshold: inTurnCompactionShare,
  },
});
