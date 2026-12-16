/**
 * UPS Track API: an OAuth client-credentials token (Basic auth with the app's id and secret), then
 * one GET per number with a fresh `transId`. Only the tracking number is sent. The customer
 * integration environment (`wwwcie`) is used when `UPS_ENVIRONMENT` is `test`.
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

const activitySchema = z.object({
  date: z.string().optional(),
  time: z.string().optional(),
  status: z
    .object({ type: z.string().optional(), description: z.string().optional() })
    .optional(),
  location: z
    .object({
      address: z
        .object({
          city: z.string().optional(),
          stateProvince: z.string().optional(),
          countryCode: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

const responseSchema = z.object({
  trackResponse: z.object({
    shipment: z.array(
      z.object({
        package: z
          .array(
            z.object({
              deliveryDate: z
                .array(
                  z.object({
                    type: z.string().optional(),
                    date: z.string().optional(),
                  })
                )
                .optional(),
              currentStatus: z
                .object({
                  description: z.string().optional(),
                  code: z.string().optional(),
                })
                .optional(),
              activity: z.array(z.unknown()).optional(),
            })
          )
          .optional(),
      })
    ),
  }),
});

/** A UPS status type and its words to our stages. */
function upsStage(
  type: string | undefined,
  words: string | undefined
): ParcelStage {
  const text = (words ?? "").toLowerCase();
  if (/return(?:ed|ing)? to (?:the )?sender|returned to shipper/u.test(text))
    return "returned_to_sender";
  if (/out for delivery/u.test(text)) return "out_for_delivery";
  switch (type) {
    case "D":
      return "delivered";
    case "X":
      return "exception";
    case "M":
    case "MV":
      return "label_created";
    case "I":
    case "P":
      return "in_transit";
    default:
      return /\bdelivered\b/u.test(text) ? "delivered" : "unknown";
  }
}

/** "20261105" and "083000" to ISO 8601, as UPS gives them, with no zone. */
const isoOf = (date?: string, time?: string) =>
  date && /^\d{8}$/u.test(date)
    ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}${time && /^\d{6}$/u.test(time) ? `T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}` : ""}`
    : undefined;

export function createUpsTrackingPort(deps: AdapterDeps): ParcelsPort {
  const host =
    deps.env.UPS_ENVIRONMENT === "test"
      ? "wwwcie.ups.com"
      : "onlinetools.ups.com";
  let token: { value: string; until: number } | undefined;

  const call = (url: string, init: RequestInit, signal: AbortSignal) =>
    deps
      .fetch(url, {
        ...init,
        signal: AbortSignal.any([signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("parcels.unreachable", "UPS did not answer.", {
          retryable: true,
          cause,
        });
      });

  async function bearer(signal: AbortSignal) {
    if (token && token.until > deps.now()) return token.value;
    const id = deps.env.UPS_CLIENT_ID;
    const secret = deps.env.UPS_CLIENT_SECRET;
    if (!id || !secret) {
      throw new PortError(
        "parcels.missing_key",
        "UPS_CLIENT_ID and UPS_CLIENT_SECRET are not set.",
        { retryable: true }
      );
    }
    const response = await call(
      `https://${host}/security/v1/oauth/token`,
      {
        method: "POST",
        headers: {
          authorization: `Basic ${btoa(`${id}:${secret}`)}`,
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: "grant_type=client_credentials",
      },
      signal
    );
    if (!response.ok) {
      throw new PortError(
        "parcels.auth",
        `UPS refused the token (${String(response.status)}).`,
        { retryable: true }
      );
    }
    const read = tokenSchema.safeParse(await response.json());
    if (!read.success)
      throw new PortError("parcels.unreadable", "UPS's token was unreadable.", {
        retryable: true,
      });
    token = {
      value: read.data.access_token,
      until:
        deps.now() + Math.max(60, (read.data.expires_in ?? 3600) - 60) * 1000,
    };
    return token.value;
  }

  return {
    carriers: ["ups"],
    reads: "api",
    async track(query, ctl) {
      if (query.carrier !== "ups") {
        throw new PortError(
          "parcels.wrong_carrier",
          "UPS reads UPS parcels only.",
          { retryable: true }
        );
      }
      const response = await call(
        `https://${host}/api/track/v1/details/${encodeURIComponent(query.trackingNumber)}?locale=en_US&returnSignature=false`,
        {
          headers: {
            authorization: `Bearer ${await bearer(ctl.signal)}`,
            transId: crypto.randomUUID().replaceAll("-", "").slice(0, 32),
            transactionSrc: "agent",
            accept: "application/json",
          },
        },
        ctl.signal
      );
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      if (response.status === 404) {
        return {
          carrier: "ups",
          trackingNumber: query.trackingNumber,
          stage: "unknown",
          events: [],
          source: "ups-tracking",
        };
      }
      if (!response.ok) {
        throw new PortError(
          "parcels.status",
          `UPS answered ${String(response.status)}.`,
          { retryable: true }
        );
      }
      const read = responseSchema.safeParse(await response.json());
      if (!read.success)
        throw new PortError(
          "parcels.unreadable",
          "UPS answered something unreadable.",
          { retryable: true }
        );
      const found = read.data.trackResponse.shipment[0]?.package?.[0];
      const events = newestFirst(
        (found?.activity ?? []).flatMap((raw): ParcelEvent[] => {
          const activity = activitySchema.safeParse(raw);
          if (!activity.success) return [];
          const address = activity.data.location?.address;
          const where = [address?.city, address?.stateProvince]
            .filter(Boolean)
            .join(", ");
          return [
            {
              at: isoOf(activity.data.date, activity.data.time),
              stage: upsStage(
                activity.data.status?.type,
                activity.data.status?.description
              ),
              where: where === "" ? undefined : where,
              says: (activity.data.status?.description ?? "").slice(0, 200),
            },
          ];
        })
      );
      const stage = stageOf(events);
      const scheduled = found?.deliveryDate?.find(
        (each) => each.type !== "DEL"
      )?.date;
      const delivered = found?.deliveryDate?.find(
        (each) => each.type === "DEL"
      )?.date;
      return {
        carrier: "ups",
        trackingNumber: query.trackingNumber,
        stage,
        events,
        estimatedDelivery: isoOf(scheduled),
        deliveredAt:
          stage === "delivered"
            ? (isoOf(delivered) ?? events[0]?.at)
            : undefined,
        source: "ups-tracking",
      };
    },
  };
}
