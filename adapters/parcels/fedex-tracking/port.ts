/**
 * FedEx Basic Integrated Visibility (formerly the Track API): an OAuth client-credentials token,
 * then one POST per number with detailed scans. Only the tracking number is sent. The sandbox is
 * used when `FEDEX_ENVIRONMENT` is `test`.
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

const scanSchema = z.object({
  date: z.string().optional(),
  eventType: z.string().optional(),
  derivedStatusCode: z.string().optional(),
  eventDescription: z.string().optional(),
  scanLocation: z
    .object({
      city: z.string().optional(),
      stateOrProvinceCode: z.string().optional(),
    })
    .optional(),
});

const resultSchema = z.object({
  latestStatusDetail: z
    .object({
      code: z.string().optional(),
      derivedCode: z.string().optional(),
      description: z.string().optional(),
    })
    .optional(),
  scanEvents: z.array(z.unknown()).optional(),
  estimatedDeliveryTimeWindow: z
    .object({ window: z.object({ ends: z.string().optional() }).optional() })
    .optional(),
  dateAndTimes: z
    .array(
      z.object({ type: z.string().optional(), dateTime: z.string().optional() })
    )
    .optional(),
  error: z.object({ code: z.string().optional() }).optional(),
});

const responseSchema = z.object({
  output: z.object({
    completeTrackResults: z.array(
      z.object({ trackResults: z.array(z.unknown()).optional() })
    ),
  }),
});

/** FedEx's status codes to our stages. */
function fedexStage(code: string | undefined): ParcelStage {
  switch (code) {
    case "DL":
      return "delivered";
    case "OD":
      return "out_for_delivery";
    case "IT":
    case "PU":
    case "AR":
    case "DP":
    case "IX":
    case "AF":
      return "in_transit";
    case "OC":
    case "IN":
      return "label_created";
    case "DE":
    case "SE":
    case "CA":
    case "DY":
    case "HL":
      return "exception";
    case "RS":
      return "returned_to_sender";
    default:
      return "unknown";
  }
}

export function createFedexTrackingPort(deps: AdapterDeps): ParcelsPort {
  const host =
    deps.env.FEDEX_ENVIRONMENT === "test"
      ? "apis-sandbox.fedex.com"
      : "apis.fedex.com";
  let token: { value: string; until: number } | undefined;

  const call = (url: string, init: RequestInit, signal: AbortSignal) =>
    deps
      .fetch(url, {
        ...init,
        signal: AbortSignal.any([signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("parcels.unreachable", "FedEx did not answer.", {
          retryable: true,
          cause,
        });
      });

  async function bearer(signal: AbortSignal) {
    if (token && token.until > deps.now()) return token.value;
    const id = deps.env.FEDEX_CLIENT_ID;
    const secret = deps.env.FEDEX_CLIENT_SECRET;
    if (!id || !secret) {
      throw new PortError(
        "parcels.missing_key",
        "FEDEX_CLIENT_ID and FEDEX_CLIENT_SECRET are not set.",
        { retryable: true }
      );
    }
    const form = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: id,
      client_secret: secret,
    });
    const response = await call(
      `https://${host}/oauth/token`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      },
      signal
    );
    if (!response.ok) {
      throw new PortError(
        "parcels.auth",
        `FedEx refused the token (${String(response.status)}).`,
        { retryable: true }
      );
    }
    const read = tokenSchema.safeParse(await response.json());
    if (!read.success)
      throw new PortError(
        "parcels.unreadable",
        "FedEx's token was unreadable.",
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
    carriers: ["fedex"],
    reads: "api",
    async track(query, ctl) {
      if (query.carrier !== "fedex") {
        throw new PortError(
          "parcels.wrong_carrier",
          "FedEx reads FedEx parcels only.",
          { retryable: true }
        );
      }
      const response = await call(
        `https://${host}/track/v1/trackingnumbers`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${await bearer(ctl.signal)}`,
            "content-type": "application/json",
            "x-locale": "en_US",
          },
          body: JSON.stringify({
            includeDetailedScans: true,
            trackingInfo: [
              { trackingNumberInfo: { trackingNumber: query.trackingNumber } },
            ],
          }),
        },
        ctl.signal
      );
      ctl.account?.({ kind: "search", calls: 1, state: "finished" });
      if (!response.ok) {
        throw new PortError(
          "parcels.status",
          `FedEx answered ${String(response.status)}.`,
          { retryable: true }
        );
      }
      const read = responseSchema.safeParse(await response.json());
      const result = resultSchema.safeParse(
        read.success
          ? read.data.output.completeTrackResults[0]?.trackResults?.[0]
          : undefined
      );
      if (!result.success)
        throw new PortError(
          "parcels.unreadable",
          "FedEx answered something unreadable.",
          { retryable: true }
        );
      if (result.data.error?.code !== undefined) {
        return {
          carrier: "fedex",
          trackingNumber: query.trackingNumber,
          stage: "unknown",
          events: [],
          source: "fedex-tracking",
        };
      }
      const events = newestFirst(
        (result.data.scanEvents ?? []).flatMap((raw): ParcelEvent[] => {
          const scan = scanSchema.safeParse(raw);
          if (!scan.success) return [];
          const where = [
            scan.data.scanLocation?.city,
            scan.data.scanLocation?.stateOrProvinceCode,
          ]
            .filter(Boolean)
            .join(", ");
          return [
            {
              at: scan.data.date,
              stage: fedexStage(
                scan.data.derivedStatusCode ?? scan.data.eventType
              ),
              where: where === "" ? undefined : where,
              says: (scan.data.eventDescription ?? "").slice(0, 200),
            },
          ];
        })
      );
      const latest = fedexStage(
        result.data.latestStatusDetail?.derivedCode ??
          result.data.latestStatusDetail?.code
      );
      const stage = latest === "unknown" ? stageOf(events) : latest;
      return {
        carrier: "fedex",
        trackingNumber: query.trackingNumber,
        stage,
        events,
        estimatedDelivery:
          result.data.estimatedDeliveryTimeWindow?.window?.ends ??
          result.data.dateAndTimes?.find(
            (each) => each.type === "ESTIMATED_DELIVERY"
          )?.dateTime,
        deliveredAt: result.data.dateAndTimes?.find(
          (each) => each.type === "ACTUAL_DELIVERY"
        )?.dateTime,
        source: "fedex-tracking",
      };
    },
  };
}
