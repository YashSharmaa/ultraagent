/**
 * DHL Shipment Tracking - Unified: one GET per number with the app's subscription key in
 * `DHL-API-Key`. Only the tracking number is sent. One number per call, as DHL documents.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import { newestFirst, stageOf } from "@core/ports/parcels";
import type {
  ParcelEvent,
  ParcelStage,
  ParcelsPort,
} from "@core/ports/parcels";

const endpoint = "https://api-eu.dhl.com/track/shipments";
const limitMs = 10_000;

const eventSchema = z.object({
  timestamp: z.string().optional(),
  statusCode: z.string().optional(),
  status: z.string().optional(),
  description: z.string().optional(),
  location: z
    .object({
      address: z.object({ addressLocality: z.string().optional() }).optional(),
    })
    .optional(),
});

const responseSchema = z.object({
  shipments: z.array(
    z.object({
      status: eventSchema.optional().catch(undefined),
      estimatedTimeOfDelivery: z.string().optional(),
      events: z.array(eventSchema.nullable().catch(null)).optional(),
    })
  ),
});

/** DHL's unified status codes, and its words where they say more. */
function dhlStage(
  code: string | undefined,
  words: string | undefined
): ParcelStage {
  const text = (words ?? "").toLowerCase();
  if (/returned to (?:the )?(?:sender|shipper)/u.test(text))
    return "returned_to_sender";
  if (/out for delivery|with delivery courier/u.test(text))
    return "out_for_delivery";
  switch (code) {
    case "pre-transit":
      return "label_created";
    case "transit":
      return "in_transit";
    case "delivered":
      return "delivered";
    case "failure":
      return "exception";
    default:
      return "unknown";
  }
}

export function createDhlTrackingPort(deps: AdapterDeps): ParcelsPort {
  return {
    carriers: ["dhl"],
    reads: "api",
    async track(query, ctl) {
      if (query.carrier !== "dhl") {
        throw new PortError(
          "parcels.wrong_carrier",
          "DHL reads DHL parcels only.",
          { retryable: true }
        );
      }
      const key = deps.env.DHL_API_KEY;
      if (!key)
        throw new PortError("parcels.missing_key", "DHL_API_KEY is not set.", {
          retryable: true,
        });
      const url = new URL(endpoint);
      url.searchParams.set("trackingNumber", query.trackingNumber);
      url.searchParams.set("language", "en");
      const response = await deps
        .fetch(url, {
          headers: { "DHL-API-Key": key, accept: "application/json" },
          signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
        })
        .catch((cause: unknown) => {
          throw new PortError("parcels.unreachable", "DHL did not answer.", {
            retryable: true,
            cause,
          });
        });
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      if (response.status === 404) {
        return {
          carrier: "dhl",
          trackingNumber: query.trackingNumber,
          stage: "unknown",
          events: [],
          source: "dhl-tracking",
        };
      }
      if (!response.ok) {
        throw new PortError(
          "parcels.status",
          `DHL answered ${String(response.status)}.`,
          { retryable: true }
        );
      }
      const read = responseSchema.safeParse(await response.json());
      if (!read.success)
        throw new PortError(
          "parcels.unreadable",
          "DHL answered something unreadable.",
          { retryable: true }
        );
      const shipment = read.data.shipments[0];
      const toEvent = (
        event: z.infer<typeof eventSchema> | null | undefined
      ): ParcelEvent[] =>
        event
          ? [
              {
                at: event.timestamp,
                stage: dhlStage(
                  event.statusCode,
                  event.description ?? event.status
                ),
                where: event.location?.address?.addressLocality,
                says: (event.description ?? event.status ?? "").slice(0, 200),
              },
            ]
          : [];
      const events = newestFirst((shipment?.events ?? []).flatMap(toEvent));
      const latest = toEvent(shipment?.status)[0]?.stage ?? "unknown";
      const stage = latest === "unknown" ? stageOf(events) : latest;
      return {
        carrier: "dhl",
        trackingNumber: query.trackingNumber,
        stage,
        events,
        estimatedDelivery: shipment?.estimatedTimeOfDelivery,
        deliveredAt: stage === "delivered" ? events[0]?.at : undefined,
        source: "dhl-tracking",
      };
    },
  };
}
