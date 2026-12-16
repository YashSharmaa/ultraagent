/**
 * Ozonetel's KooKoo, from its developer docs at cpaas.ozonetel.com (read 2026-11-14): outbound
 * calls over plain HTTP GET to `outbound/outbound.php` with `api_key`, `phone_no`,
 * `outbound_version=2`, the call flow inline in `extra_data` as KooKoo XML, and `callback_url`
 * for the final record. The answer is XML, `<status>queued</status><message>UCID</message>`.
 * Live calls are ended through the CallControl `Disconnect` API by UCID, our DID and the leg's
 * number. Media goes over KooKoo's bidirectional WebSocket (`<stream is_sip="true" url=...>`).
 *
 * KooKoo signs no callback, so the callback URL carries a token derived from our secret, and
 * only a request bearing it is read. KooKoo places no outbound call between 9 pm and 9 am India
 * time, caps outbound at 50 a day unless support raises it, and scrubs DND numbers itself.
 * The docs show `http://`; we only ever call it over https, since the key is in the query.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { isE164, xmlText } from "@core/ports/telephony";
import type { ProviderCallStatus } from "@core/ports/telephony";
import {
  checkDisclosure,
  checkTarget,
  missingKey,
  providerFetch,
} from "@core/ports/telephony-markets";
import type {
  MarketConnectTo,
  MarketTelephonyPort,
} from "@core/ports/telephony-markets";

const outboundUrl = "https://in1-cpaas.ozonetel.com/outbound/outbound.php";
const callControl = "https://in-ccaas.ozonetel.com/api/v1/CallControl";
const indiaOffsetMinutes = 330;
const ucidPattern = /^\d{6,24}$/u;
const indianMobile = /^\+91(\d{10})$/u;

/** Telco cause codes KooKoo documents for a call that did not connect. */
function causeStatus(code: string): ProviderCallStatus {
  switch (code) {
    case "16":
      return "completed";
    case "17":
    case "21":
      return "busy";
    case "18":
    case "19":
    case "20":
      return "no_answer";
    default:
      return "failed";
  }
}

const flatJsonSchema = z.record(z.string(), z.union([z.string(), z.number()]));

