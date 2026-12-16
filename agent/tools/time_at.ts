import { z } from "zod";
import { timeAt } from "@core/turn/timezone/clock";
import { personZone } from "@core/turn/timezone/person";
import { resolveZoneName } from "@core/turn/timezone/stated";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { db } from "@db";
import { sentAtOfMessage, zoneFactsOf } from "@db/services/messaging";
import { lateReadMs } from "@core/turn/context";
import { registeredTool, toolWords } from "@agent/lib/registry/define";
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";

const timeAtWords = toolWords("tool/time-at");

/** What a model hears for each way there can be no answer. It decides what to say. */
const problems = {
  no_zone:
    "Their time zone is unknown, so there is no time to give. Never give one in UTC. If this really matters, ask once which city they are in.",
  bad_time:
    "That time could not be read. Give it as 20:00 or as 2026-11-05T20:00.",
  bad_zone:
    "That is not a time zone this can read. Use an IANA name such as Asia/Tokyo, or letters such as IST.",
} as const;

/**
 * When their day starts, as their market's quiet hours end (EVA2): what a reminder in so many days,
 * with no clock time of theirs, is set for. Unread, it is nothing, and the day comes from `at`.
 */
async function dayStartsFor(market: string | undefined) {
  if (market === undefined) return undefined;
  const { plane } = await productionComposition.source
    .effective()
    .catch(() => ({ plane: undefined }));
  return plane && ownEntry(plane.markets, market)?.proactive.quietHours.end;
}

/**
 * When the message this turn answers was sent, if that was long enough before now that it was not
 * read as it came (NL4). Unknown, or read on time, it is nothing, and minutes count from now.
 */
async function lateSendOf(conversationId: string, id: bigint, now: number) {
  const sent = await sentAtOfMessage(db, { conversationId, id }).catch(
    () => undefined
  );
  return sent !== undefined && now - sent.getTime() >= lateReadMs
    ? sent.getTime()
    : undefined;
}

/**
 * Every time a person hears, other than now, comes from here. A model working one out from
 * UTC by hand told someone 1:43 pm for what was 1:13 pm, on the first phone test. `in_days` is
 * whole days ahead, never back, and no further than `in_minutes` reaches (694 days) (EVA9).
 */
export default registeredTool("tool/time-at", {
  inputSchema: z.object({
    in_minutes: z
      .number()
      .int()
      .min(-1_000_000)
      .max(1_000_000)
      .optional()
      .describe(timeAtWords.parameter("in_minutes")),
    in_days: z
      .number()
      .int()
      .min(1)
      .max(694)
      .optional()
      .describe(timeAtWords.parameter("in_days")),
    at: z.string().max(40).optional().describe(timeAtWords.parameter("at")),
    at_zone: z
      .string()
      .max(60)
      .optional()
      .describe(timeAtWords.parameter("at_zone")),
    show_in: z
      .string()
      .max(60)
      .optional()
      .describe(timeAtWords.parameter("show_in")),
  }),
  async execute({ in_minutes, in_days, at, at_zone, show_in }, context) {
    const now = Date.now();
    const turn = turnAttributes(context.session.auth);
    const facts = turn ? await zoneFactsOf(db, turn.conversationId) : undefined;
    // "In 10 minutes" in a message that waited hours counts from when they sent it (NL4).
    const sentAt =
      in_minutes !== undefined &&
      in_days === undefined &&
      at === undefined &&
      turn
        ? await lateSendOf(turn.conversationId, turn.inboundId, now)
        : undefined;
    const resolved = (name: string | undefined) =>
      name === undefined
        ? undefined
        : (resolveZoneName(name, facts?.country, now) ?? name);
    const answer = timeAt({
      now: sentAt ?? now,
      zone: facts ? personZone(facts, now).zone : undefined,
      inMinutes: in_minutes,
      inDays: in_days,
      dayStartsAt:
        in_days === undefined ? undefined : await dayStartsFor(turn?.market),
      at,
      atZone: resolved(at_zone),
      showIn: resolved(show_in),
    });
    if ("problem" in answer) {
      return { unavailable: true, message: problems[answer.problem] };
    }
    if (sentAt !== undefined && in_minutes !== undefined) {
      const passed = sentAt + in_minutes * 60_000 <= now;
      return {
        ...answer,
        countedFrom:
          "when they sent their message, which waited before it was read",
        passed,
        note: passed
          ? "That time has passed: it fell due while their message waited to be read. Tell them it was due then and ask what they want now. Never set anything for now on your own."
          : "Counted from when they sent it, as they meant it. Set it at this instant.",
      };
    }
    if (answer.zone === undefined) {
      return {
        ...answer,
        note: "Their time zone is unknown, and this needs none. For a reminder, use this exact instant as a once time, and tell them it is in that many minutes, never a clock time.",
      };
    }
    // The founders' rule (DLN4): a time already past today is tomorrow's, said and not asked.
    return answer.nextDay === true
      ? {
          ...answer,
          note: "That time has already passed today, so this is the same time tomorrow. Use this instant, and say in your reply that it is tomorrow. Never ask which day.",
        }
      : answer;
  },
});
