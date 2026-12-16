/**
 * USPS Tracking 3.x: an OAuth client-credentials token (about 8 hours), then one GET per number.
 * Only the tracking number is sent. The test environment (`apis-tem`) is used when
 * `USPS_ENVIRONMENT` is `test`. Off until the founders add the app's keys.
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

const limitMs = 10_000;

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().optional(),
});

const eventSchema = z.object({
  eventType: z.string().optional(),
  eventTimestamp: z.string().optional(),
  eventCity: z.string().optional(),
  eventState: z.string().optional(),
});

const trackingSchema = z.object({
  trackingNumber: z.string().optional(),
  statusCategory: z.string().optional(),
  status: z.string().optional(),
  expectedDeliveryDate: z.string().optional(),
  trackingEvents: z.array(z.unknown()).optional(),
});

/** USPS words to our stages. One it does not know is unknown. */
function uspsStage(words: string | undefined): ParcelStage {
  const text = (words ?? "").toLowerCase();
  if (/return(?:ed)? to sender/u.test(text)) return "returned_to_sender";
  if (/out for delivery/u.test(text)) return "out_for_delivery";
  if (/\bdelivered\b/u.test(text)) return "delivered";
  if (/alert|attempt|notice left|undeliverable|held|exception/u.test(text))
    return "exception";
  if (/pre-shipment|label created|shipping label|awaiting item/u.test(text))
    return "label_created";
  if (
    /transit|accepted|arrived|departed|processed|moving|picked up/u.test(text)
  )
    return "in_transit";
  return "unknown";
}

export function createUspsTrackingPort(deps: AdapterDeps): ParcelsPort {
  const host =
    deps.env.USPS_ENVIRONMENT === "test"
      ? "apis-tem.usps.com"
      : "apis.usps.com";
  let token: { value: string; until: number } | undefined;

  const call = async (url: string, init: RequestInit, signal: AbortSignal) => {
    const response = await deps
      .fetch(url, {
        ...init,
        signal: AbortSignal.any([signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("parcels.unreachable", "USPS did not answer.", {
          retryable: true,
          cause,
        });
      });
    return response;
  };

  async function bearer(signal: AbortSignal) {
    if (token && token.until > deps.now()) return token.value;
    const id = deps.env.USPS_CLIENT_ID;
    const secret = deps.env.USPS_CLIENT_SECRET;
    if (!id || !secret) {
      throw new PortError(
        "parcels.missing_key",
        "USPS_CLIENT_ID and USPS_CLIENT_SECRET are not set.",
        { retryable: true }
      );
    }
    const response = await call(
      `https://${host}/oauth2/v3/token`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          grant_type: "client_credentials",
          client_id: id,
          client_secret: secret,
        }),
      },
      signal
    );
    if (!response.ok) {
      throw new PortError(
        "parcels.auth",
        `USPS refused the token (${String(response.status)}).`,
        { retryable: true }
      );
    }
    const read = tokenSchema.safeParse(await response.json());
    if (!read.success)
      throw new PortError(
        "parcels.unreadable",
        "USPS's token was unreadable.",
        { retryable: true }
      );
    token = {
      value: read.data.access_token,
      until:
        deps.now() + Math.max(60, (read.data.expires_in ?? 3600) - 60) * 1000,
    };
    return token.value;
  }

  return {
    carriers: ["usps"],
    reads: "api",
    async track(query, ctl) {
      if (query.carrier !== "usps") {
        throw new PortError(
          "parcels.wrong_carrier",
          "USPS reads USPS parcels only.",
          { retryable: true }
        );
      }
      const number = encodeURIComponent(query.trackingNumber);
      const response = await call(
        `https://${host}/tracking/v3/tracking/${number}?expand=DETAIL`,
        {
          headers: {
            authorization: `Bearer ${await bearer(ctl.signal)}`,
            accept: "application/json",
          },
        },
        ctl.signal
      );
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      if (response.status === 404) {
        return {
          carrier: "usps",
          trackingNumber: query.trackingNumber,
          stage: "unknown",
          events: [],
          source: "usps-tracking",
        };
      }
      if (!response.ok) {
        throw new PortError(
          "parcels.status",
          `USPS answered ${String(response.status)}.`,
          { retryable: true }
        );
      }
      const read = trackingSchema.safeParse(await response.json());
      if (!read.success)
        throw new PortError(
          "parcels.unreadable",
          "USPS answered something unreadable.",
          { retryable: true }
        );
      const events = newestFirst(
        (read.data.trackingEvents ?? []).flatMap((raw): ParcelEvent[] => {
          const event = eventSchema.safeParse(raw);
          if (!event.success) return [];
          const where = [event.data.eventCity, event.data.eventState]
            .filter(Boolean)
            .join(", ");
          return [
            {
              at: event.data.eventTimestamp,
              stage: uspsStage(event.data.eventType),
              where: where === "" ? undefined : where,
              says: (event.data.eventType ?? "").slice(0, 200),
            },
          ];
        })
      );
      const summary = uspsStage(read.data.statusCategory ?? read.data.status);
      const stage = summary === "unknown" ? stageOf(events) : summary;
      return {
        carrier: "usps",
        trackingNumber: query.trackingNumber,
        stage,
        events,
        estimatedDelivery: read.data.expectedDeliveryDate,
        deliveredAt: stage === "delivered" ? events[0]?.at : undefined,
        source: "usps-tracking",
      };
    },
  };
}
