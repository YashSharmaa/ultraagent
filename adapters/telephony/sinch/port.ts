/**
 * Sinch's Voice API, from its Callouts, Calls, Conferences and callback references and its
 * signed-request page (read 2026-11-14). JSON over HTTPS, every request signed:
 * `Authorization: Application <key>:<base64 HMAC-SHA256>` with the base64-decoded application
 * secret over the method, the body's Content-MD5, the content type, `x-timestamp:<UTC ISO>` and
 * the path, one per line. Callbacks are signed the same way.
 *
 * A call is two conference callouts into one fresh conference: the call agent's leg first (SIP,
 * or a number), then the called party, who hears the disclosure as the conference greeting
 * before joining. The conference id rides in `custom`, which every callback carries back, so the
 * call is `<callee call id>~<conference id>` and hanging up kicks everyone from the conference.
 */
import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { isE164 } from "@core/ports/telephony";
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

/** Sinch's documented calling hosts: global, then each region. */
const hosts: ReadonlySet<string> = new Set([
  "calling.api.sinch.com",
  "calling-use1.api.sinch.com",
  "calling-euc1.api.sinch.com",
  "calling-sae1.api.sinch.com",
  "calling-apse1.api.sinch.com",
  "calling-apse2.api.sinch.com",
]);
const contentType = "application/json; charset=UTF-8";
const skewMs = 10 * 60 * 1000;
const callPart = /^[0-9a-zA-Z-]{8,64}$/u;

function finalStatus(result: string): ProviderCallStatus {
  switch (result) {
    case "ANSWERED":
      return "completed";
    case "BUSY":
      return "busy";
    case "NOANSWER":
      return "no_answer";
    default:
      return "failed";
  }
}

const calloutSchema = z.looseObject({ callId: z.string().regex(callPart) });
const callResultSchema = z.looseObject({
  status: z.enum(["ONGOING", "FINAL"]),
  result: z.string(),
});
const callbackSchema = z.looseObject({
  event: z.string(),
  callid: z.string(),
  custom: z.string(),
  result: z.string().optional(),
});

/** The string Sinch signs, and the signature, for a request or a callback. */
export function sinchSignature(input: {
  readonly secretBase64: string;
  readonly method: string;
  readonly body: string;
  readonly contentType: string;
  readonly timestamp: string;
  readonly path: string;
}) {
  const md5 =
    input.body === ""
      ? ""
      : createHash("md5").update(input.body, "utf8").digest("base64");
  const toSign = [
    input.method.toUpperCase(),
    md5,
    input.body === "" ? "" : input.contentType,
    `x-timestamp:${input.timestamp}`,
    input.path,
  ].join("\n");
  return createHmac("sha256", Buffer.from(input.secretBase64, "base64"))
    .update(toSign, "utf8")
    .digest("base64");
}

