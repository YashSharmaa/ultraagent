/**
 * Which model route and market a model call belongs to. It is read from the auth
 * attributes of the message driving the turn, fresh on every call, so a steering
 * message that changes the route changes the very next call.
 */
import type { SessionContext } from "eve/context";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { resolveMarketForPhone } from "@core/control-plane/market-resolution";
import { channelIdSchema } from "@core/control-plane/types";
import type { ChannelId, LlmRoute } from "@core/control-plane/types";
import { ownEntry } from "@core/control-plane/decide";
import { workerRouteOf } from "@core/orchestration/kinds";
import { populationOf } from "@core/telemetry/population";
import type { Population } from "@core/telemetry/population";
import { degradedRoute } from "@core/telemetry/spend";
import { workOfTurnRoute, workOfWorkerKind } from "@core/telemetry/work";
import type { WorkCode } from "@core/telemetry/work";
import { llmRouteForTurn } from "@core/turn/triage";
import {
  isScheduledAgentRunLeaseActive,
  isScheduledReportLeaseActive,
} from "@db/services/scheduled-agent-run-leases";
import { isProductionEnvironment } from "@shared/environment/env/control-plane";
import { usagePersonRef, userIdOfPrincipal } from "@shared/identity/usage-ref";
import { turnAttributes } from "./messaging/attributes";
import { logFailure } from "./messaging/trace";
import { rememberPopulation } from "./messaging/trace-scope";
import { taskWorkerIdentity } from "./orchestration/identity";
import { subjectHash } from "./messaging/subject";
import {
  scheduledReportIdentity,
  scheduledRunIdentity,
} from "./schedules/identity";
import { routinePerson } from "./schedules/person";
import { routineTraceOf } from "./schedules/trace";

export interface TurnRouting {
  readonly market: string;
  readonly route: LlmRoute;
  /** The channel this turn is on, so its toggle and rules reach the model. */
  readonly channel?: ChannelId | undefined;
  readonly correlationHash?: string | undefined;
  readonly turnKey?: string | undefined;
  /** Which inbound message this work is for. */
  readonly traceId?: string | undefined;
  /** Where a request that turns out to need tools goes. Left out, the coordinator. */
  readonly toolsRoute?: LlmRoute | undefined;
  /**
   * Work the deployment does for itself, with no person's subject to look up. Only a
   * scheduled run is: it was admitted when it was created, and its market is stored.
   */
  readonly asDeployment: boolean;
  /**
   * What the calls of this turn serve, as a closed code (decision OV4): from the route routing
   * chose or the worker's kind, never from what anyone said (OV18). A crisis turn is a reply.
   */
  readonly work: WorkCode;
  /** Which group this is for, never who (OV26). */
  readonly population: Population;
  /**
   * The person, under the usage purpose key (OV27), so two linked channels are one person. It
   * reaches the cost row and nothing else: never a span, a point or a vendor.
   */
  readonly personRef?: string | undefined;
}

const legacyAttributesSchema = z.object({
  phoneNumber: z.string().min(1).optional(),
  conversationChannel: z.string().optional(),
  // Empty on a schedule made before markets were stored with them.
  market: z.string().optional(),
});

/** What an older surface is called on the control plane, where its toggle lives. */
function legacyChannel(conversationChannel: string | undefined) {
  if (conversationChannel === "eve") return "web" as const;
  return undefined;
}

const scheduledAuthenticators: ReadonlySet<string> = new Set([
  "scheduled-result",
  "scheduled-worker",
  "scheduled-input",
]);

type SessionAuth = SessionContext["session"]["auth"];

/**
 * The person this work is for: the door's messages and a worker's both run as their account,
 * the home account once two channels are linked, so this is one person across channels.
 */
function personRefOf(auth: SessionAuth) {
  const userId = [auth.current, auth.initiator]
    .map((candidate) => userIdOfPrincipal(candidate?.principalId))
    .find((id) => id !== undefined);
  if (userId === undefined) return undefined;
  try {
    return usagePersonRef(userId);
  } catch (cause) {
    // No subject key here: the row takes its identity's ref when it is written, as any would.
    logFailure("person ref", cause);
    return undefined;
  }
}