function same(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** What the callback URL carries: derived, so the secret itself never travels. */
function ozonetelCallbackToken(secret: string) {
  return createHmac("sha256", secret).update("callback").digest("base64url");
}

function national(number: string) {
  const match = indianMobile.exec(number);
  if (match?.[1] === undefined) {
    throw new PortError(
      "telephony.bad_number",
      "Ozonetel's KooKoo calls Indian numbers only."
    );
  }
  return match[1];
}

function config(deps: AdapterDeps) {
  const apiKey = deps.env.OZONETEL_API_KEY?.trim();
  const secret = deps.env.OZONETEL_WEBHOOK_SECRET?.trim();
  const number = deps.env.OZONETEL_PHONE_NUMBER?.trim();
  if (!apiKey || !secret || !number) {
    throw missingKey(
      "OZONETEL_API_KEY, OZONETEL_PHONE_NUMBER and OZONETEL_WEBHOOK_SECRET"
    );
  }
  return {
    apiKey,
    secret,
    number,
    sipNumber: deps.env.OZONETEL_SIP_NUMBER?.trim() ?? "",
  };
}

function ozonetelXml(
  target: MarketConnectTo,
  sipNumber: string,
  maxSeconds: number,
  disclosure?: string
) {
  const say =
    disclosure === undefined
      ? ""
      : `<playtext>${xmlText(disclosure)}</playtext>`;
  let connect: string;
  if (target.kind === "stream") {
    if (!/^\d{3,12}$/u.test(sipNumber)) {
      throw new PortError(
        "telephony.missing_key",
        "OZONETEL_SIP_NUMBER is needed to stream a call.",
        { retryable: true }
      );
    }
    connect = `<stream is_sip="true" url="${xmlText(target.url)}">${sipNumber}</stream>`;
  } else if (target.kind === "number") {
    // KooKoo's own example dials an Indian number as 0 and ten digits.
    connect = `<dial limittime="${String(maxSeconds)}">0${national(target.number)}</dial>`;
  } else {
    throw new PortError(
      "telephony.bad_target",
      "KooKoo takes a stream or a number."
    );
  }
  return `<response>${say}${connect}<hangup/></response>`;
}

function indiaHour(nowMs: number) {
  return new Date(nowMs + indiaOffsetMinutes * 60_000).getUTCHours();
}

function splitCall(providerCallId: string) {
  const [ucid, phone, extra] = providerCallId.split("~");
  if (
    ucid === undefined ||
    phone === undefined ||
    extra !== undefined ||
    !ucidPattern.test(ucid) ||
    !/^\d{10}$/u.test(phone)
  ) {
    throw new PortError("telephony.bad_call", "That is not a KooKoo call.");
  }
  return { ucid, phone };
}

function params(hook: { readonly url: string; readonly rawBody: string }) {
  const out = new URLSearchParams();
  try {
    for (const [key, value] of new URL(hook.url).searchParams)
      out.set(key, value);
  } catch {
    // An unreadable URL carries nothing.
  }
  const body = hook.rawBody.trim();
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

export function createOzonetelTelephony(
  deps: AdapterDeps
): MarketTelephonyPort {
  const port: MarketTelephonyPort = {
    provider: "ozonetel",
    agentLeg: "stream",
    accepts: ["stream", "number"],
    hangUpBy: "api",
    number: deps.env.OZONETEL_PHONE_NUMBER?.trim() ?? "",
    async dial(request, ctl: Ctl) {
      const settings = config(deps);
      if (!isE164(request.to) || !isE164(settings.number)) {
        throw new PortError(
          "telephony.bad_number",
          "Both numbers must be E.164."
        );
      }
      const phone = national(request.to);
      checkTarget(port, request.connectTo);
      const hour = indiaHour(deps.now());
      if (hour < 9 || hour >= 21) {
        throw new PortError(
          "telephony.provider_hours",
          "KooKoo places no outbound call between 9 pm and 9 am India time."
        );
      }
      const disclosure = checkDisclosure(request.disclosure);
      const query = new URLSearchParams({
        api_key: settings.apiKey,
        phone_no: phone,
        outbound_version: "2",
        caller_id: settings.number.replace(/^\+/u, ""),
        extra_data: ozonetelXml(
          request.connectTo,
          settings.sipNumber,
          request.maxSeconds,
          disclosure
        ),
      });
      if (request.statusUrl !== undefined) {
        const callback = new URL(request.statusUrl);
        callback.searchParams.set(
          "token",
          ozonetelCallbackToken(settings.secret)
        );
        query.set("callback_url", callback.toString());
      }
      const response = await providerFetch(
        deps,
        ctl,
        "Ozonetel",
        `${outboundUrl}?${query.toString()}`,
        { method: "GET", headers: { accept: "application/xml" } }
      );
      const text = await response.text();
      const status = /<status>\s*([^<]*?)\s*<\/status>/u.exec(text)?.[1];
      const message = /<message>\s*([^<]*?)\s*<\/message>/u.exec(text)?.[1];
      if (
        status !== "queued" ||
        message === undefined ||
        !ucidPattern.test(message)
      ) {
        throw new PortError(
          "telephony.refused",
          "KooKoo did not queue the call.",
          { retryable: false }
        );
      }
      return { providerCallId: `${message}~${phone}`, status: "queued" };
    },
    async hangUp(providerCallId, ctl) {
      const { ucid, phone } = splitCall(providerCallId);
      const { apiKey, number } = config(deps);
      const query = new URLSearchParams({
        api_key: apiKey,
        ucid,
        phoneno: phone,
        did: number.replace(/^\+/u, ""),
      });
      const response = await providerFetch(
        deps,
        ctl,
        "Ozonetel",
        `${callControl}/Disconnect?${query.toString()}`,
        { method: "GET", headers: { authorization: apiKey } }
      );
      await response.body?.cancel();
    },
    status() {
      // KooKoo's call-data API answers by UCID and date with no documented shape; the
      // callback is the record (decision TLV5).
      return Promise.reject(
        new PortError(
          "telephony.status_by_callback",
          "KooKoo reports a call through its callback."
        )
      );
    },
    verifyWebhook(hook) {
      const secret = deps.env.OZONETEL_WEBHOOK_SECRET?.trim();
      if (!secret) return false;
      let given: string | null;
      try {
        given = new URL(hook.url).searchParams.get("token");
      } catch {
        return false;
      }
      return given !== null && same(given, ozonetelCallbackToken(secret));
    },
    readStatus(hook) {
      const values = params(hook);
      const sid = values.get("sid");
      const phone = values.get("phone_no")?.replace(/\D/gu, "").slice(-10);
      const status = values.get("status");
      if (!sid || !phone || !status) return undefined;
      const providerCallId = `${sid}~${phone}`;
      if (status.toLowerCase() === "answered") {
        return { providerCallId, status: "completed" };
      }
      const code = values.get("telco_code") ?? "";
      return { providerCallId, status: causeStatus(code) };
    },
    answerInbound() {
      // KooKoo hands an inbound call to a WebSocket or a number, not a SIP address, so a call
      // to our number is told so and ended until the stream route is wired (request TL-4).
      return {
        contentType: "application/xml",
        body: `<?xml version="1.0" encoding="UTF-8"?><response><playtext>This number does not take calls yet.</playtext><hangup/></response>`,
      };
    },
  };
  return port;
}
