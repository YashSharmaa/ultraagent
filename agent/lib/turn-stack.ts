/**
 * How a tool reaches the world: through the gated stack of the market this turn
 * belongs to. A kill or a stricter policy applies to the next call, and nothing a tool
 * does can reach an adapter the market may not use.
 */
import type { SessionContext } from "eve/context";
import { productionComposition } from "@compose/production";
import type { PortId } from "@core/control-plane/types";
import {
  ApprovalRequiredError,
  PortDeniedError,
  PortError,
} from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { toolSpanId } from "./messaging/trace";
import { servesWith } from "./person-stack";
import { resolveTurnRouting } from "./turn-routing";

type TurnContext = Pick<SessionContext, "session"> & {
  /** A tool's own call, on a tool's context. */
  readonly callId?: string;
};

export async function turnStack(context: TurnContext) {
  const routing = await resolveTurnRouting(context.session.auth);
  const stack = productionComposition.stackFor(routing.market, {
    asDeployment: routing.asDeployment,
  });
  const ctl = (signal?: AbortSignal): Ctl => ({
    market: routing.market,
    signal: signal ?? new AbortController().signal,
    correlationHash: routing.correlationHash,
    // A person's own chat turn, which alone carries a turn's key: a job, a routine and a legacy
    // surface carry none (`resolveTurnRouting`). Its reads go ahead of background work (LQC7).
    personWaiting: routing.turnKey === undefined ? undefined : true,
    // Whatever a tool calls hangs off that tool's span, with the same id on either side.
    trace: routing.traceId
      ? {
          traceId: routing.traceId,
          turnKey: routing.turnKey,
          toolCallId: context.callId,
          parentSpanId: context.callId ? toolSpanId(context.callId) : undefined,
        }
      : undefined,
  });
  return { routing, stack, ctl };
}

/**
 * A person's own turn's stack for a tool of the agent protocols: the turn's own stack and `ctl`
 * (`turnStack`, its trace and span included), with `serves` asking the gate as them, and nothing
 * where the turn carries no subject or runs as the deployment, so the tool refuses rather than ask
 * the gate as nobody (AGB-gate-5; `personStack` is the same where no turn of theirs runs).
 */
export async function personsTurnStack(context: TurnContext) {
  const turn = await turnStack(context);
  const subject = turn.routing.correlationHash;
  if (subject === undefined || subject.trim() === "") return undefined;
  if (turn.routing.asDeployment) return undefined;
  const ctl = (signal: AbortSignal) => turn.ctl(signal);
  return { ...turn, ctl, serves: servesWith(turn.stack, ctl) };
}

/** Said to the model when a tool it holds cannot run here. No vendor names, no codes. */
class UnavailableHereError extends Error {
  constructor(what: string) {
    super(`${what} is not available where this person is right now.`);
    this.name = "UnavailableHereError";
  }
}

/** Throws unless this market has something that can serve the port. */
export async function requirePort(
  context: TurnContext,
  port: PortId,
  what: string
) {
  const { stack, ctl } = await turnStack(context);
  if (!(await stack.available(port, ctl()))) {
    throw new UnavailableHereError(what);
  }
}

/** The gate said no, as against something going wrong once it had said yes. */
function isRefusal(cause: unknown) {
  return (
    cause instanceof PortDeniedError ||
    cause instanceof ApprovalRequiredError ||
    (cause instanceof PortError && cause.code === "spend.ceiling")
  );
}

/**
 * Work on a vendor's own client, for a tool whose adapter is not built yet. It is asked again
 * on every call, so a kill or a ceiling reaches a worker already running, and it leaves a span
 * and a cost row like anything that goes through a port.
 */
export async function throughOwnClient<T>(
  context: TurnContext,
  target: {
    readonly port: PortId;
    readonly adapter: string;
    readonly what: string;
  },
  work: () => Promise<T>
) {
  const { stack, ctl } = await turnStack(context);
  try {
    return await stack.throughOwnClient(
      target.port,
      target.adapter,
      ctl(),
      work
    );
  } catch (cause) {
    if (isRefusal(cause)) throw new UnavailableHereError(target.what);
    throw cause;
  }
}

/** Throws unless a market's feature toggle is on. */
export async function requireFeature(
  context: TurnContext,
  feature: string,
  what: string
) {
  const { stack, ctl } = await turnStack(context);
  const decision = await stack.authorize({ features: [feature] }, ctl());
  if (decision.outcome !== "allow") throw new UnavailableHereError(what);
}
