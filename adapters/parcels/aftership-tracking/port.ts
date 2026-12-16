/**
 * AfterShip Tracking 2025-07: one key, every courier here, including the three whose own APIs read
 * only a contract shipper's parcels (Australia Post, Delhivery, Blue Dart). A tracking is created
 * with the number and the courier's slug, or found again when it already exists, and read. Once a
 * parcel is delivered or back with the sender the tracking is deleted, so AfterShip keeps it no
 * longer than it is needed. Only the tracking number and the slug are sent.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import { courierIds, newestFirst, stageOf } from "@core/ports/parcels";
import type {
  CourierId,
  ParcelEvent,
  ParcelStage,
  ParcelsPort,
} from "@core/ports/parcels";

const base = "https://api.aftership.com/tracking/2025-07";
const limitMs = 10_000;

const slugOf: Readonly<Record<CourierId, string>> = {
  usps: "usps",
  ups: "ups",
  fedex: "fedex",
  dhl: "dhl",
  auspost: "australia-post",
  delhivery: "delhivery",
  bluedart: "bluedart",
};

const checkpointSchema = z.object({
  checkpoint_time: z.string().optional(),
  tag: z.string().optional(),
  message: z.string().optional(),
  city: z.string().nullish(),
  location: z.string().nullish(),
});

const trackingSchema = z.object({
  id: z.string(),
  tag: z.string().optional(),
  checkpoints: z.array(z.unknown()).optional(),
  courier_estimated_delivery_date: z
    .object({ estimated_delivery_date: z.string().nullish() })
    .nullish(),
  shipment_delivery_date: z.string().nullish(),
});

const oneSchema = z.object({ data: trackingSchema });
const listSchema = z.object({
  data: z.object({ trackings: z.array(trackingSchema) }),
});

/** AfterShip's tags to our stages. */
function aftershipStage(tag: string | undefined): ParcelStage {
  switch (tag) {
    case "InfoReceived":
    case "Pending":
      return "label_created";
    case "InTransit":
    case "AvailableForPickup":
      return "in_transit";
    case "OutForDelivery":
      return "out_for_delivery";
    case "Delivered":
      return "delivered";
    case "AttemptFail":
    case "Exception":
    case "Expired":
      return "exception";
    default:
      return "unknown";
  }
}

export function createAftershipTrackingPort(deps: AdapterDeps): ParcelsPort {
  const call = async (path: string, init: RequestInit, signal: AbortSignal) => {
    const key = deps.env.AFTERSHIP_API_KEY;
    if (!key)
      throw new PortError(
        "parcels.missing_key",
        "AFTERSHIP_API_KEY is not set.",
        { retryable: true }
      );
    return deps
      .fetch(`${base}${path}`, {
        ...init,
        headers: {
          "as-api-key": key,
          "content-type": "application/json",
          accept: "application/json",
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "parcels.unreachable",
          "AfterShip did not answer.",
          { retryable: true, cause }
        );
      });
  };

  return {
    carriers: courierIds,
    reads: "api",
    async track(query, ctl) {
      const slug = slugOf[query.carrier];
      const created = await call(
        "/trackings",
        {
          method: "POST",
          body: JSON.stringify({ tracking_number: query.trackingNumber, slug }),
        },
        ctl.signal
      );
      let tracking: z.infer<typeof trackingSchema> | undefined;
      if (created.ok) {
        tracking = oneSchema.safeParse(await created.json()).data?.data;
      } else if (created.status === 409 || created.status === 400) {
        // Already tracked: find it by its number and slug.
        const params = new URLSearchParams({
          tracking_numbers: query.trackingNumber,
          slug,
        });
        const found = await call(
          `/trackings?${params.toString()}`,
          { method: "GET" },
          ctl.signal
        );
        if (!found.ok) {
          throw new PortError(
            "parcels.status",
            `AfterShip answered ${String(found.status)}.`,
            { retryable: true }
          );
        }
        tracking = listSchema.safeParse(await found.json()).data?.data
          .trackings[0];
      } else {
        throw new PortError(
          "parcels.status",
          `AfterShip answered ${String(created.status)}.`,
          { retryable: true }
        );
      }
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      if (!tracking)
        throw new PortError(
          "parcels.unreadable",
          "AfterShip answered something unreadable.",
          { retryable: true }
        );
      const events = newestFirst(
        (tracking.checkpoints ?? []).flatMap((raw): ParcelEvent[] => {
          const point = checkpointSchema.safeParse(raw);
          if (!point.success) return [];
          return [
            {
              at: point.data.checkpoint_time,
              stage: aftershipStage(point.data.tag),
              where: point.data.city ?? point.data.location ?? undefined,
              says: (point.data.message ?? "").slice(0, 200),
            },
          ];
        })
      );
      const tagged = aftershipStage(tracking.tag);
      const stage = tagged === "unknown" ? stageOf(events) : tagged;
      if (stage === "delivered" || stage === "returned_to_sender") {
        // Kept no longer than needed. A failed delete is retried on the next reading, never fatal.
        await call(
          `/trackings/${encodeURIComponent(tracking.id)}`,
          { method: "DELETE" },
          ctl.signal
        ).catch(() => undefined);
      }
      return {
        carrier: query.carrier,
        trackingNumber: query.trackingNumber,
        stage,
        events,
        estimatedDelivery:
          tracking.courier_estimated_delivery_date?.estimated_delivery_date ??
          undefined,
        deliveredAt: tracking.shipment_delivery_date ?? undefined,
        source: "aftership-tracking",
      };
    },
  };
}