function same(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function config(deps: AdapterDeps) {
  const key = deps.env.SINCH_APPLICATION_KEY?.trim();
  const secret = deps.env.SINCH_APPLICATION_SECRET?.trim();
  if (!key || !secret) {
    throw missingKey("SINCH_APPLICATION_KEY and SINCH_APPLICATION_SECRET");
  }
  const named = deps.env.SINCH_VOICE_HOST?.trim() ?? "";
  const host = named === "" ? "calling.api.sinch.com" : named;
  if (!hosts.has(host)) {
    throw new PortError(
      "telephony.bad_host",
      "SINCH_VOICE_HOST is not one of Sinch's documented calling hosts."
    );
  }
  return {
    key,
    secret,
    host,
    number: deps.env.SINCH_PHONE_NUMBER?.trim() ?? "",
  };
}

function destination(target: MarketConnectTo): JsonObject {
  if (target.kind === "sip") {
    return { type: "sip", endpoint: target.uri.replace(/^sips?:/u, "") };
  }
  if (target.kind === "number")
    return { type: "number", endpoint: target.number };
  throw new PortError("telephony.bad_target", "Sinch takes SIP or a number.");
}

function splitCall(providerCallId: string) {
  const [callId, conferenceId, extra] = providerCallId.split("~");
  if (
    callId === undefined ||
    conferenceId === undefined ||
    extra !== undefined ||
    !callPart.test(callId) ||
    !callPart.test(conferenceId)
  ) {
    throw new PortError("telephony.bad_call", "That is not a Sinch call.");
  }
  return { callId, conferenceId };
}

export function createSinchTelephony(deps: AdapterDeps): MarketTelephonyPort {
  async function call(
    ctl: Ctl,
    method: string,
    path: string,
    body?: JsonObject
  ) {
    const { key, secret, host } = config(deps);
    const text = body === undefined ? "" : JSON.stringify(body);
    const timestamp = new Date(deps.now()).toISOString();
    const signature = sinchSignature({
      secretBase64: secret,
      method,
      body: text,
      contentType,
      timestamp,
      path,
    });
    return providerFetch(deps, ctl, "Sinch", `https://${host}${path}`, {
      method,
      headers:
        text === ""
          ? {
              authorization: `Application ${key}:${signature}`,
              "x-timestamp": timestamp,
            }
          : {
              authorization: `Application ${key}:${signature}`,
              "x-timestamp": timestamp,
              "content-type": contentType,
            },
      body: text === "" ? undefined : text,
    });
  }

  async function callout(ctl: Ctl, conferenceCallout: JsonObject) {
    const response = await call(ctl, "POST", "/calling/v1/callouts", {
      method: "conferenceCallout",
      conferenceCallout,
    });
    const parsed = calloutSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new PortError(
        "telephony.unreadable",
        "Sinch's answer had no call."
      );
    }
    return parsed.data.callId;
  }

  const port: MarketTelephonyPort = {
    provider: "sinch",
    agentLeg: "sip_trunk",
    accepts: ["sip", "number"],
    hangUpBy: "api",
    number: deps.env.SINCH_PHONE_NUMBER?.trim() ?? "",
    async dial(request, ctl) {
      const { number: from } = config(deps);
      if (!isE164(request.to) || !isE164(from)) {
        throw new PortError(
          "telephony.bad_number",
          "Both numbers must be E.164."
        );
      }
      checkTarget(port, request.connectTo);
      const disclosure = checkDisclosure(request.disclosure);
      const conferenceId = randomUUID();
      const shared = {
        cli: from,
        conferenceId,
        maxDuration: request.maxSeconds,
        enableAce: false,
        enableDice: true,
        custom: conferenceId,
      };
      await callout(ctl, {
        ...shared,
        destination: destination(request.connectTo),
        mohClass: "ring",
      });
      const calleeLeg: JsonObject = {
        ...shared,
        destination: { type: "number", endpoint: request.to },
      };
      if (disclosure !== undefined) calleeLeg.greeting = disclosure;
      try {
        const callId = await callout(ctl, calleeLeg);
        return {
          providerCallId: `${callId}~${conferenceId}`,
          status: "queued",
        };
      } catch (error) {
        // The agent's leg is already ringing: end it rather than leave it alone in a room.
        const kicked = await call(
          ctl,
          "DELETE",
          `/calling/v1/conferences/id/${conferenceId}`
        ).catch(() => undefined);
        await kicked?.body?.cancel();
        throw error;
      }
    },
    async hangUp(providerCallId, ctl) {
      const { conferenceId } = splitCall(providerCallId);
      const response = await call(
        ctl,
        "DELETE",
        `/calling/v1/conferences/id/${conferenceId}`
      );
      await response.body?.cancel();
    },
    async status(providerCallId, ctl) {
      const { callId } = splitCall(providerCallId);
      const response = await call(ctl, "GET", `/calling/v1/calls/id/${callId}`);
      const parsed = callResultSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new PortError(
          "telephony.unreadable",
          "Sinch's answer had no call."
        );
      }
      if (parsed.data.status === "FINAL") {
        return { providerCallId, status: finalStatus(parsed.data.result) };
      }
      return {
        providerCallId,
        status: parsed.data.result === "ANSWERED" ? "in_progress" : "ringing",
      };
    },
    verifyWebhook(hook, nowMs) {
      const key = deps.env.SINCH_APPLICATION_KEY?.trim();
      const secret = deps.env.SINCH_APPLICATION_SECRET?.trim();
      const header = hook.headers.authorization;
      const timestamp = hook.headers["x-timestamp"];
      if (!key || !secret || header === undefined || timestamp === undefined) {
        return false;
      }
      const match = /^application ([^:\s]+):(\S+)$/iu.exec(header.trim());
      if (match?.[1] === undefined || match[2] === undefined) return false;
      if (!same(match[1], key)) return false;
      const sent = Date.parse(timestamp);
      if (Number.isNaN(sent) || Math.abs(nowMs - sent) > skewMs) return false;
      let path: string;
      try {
        path = new URL(hook.url).pathname;
      } catch {
        return false;
      }
      const expected = sinchSignature({
        secretBase64: secret,
        method: hook.method,
        body: hook.rawBody,
        contentType: hook.headers["content-type"] ?? "",
        timestamp,
        path,
      });
      return same(expected, match[2]);
    },
    readStatus(hook) {
      let parsed;
      try {
        parsed = callbackSchema.safeParse(JSON.parse(hook.rawBody));
      } catch {
        return undefined;
      }
      if (!parsed.success) return undefined;
      const { event, callid, custom, result } = parsed.data;
      const providerCallId = `${callid}~${custom}`;
      if (event === "ace") return { providerCallId, status: "in_progress" };
      if (event === "dice" && result !== undefined) {
        return { providerCallId, status: finalStatus(result) };
      }
      return undefined;
    },
    answerInbound(target) {
      return {
        contentType: "application/json",
        body: JSON.stringify({
          instructions: [],
          action: {
            name: "connectSip",
            destination: destination({ kind: "sip", uri: target.sipUri }),
          },
        }),
      };
    },
  };
  return port;
}