/**
 * Founders, testers or the public, from who the subject is and where their market stands. A
 * dimension on a cost row must never be why a turn failed, so where it cannot be read the row
 * says `tester`, the group every default view counts.
 */
async function populationFor(
  subject: string | undefined,
  market: string,
  channel: string | undefined
): Promise<Population> {
  if (!subject) return "none";
  try {
    const { plane } = await productionComposition.source.effective();
    return populationOf({
      subject,
      standing: ownEntry(plane.markets, market)?.status,
      internal: productionComposition.internalSubjects().hashes,
      channel,
    });
  } catch (cause) {
    logFailure("population", cause);
    return "tester";
  }
}

function scheduledMarket(auth: SessionAuth) {
  const caller = [auth.current, auth.initiator].find(
    (candidate) =>
      candidate?.authenticator !== undefined &&
      scheduledAuthenticators.has(candidate.authenticator)
  );
  if (!caller) return undefined;
  const parsed = legacyAttributesSchema.safeParse(caller.attributes);
  return parsed.success && parsed.data.market ? parsed.data.market : undefined;
}

/**
 * What a session calls itself proves nothing: attributes are whatever started it. A scheduled
 * run is one because the database says this lease is live, and nothing else makes it one.
 */
async function holdsScheduledLease(auth: SessionAuth) {
  const run = scheduledRunIdentity(auth);
  if (run) return isScheduledAgentRunLeaseActive(run.runId, run.leaseToken);
  const report = scheduledReportIdentity(auth);
  return report
    ? isScheduledReportLeaseActive(report.runId, report.leaseToken)
    : false;
}

/** A routine's conversation, where it is one of ours: the older web surface's is not. */
const routineConversationSchema = z.object({
  conversationChannel: channelIdSchema,
  conversationId: z.string().min(1),
});

/**
 * A routine's run, once its lease is known to be live. Its calls carry its own trace, so what it
 * cost adds up (decision WT15), and its person, so each passes their ceiling and lands on their
 * window, near the ceiling on the cheaper route a turn of theirs would take (decision CS3). It
 * stays work the deployment admitted when it was made, so the market's status reads as it did.
 * A run whose schedule names no conversation of ours, on the older web surface, has no one to
 * charge, and runs as it always has.
 */
async function routineRouting(
  auth: SessionAuth,
  market: string
): Promise<TurnRouting> {
  const own = {
    market,
    asDeployment: true,
    traceId: routineTraceOf(auth),
    work: "routine",
  } as const;
  // The worker that started the run says whose conversation it is. An answer to its question
  // arrives under another authenticator, and the run's own stays the initiator.
  const worker = [auth.current, auth.initiator].find(
    (candidate) => candidate?.authenticator === "scheduled-worker"
  );
  const conversation = routineConversationSchema.safeParse(worker?.attributes);
  const person = conversation.success
    ? await routinePerson(conversation.data.conversationId)
    : undefined;
  if (!person) {
    return { ...own, route: "coordinator", population: "none" };
  }
  const who = {
    correlationHash: person.subject,
    personRef: person.personRef,
    population: await populationFor(person.subject, market, person.channel),
  };
  const spend = await productionComposition.meter.spendState(
    market,
    person.subject
  );
  if (spend !== "degrade") return { ...own, ...who, route: "coordinator" };
  const { plane } = await productionComposition.source.effective();
  const config = ownEntry(plane.markets, market)?.spend;
  const degraded = degradedRoute("coordinator", config);
  return { ...own, ...who, route: degraded, toolsRoute: degraded };
}

/**
 * Sessions from the older surfaces carry no market. Outside production they run on the
 * dev market. In production a scheduled run has its market stored with the schedule, and
 * otherwise the verified phone decides, whether on the session itself or on the person
 * who started a worker. With neither there is no market, which fails the turn rather
 * than picking one. These are people like any other: the allowlist and the channel's
 * toggle apply to them too.
 */
