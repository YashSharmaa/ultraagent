/**
 * The weather, on the coordinator (SXS2-7; the acceptance run of 2026-11-26, scenario 02). The source
 * had served only the fast plain-search path, whose gate a two-part ask fails, so "What's the
 * weather in Bengaluru right now, and should I carry an umbrella this evening?" went to the
 * coordinator, which searched, read a forecast page and said "I couldn't verify live conditions"
 * after 26 seconds. Here it asks the forecast source itself, through the market's own port (the
 * tools table drops it where the market has none): a place's name and their country, and nothing
 * else of the person. Its words are few, since every turn pays for them (see the default below). What comes back is written in code from the source's numbers, the rain line
 * for the rest of today among them, with the place in the words they or the model gave, never the
 * source's: no words of a third party reach the model, so it reads as its own (`reads: "own"`).
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import { weatherFacts, weatherPlaceUnknown } from "@core/ports/weather";
import { forecastRequest, weatherPlaceOf } from "@core/turn/lookup";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { zoneFactsOf } from "@db/services/messaging";
import {
  personalMemoryOff,
  turnAttributes,
} from "@agent/lib/messaging/attributes";
import { marketNow } from "@agent/lib/commerce/buyer";
import { weatherUnitsFor } from "@agent/lib/messaging/lookup";
import { logFailure } from "@agent/lib/messaging/trace";
import { defineDynamic, registeredTool } from "@agent/lib/tools/define";
import { turnStack } from "@agent/lib/turn-stack";
import { areaGuess } from "@agent/lib/memory/kept-area";
import { resolveModeTools } from "@agent/lib/turn-tools";

/** What a model hears for each way there is no answer. It decides what to say. */
const problems = {
  notHere: "This only works in a conversation with the person themselves.",
  nowhere:
    "Which city they are in is unknown. Ask them once with ask_location, which keeps the city they give, then answer for it. Never pick a city for them.",
  unknown:
    "The forecast source knows no place by that name. Ask them once where they mean, or use web_search.",
  failed:
    "The forecast source could not answer just now. Use web_search for it.",
} as const;

/** Where they are, from what their chat holds: their zone's city and their country, or nothing. */
async function whereTheyAre(conversationId: string) {
  const facts = await zoneFactsOf(db, conversationId).catch(() => undefined);
  if (facts === undefined) return { zone: undefined, country: undefined };
  return {
    zone: personZone(facts, Date.now()).zone,
    country: facts.country ?? undefined,
  };
}

const weather = registeredTool("tool/weather", {
  inputSchema: z.object({
    place: z.string().trim().min(1).max(100).optional(),
  }),
  async execute({ place }, context) {
    const turn = turnAttributes(context.session.auth);
    if (turn === undefined) return { found: false, note: problems.notHere };
    const where = await whereTheyAre(turn.conversationId);
    // Their own city where they named none: the city kept as theirs, else the city of their zone
    // as the fast path reads it, never a whole country's zone's (EVA4).
    const named =
      place ??
      (await areaGuess(context.session.auth.current?.principalId)) ??
      weatherPlaceOf("", where.zone);
    if (named === undefined) return { found: false, note: problems.nowhere };
    const { stack, ctl } = await turnStack(context);
    try {
      // The very request the lookup and a read done ahead at triage ask, so this takes what one
      // of them read for this turn (S2).
      const forecast = await stack.weather.forecast(
        forecastRequest(named, where.country),
        ctl(context.abortSignal)
      );
      // In their country's units, turned by code, never by the model (S2, scenario 53).
      return {
        facts: weatherFacts(
          { ...forecast, place: named },
          weatherUnitsFor({
            country: where.country,
            countries: marketNow(turn.market)?.countries,
          })
        ),
      };
    } catch (cause) {
      if (cause instanceof PortError && cause.code === weatherPlaceUnknown) {
        return { found: false, note: problems.unknown };
      }
      logFailure("weather tool", cause);
      return { found: false, note: problems.failed };
    }
  },
});

/**
 * Not on a turn that runs with no personal memory (their age not yet established, or a group): the
 * room such a turn keeps under the compaction line stood at about 35,002 tokens before this tool,
 * against the 35,000 it must keep (decisions XI2, EQ77), and the tool costs about 67. There the fast plain-search
 * path's forecast still answers the weather, the rain line included (SXS2-7).
 */
export default defineDynamic((context) =>
  personalMemoryOff(context.session.auth)
    ? null
    : resolveModeTools(context, { interactive: { weather } })
);
