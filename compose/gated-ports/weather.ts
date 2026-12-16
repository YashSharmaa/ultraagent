import { PortError } from "@core/ports/common";
import type { Weather, WeatherPort } from "@core/ports/weather";
import { forecastKey } from "@core/research/cache";
import { readAheadAt, readAheadRefused } from "@core/speed/speculation/kinds";
import type { PortGate } from "../gate";
import { countSkipped, countThrough, readThrough } from "../research";
import type { ResearchShared } from "../research";

/**
 * The forecast source (F16, KH6). A forecast is a read, and the chain runs it on the first adapter
 * the market may use; with no key set, nothing answers, and the lookup goes on from search.
 *
 * Where the market's `speculation` is on (acceptance round 2, step S2), a place's forecast is
 * kept a short while for any turn of the person's, as a search is, and a forecast read ahead of
 * them at triage is kept with its mark for the first of their calls that asks the same thing. A
 * forecast carries no one's words, only a vendor's numbers that code writes out, so nothing about
 * it is written down when it is read ahead, and its gate's row is the speculation's own.
 */
export function gatedWeatherPort(
  gate: PortGate,
  research?: ResearchShared
): WeatherPort {
  return {
    forecast: async (query, ctl) => {
      const subject = ctl.correlationHash;
      const ahead = readAheadAt(ctl.trace, "weather", "forecast");
      if (ahead.is === "refused") {
        throw new PortError(readAheadRefused, "This read ahead may not run.");
      }
      const held =
        research !== undefined &&
        subject !== undefined &&
        (await gate.featureOn("speculation"))
          ? { research, subject }
          : undefined;
      if (ahead.is === "ahead" && held === undefined) {
        throw new PortError(readAheadRefused, "Reading ahead is off here.");
      }
      return gate.call(
        "weather",
        // The one method a read ahead of the weather may run, as the gate checks it (SXS2-S1-6).
        { readAheadMethod: "forecast" },
        ctl,
        async (port, adapter, watched) => {
          if (held === undefined) return port.forecast(query, watched);
          const key = forecastKey(query, {
            market: ctl.market,
            adapter,
            subject: held.subject,
          });
          const mark =
            ahead.is === "ahead"
              ? { kind: ahead.kind, trigger: ahead.trigger, market: ctl.market }
              : undefined;
          const through = await readThrough<Weather>(
            held.research.forecasts,
            { key, ahead: key, subject: held.subject },
            held.research.now,
            () => port.forecast(query, watched),
            { ahead: mark, signal: watched.signal }
          );
          if (mark === undefined) {
            countThrough(held.research, "forecast", ctl.market, through);
          } else {
            countSkipped(held.research, mark, through);
          }
          return through.value;
        }
      );
    },
  };
}