async function legacyRouting(auth: SessionAuth): Promise<TurnRouting> {
  const route = "coordinator";
  if (!isProductionEnvironment()) {
    return {
      market: "dev",
      route,
      asDeployment: false,
      traceId: routineTraceOf(auth),
      work: "turn.coordinator",
      population: "none",
    };
  }
  const stored = scheduledMarket(auth);
  if (stored && (await holdsScheduledLease(auth))) {
    return routineRouting(auth, stored);
  }

  const person = [auth.current, auth.initiator]
    .map((candidate) => legacyAttributesSchema.safeParse(candidate?.attributes))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []))
    .find((attributes) => attributes.phoneNumber !== undefined);
  if (person?.phoneNumber) {
    const { plane } = await productionComposition.source.effective();
    const resolved = resolveMarketForPhone(plane, person.phoneNumber);
    if (resolved.outcome === "market") {
      const channel = legacyChannel(person.conversationChannel);
      const correlationHash = subjectHash(
        channel ?? "unknown",
        person.phoneNumber
      );
      return {
        market: resolved.market,
        route,
        channel,
        correlationHash,
        asDeployment: false,
        work: "turn.coordinator",
        population: await populationFor(
          correlationHash,
          resolved.market,
          channel
        ),
        personRef: personRefOf(auth),
      };
    }
  }
  throw new Error("This session has no market it can be served from.");
}

export async function resolveTurnRouting(
  auth: SessionAuth
): Promise<TurnRouting> {
  const routing = await routingOf(auth);
  // Read by the spans of a call already put in its trace (BW21), so each carries it (OV26).
  if (routing.traceId !== undefined) {
    rememberPopulation(routing.traceId, routing.population);
  }
  return routing;
}

async function routingOf(auth: SessionAuth): Promise<TurnRouting> {
  // A worker's own session, or a child of one. What it is doing is on the background route.
  const worker = taskWorkerIdentity(auth);
  if (worker) {
    return {
      market: worker.market,
      route: workerRouteOf(worker.kind),
      toolsRoute: workerRouteOf(worker.kind),
      channel: worker.channel,
      correlationHash: worker.subjectHash,
      traceId: worker.traceId,
      asDeployment: false,
      work: workOfWorkerKind(worker.kind),
      population: await populationFor(
        worker.subjectHash,
        worker.market,
        worker.channel
      ),
      personRef: personRefOf(auth),
    };
  }
  const turn = turnAttributes(auth);
  if (turn) {
    const who = {
      population: await populationFor(
        turn.subjectHash,
        turn.market,
        turn.channel
      ),
      personRef: personRefOf(auth),
    };
    // Nothing starts during a crisis pause. The tools-off route stays tools-off on a re-run. Its
    // calls read as any reply's: no row may say a crisis happened (OV18).
    if (turn.crisis) {
      return {
        market: turn.market,
        route: "reply",
        toolsRoute: "reply",
        channel: turn.channel,
        correlationHash: turn.subjectHash,
        turnKey: turn.turnKey,
        traceId: turn.traceId,
        asDeployment: false,
        work: workOfTurnRoute("reply", false),
        ...who,
      };
    }
    const route = llmRouteForTurn(turn.route);
    if (turn.spend !== "degrade") {
      return {
        market: turn.market,
        route,
        channel: turn.channel,
        correlationHash: turn.subjectHash,
        turnKey: turn.turnKey,
        traceId: turn.traceId,
        asDeployment: false,
        work: workOfTurnRoute(route, false),
        ...who,
      };
    }
    // Near their ceiling, so a cheaper route, and a re-run does not climb back up.
    const { plane } = await productionComposition.source.effective();
    const spend = ownEntry(plane.markets, turn.market)?.spend;
    return {
      market: turn.market,
      route: degradedRoute(route, spend),
      toolsRoute: degradedRoute("coordinator", spend),
      channel: turn.channel,
      correlationHash: turn.subjectHash,
      turnKey: turn.turnKey,
      traceId: turn.traceId,
      asDeployment: false,
      work: workOfTurnRoute(route, true),
      ...who,
    };
  }
  return legacyRouting(auth);
}
