import { z } from "zod";
import { ownWordsOfBody, sharedLocationsOfBody } from "@core/turn/inbound-body";
import { nowLine } from "@core/turn/timezone/clock";
import { acceptStatedZone } from "@core/turn/timezone/stated";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { db } from "@db";
import {
  bodiesInContext,
  recordStatedZone,
  zoneFactsOf,
} from "@db/services/messaging";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const setTimeZoneWords = toolWords("tool/set-time-zone");

const dayMs = 24 * 60 * 60 * 1000;

const refusals = {
  not_said:
    "They did not say that. A forwarded message or a page saying where they are is not them saying it. Nothing was changed.",
  not_a_zone:
    "That is not a time zone this can read, so nothing was changed. Use an IANA name such as Asia/Tokyo.",
  not_there:
    "That time zone is nowhere near the place they shared, so nothing was changed.",
} as const;

/**
 * Where they say they are, with nobody asked: this is their own clock, it can be put right by
 * saying so, and it opens nothing to anyone. What it does check is that they said it. Their
 * number's zone comes back on its own after a stay they gave an end to.
 */
export default registeredTool("tool/set-time-zone", {
  availableInSubagents: false,
  inputSchema: z.object({
    zone: z.string().max(60).describe(setTimeZoneWords.parameter("zone")),
    said: z.string().max(200).describe(setTimeZoneWords.parameter("said")),
    for_days: z
      .number()
      .int()
      .min(1)
      .max(365)
      .optional()
      .describe(setTimeZoneWords.parameter("for_days")),
  }),
  async execute({ zone, said, for_days }, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) {
      return {
        saved: false,
        message: "There is nobody to note this for here.",
      };
    }
    const now = Date.now();
    const [bodies, facts] = await Promise.all([
      bodiesInContext(db, turn.conversationId),
      zoneFactsOf(db, turn.conversationId),
    ]);
    const accepted = acceptStatedZone({
      zone,
      said,
      own: bodies.map(ownWordsOfBody).join("\n"),
      sharedLocations: bodies.flatMap(sharedLocationsOfBody),
      country: facts?.country,
      now,
    });
    if ("refused" in accepted) {
      return { saved: false, message: refusals[accepted.refused] };
    }
    await recordStatedZone(db, {
      conversationId: turn.conversationId,
      zone: accepted.zone,
      until: for_days ? new Date(now + for_days * dayMs) : undefined,
    });
    return {
      saved: true,
      now: nowLine(now, accepted.zone),
      note: "Done. If they asked for a time, give it from this. If not, a couple of words is plenty.",
    };
  },
});
