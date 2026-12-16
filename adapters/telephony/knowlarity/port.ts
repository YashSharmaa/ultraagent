/**
 * Knowlarity's click-to-call, from the `makecall` request its partners document (Gupshup's
 * Knowlarity guide, read 2026-11-14; Knowlarity's own reference at developer.knowlarity.com
 * renders no text without an account): `POST kpi.knowlarity.com/Basic/v1/account/call/makecall`
 * with `x-api-key` (the application key) and `authorization` (the SR API key), and a body naming
 * our Knowlarity number (`k_number`), the first leg (`agent_number`) and the second
 * (`customer_number`). The answer is `{"success":{"status":"success","call_id":"<uuid>"}}`.
 *
 * Knowlarity rings the first leg, then bridges the second, so the call agent's own number is the
 * first leg and the call agent says the disclosure as the called party picks up. Knowlarity
 * documents no hang-up and no call lookup in public: the call ends when the call agent's leg
 * hangs up, and its record arrives on the webhook set in Knowlarity's dashboard, whose URL
 * carries our token.
 */
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import { isE164 } from "@core/ports/telephony";
import type { ProviderCallStatus } from "@core/ports/telephony";
import {
  checkDisclosure,
  checkTarget,
  missingKey,
  providerFetch,
} from "@core/ports/telephony-markets";
import type { MarketTelephonyPort } from "@core/ports/telephony-markets";

const makeCallUrl = "https://kpi.knowlarity.com/Basic/v1/account/call/makecall";

/** Words Knowlarity's call records use for how a call ended, read loosely (decision TLV6). */
const statusWords: readonly (readonly [RegExp, ProviderCallStatus])[] = [
  [/^(connected|answered|completed|success)$/iu, "completed"],
  [/busy/iu, "busy"],
  [/(no.?answer|missed|not.?answered|unanswered)/iu, "no_answer"],
  [/(cancel)/iu, "canceled"],
  [/(ringing)/iu, "ringing"],
  [/(in.?progress|ongoing)/iu, "in_progress"],
];

const flatJsonSchema = z.record(z.string(), z.union([z.string(), z.number()]));
const placedSchema = z.looseObject({
  success: z.looseObject({
    status: z.literal("success"),
    call_id: z.string().regex(/^[0-9a-zA-Z-]{8,64}$/u),
  }),
});

function same(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function config(deps: AdapterDeps) {
  const apiKey = deps.env.KNOWLARITY_API_KEY?.trim();
  const srKey = deps.env.KNOWLARITY_SR_API_KEY?.trim();
  const number = deps.env.KNOWLARITY_PHONE_NUMBER?.trim();
  if (!apiKey || !srKey || !number) {
    throw missingKey(
      "KNOWLARITY_API_KEY, KNOWLARITY_SR_API_KEY and KNOWLARITY_PHONE_NUMBER"
    );
  }
  return { apiKey, srKey, number };
}

function fields(rawBody: string, url: string) {
  const out = new Map<string, string>();
  try {
    for (const [key, value] of new URL(url).searchParams) out.set(key, value);
  } catch {
    // An unreadable URL carries nothing.
  }
  const body = rawBody.trim();
  if (body.startsWith("{")) {
    let parsed;
    try {
      parsed = flatJsonSchema.safeParse(JSON.parse(body)).data;
    } catch {
      parsed = undefined;
    }
    for (const [key, value] of Object.entries(parsed ?? {})) {
      out.set(key, String(value));
    }
  } else {
    for (const [key, value] of new URLSearchParams(body)) out.set(key, value);
  }
  return out;
}

export function createKnowlarityTelephony(
  deps: AdapterDeps
): MarketTelephonyPort {
  const port: MarketTelephonyPort = {
    provider: "knowlarity",
    agentLeg: "number_bridge",
    accepts: ["number"],
    hangUpBy: "agent_leg",
    number: deps.env.KNOWLARITY_PHONE_NUMBER?.trim() ?? "",
    async dial(request, ctl) {
      const { apiKey, srKey, number } = config(deps);
      if (!isE164(request.to) || !isE164(number)) {
        throw new PortError(
          "telephony.bad_number",
          "Both numbers must be E.164."
        );
      }
      checkTarget(port, request.connectTo);
      if (
        request.connectTo.kind !== "number" ||
        !isE164(request.connectTo.number)
      ) {
        throw new PortError(
          "telephony.bad_target",
          "Knowlarity bridges the call agent's own E.164 number."
        );
      }
      // Knowlarity cannot speak before bridging: the call agent's opening is the disclosure.
      checkDisclosure(request.disclosure);
      const response = await providerFetch(
        deps,
        ctl,
        "Knowlarity",
        makeCallUrl,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "x-api-key": apiKey,
            authorization: srKey,
          },
          body: JSON.stringify({
            k_number: number,
            agent_number: request.connectTo.number,
            customer_number: request.to,
            caller_id: number,
          }),
        }
      );
      const placed = placedSchema.safeParse(await response.json());
      if (!placed.success) {
        throw new PortError(
          "telephony.refused",
          "Knowlarity did not place the call."
        );
      }
      return { providerCallId: placed.data.success.call_id, status: "queued" };
    },
    hangUp() {
      return Promise.reject(
        new PortError(
          "telephony.hangup_by_agent_leg",
          "Knowlarity ends the call when the call agent's leg hangs up."
        )
      );
    },
    status() {
      return Promise.reject(
        new PortError(
          "telephony.status_by_callback",
          "Knowlarity reports a call through its webhook."
        )
      );
    },
    verifyWebhook(hook) {
      const token = deps.env.KNOWLARITY_WEBHOOK_TOKEN?.trim();
      if (!token) return false;
      try {
        const given = new URL(hook.url).searchParams.get("token");
        return given !== null && same(given, token);
      } catch {
        return false;
      }
    },
    readStatus(hook) {
      const values = fields(hook.rawBody, hook.url);
      const id = values.get("call_id") ?? values.get("uuid");
      const word = values.get("call_status") ?? values.get("status");
      if (!id || !word) return undefined;
      const match = statusWords.find(([pattern]) => pattern.test(word.trim()));
      return { providerCallId: id, status: match?.[1] ?? "failed" };
    },
    answerInbound() {
      // Knowlarity routes a call to our number through the IVR set in its dashboard.
      return {
        contentType: "text/plain",
        body: "Knowlarity routes inbound calls in its own dashboard.",
      };
    },
  };
  return port;
}
