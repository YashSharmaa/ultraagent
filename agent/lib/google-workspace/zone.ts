/**
 * A calendar write is asked about on the person's own clock, with their zone named (decision RH7):
 * "Okay to add "Lunch with Priya" on Fri 13 Nov, 1:00 pm IST?", for Google and Outlook alike,
 * whatever offset the model wrote the instant in. The question is built where the framework hands
 * over no session, so their zone is read while the call is judged, kept for that one call, and
 * handed to the words as they are built.
 */
import type { SessionContext } from "eve/context";
import type { ApprovalPolicy } from "eve/tools/approval";
import { whenRangeShownIn, whenShownIn } from "@core/safety/when-said";
import type { When } from "@core/safety/when-said";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { zoneFactsOf } from "@db/services/messaging";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { logFailure } from "@agent/lib/messaging/trace";

/** Read when a call is judged, taken when its question is built. A few hundred at most. */
const zoneOfCall = new Map<string, string | undefined>();
const mostKept = 512;
/** The most a question waits for their zone. Without it, the time is shown with its offset. */
const zoneBudgetMs = 1500;

/** Only while one question is being built, which happens in one go. */
let askingIn: string | undefined;

async function theirZone(auth: SessionContext["session"]["auth"]) {
  const turn = turnAttributes(auth);
  if (!turn) return undefined;
  const facts = await Promise.race([
    zoneFactsOf(db, turn.conversationId),
    new Promise<undefined>((resolve) => {
      setTimeout(resolve, zoneBudgetMs);
    }),
  ]).catch((cause: unknown) => {
    logFailure("calendar zone", cause);
    return undefined;
  });
  return facts ? personZone(facts, Date.now()).zone : undefined;
}

/** A time for the question being built: on their clock and named, as `whenShownIn` says it. */
export function shownToThem(when: When) {
  return whenShownIn(when, askingIn);
}

/**
 * An event's start and end for the question being built, on their clock and named: "Fri 27 Nov,
 * 3:00-4:00 pm IST" (SXS2-C2-6), so its length is in the question as well as its start.
 */
export function rangeShownToThem(start: When, end: When | undefined) {
  return whenRangeShownIn(start, end, askingIn);
}

/**
 * The same, read with their zone for words a link says before any question is built (MZ1): what a
 * call waiting for a permission will do once they allow it.
 */
export async function rangeShownIn(
  auth: SessionContext["session"]["auth"],
  start: When,
  end: When | undefined
) {
  return whenRangeShownIn(start, end, await theirZone(auth));
}

interface AskingPolicy<TInput> {
  readonly request: ApprovalPolicy<TInput>;
  /** Its judge as a link's proof (MY9), where the policy has one: carried as it is. */
  readonly probe?: ApprovalPolicy<TInput> | undefined;
  readonly prompt: (call: {
    readonly callId: string;
    readonly input: TInput;
  }) => string;
}

/**
 * The same approval, with their zone read for the call and used for its question. Its probe, the
 * proof a permission link may name the call (MY9), is carried as it is (SXS2-C2-1): no question
 * is built from it, so it needs no zone.
 */
export function askedOnTheirClock<TInput>(
  policy: AskingPolicy<TInput>
): AskingPolicy<TInput> {
  return {
    probe: policy.probe,
    // The decision is the policy's alone; their zone is read only for a question it will ask.
    request: async (call) => {
      const decision = await policy.request(call);
      if (decision !== "user-approval") return decision;
      zoneOfCall.set(call.callId, await theirZone(call.session.auth));
      if (zoneOfCall.size > mostKept) {
        const oldest = zoneOfCall.keys().next().value;
        if (oldest !== undefined) zoneOfCall.delete(oldest);
      }
      return decision;
    },
    prompt: (call) => {
      askingIn = zoneOfCall.get(call.callId);
      try {
        return policy.prompt(call);
      } finally {
        askingIn = undefined;
      }
    },
  };
}
