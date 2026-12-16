/**
 * Bandwidth's Voice API v2, from its Calls reference, BXML reference (`StartStream`,
 * `SpeakSentence`, `Transfer`) and its credentials pages (read 2026-11-14). JSON over HTTPS with
 * an OAuth 2.0 client-credentials token: Bandwidth retires the older API-user login on
 * 2026-12-02, and new integrations use client credentials since 2026-04-01.
 *
 * A dialled call asks our answer URL what to do once it is answered, and the answer is BXML:
 * speak the disclosure, then stream to our WebSocket (8 kHz mu-law, both ways) or transfer to the
 * call agent over SIP or to a number. What that call needs is signed into the answer URL at dial
 * time. Bandwidth signs no callback; it sends the basic-auth username and password we set on the
 * call, and only a callback bearing them is read.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { isE164, xmlText } from "@core/ports/telephony";
import type { ProviderCallStatus } from "@core/ports/telephony";
import {
  checkDisclosure,
  checkTarget,
  decodeLeg,
  encodeLeg,
  missingKey,
  providerFetch,
} from "@core/ports/telephony-markets";
import type {
  MarketConnectTo,
  MarketTelephonyPort,
  SignedLeg,
} from "@core/ports/telephony-markets";

const tokenUrl = "https://api.bandwidth.com/api/v1/oauth2/token";
const voiceHost = "voice.bandwidth.com";
const callId = /^c-[0-9a-f-]{16,80}$/u;
const defaultCallbackUser = "calls";

function causeStatus(cause: string | undefined): ProviderCallStatus {
  switch (cause) {
    case "hangup":
      return "completed";
    case "busy":
    case "rejected":
      return "busy";
    case "timeout":
      return "no_answer";
    case "cancel":
      return "canceled";
    default:
      return "failed";
  }
}

const tokenSchema = z.looseObject({
  access_token: z.string(),
  expires_in: z.number().optional(),
});
const createdSchema = z.looseObject({ callId: z.string() });
const stateSchema = z.looseObject({
  state: z.enum(["initiated", "answered", "disconnected"]),
  disconnectCause: z.string().optional(),
});
const callbackSchema = z.looseObject({
  eventType: z.string(),
  callId: z.string(),
  cause: z.string().optional(),
});

function callbackUser(deps: AdapterDeps) {
  const named = deps.env.BANDWIDTH_CALLBACK_USERNAME?.trim() ?? "";
  return named === "" ? defaultCallbackUser : named;
}

function same(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function config(deps: AdapterDeps) {
  const env = deps.env;
  const accountId = env.BANDWIDTH_ACCOUNT_ID?.trim();
  const clientId = env.BANDWIDTH_CLIENT_ID?.trim();
  const clientSecret = env.BANDWIDTH_CLIENT_SECRET?.trim();
  const applicationId = env.BANDWIDTH_APPLICATION_ID?.trim();
  const answerUrl = env.BANDWIDTH_ANSWER_URL?.trim();
  const callbackPassword = env.BANDWIDTH_CALLBACK_PASSWORD?.trim();
  if (
    !accountId ||
    !clientId ||
    !clientSecret ||
    !applicationId ||
    !answerUrl ||
    !callbackPassword
  ) {
    throw missingKey(
      "BANDWIDTH_ACCOUNT_ID, BANDWIDTH_CLIENT_ID, BANDWIDTH_CLIENT_SECRET, BANDWIDTH_APPLICATION_ID, BANDWIDTH_ANSWER_URL and BANDWIDTH_CALLBACK_PASSWORD"
    );
  }
  if (!answerUrl.startsWith("https://")) {
    throw new PortError(
      "telephony.bad_url",
      "BANDWIDTH_ANSWER_URL must be https."
    );
  }
  return {
    accountId,
    clientId,
    clientSecret,
    applicationId,
    answerUrl,
    callbackUser: callbackUser(deps),
    callbackPassword,
    number: env.BANDWIDTH_PHONE_NUMBER?.trim() ?? "",
  };
}

/** The key the answer URL's leg is signed with, kept apart from the password itself. */
function legKey(callbackPassword: string) {
  return createHmac("sha256", callbackPassword).update("leg").digest();
}

function legMac(callbackPassword: string, encoded: string) {
  return createHmac("sha256", legKey(callbackPassword))
    .update(encoded)
    .digest("base64url");
}

function connectBxml(target: MarketConnectTo, maxSeconds: number) {
  if (target.kind === "sip") {
    return `<Transfer><SipUri>${xmlText(target.uri)}</SipUri></Transfer>`;
  }
  if (target.kind === "number") {
    return `<Transfer><PhoneNumber>${xmlText(target.number)}</PhoneNumber></Transfer>`;
  }
  // The stream runs while the call waits; the pause ends it at the agreed length.
  return `<StartStream destination="${xmlText(target.url)}" mode="bidirectional" tracks="inbound"/><Pause duration="${String(maxSeconds)}"/>`;
}

function bandwidthBxml(leg: SignedLeg) {
  const speak =
    leg.disclosure === undefined
      ? ""
      : `<SpeakSentence>${xmlText(leg.disclosure)}</SpeakSentence>`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${speak}${connectBxml(leg.connectTo, leg.maxSeconds)}</Response>`;
}

export function createBandwidthTelephony(
  deps: AdapterDeps
): MarketTelephonyPort {
  // The token lives on this instance, which the composition root owns.
  let token: { readonly value: string; readonly until: number } | undefined;

  async function accessToken(ctl: Ctl) {
    const now = deps.now();
    if (token !== undefined && token.until > now) return token.value;
    const { clientId, clientSecret } = config(deps);
    const response = await providerFetch(deps, ctl, "Bandwidth", tokenUrl, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
      }).toString(),
    });
    const parsed = tokenSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new PortError("telephony.key_refused", "Bandwidth gave no token.");
    }
    const lifetime = parsed.data.expires_in ?? 300;
    token = {
      value: parsed.data.access_token,
      until: now + Math.max(0, lifetime - 60) * 1000,
    };
    return token.value;
  }

  async function call(
    ctl: Ctl,
    method: string,
    path: string,
    body?: JsonObject
  ) {
    const { accountId } = config(deps);
    const bearer = await accessToken(ctl);
    return providerFetch(
      deps,
      ctl,
      "Bandwidth",
      `https://${voiceHost}/api/v2/accounts/${encodeURIComponent(accountId)}${path}`,
      {
        method,
        headers:
          body === undefined
            ? { authorization: `Bearer ${bearer}` }
            : {
                authorization: `Bearer ${bearer}`,
                "content-type": "application/json",
              },
        body: body === undefined ? undefined : JSON.stringify(body),
      }
    );
  }

  function checkCall(id: string) {
    if (!callId.test(id)) {
      throw new PortError(
        "telephony.bad_call",
        "That is not a Bandwidth call."
      );
    }
  }

  const port: MarketTelephonyPort = {
    provider: "bandwidth",
    agentLeg: "stream",
    accepts: ["stream", "sip", "number"],
    hangUpBy: "api",
    number: deps.env.BANDWIDTH_PHONE_NUMBER?.trim() ?? "",
    async dial(request, ctl) {
      const settings = config(deps);
      if (!isE164(request.to) || !isE164(settings.number)) {
        throw new PortError(
          "telephony.bad_number",
          "Both numbers must be E.164."
        );
      }
      checkTarget(port, request.connectTo);
      const disclosure = checkDisclosure(request.disclosure);
      const encoded = encodeLeg({
        connectTo: request.connectTo,
        maxSeconds: request.maxSeconds,
        disclosure,
      });
      const answerUrl = new URL(settings.answerUrl);
      answerUrl.searchParams.set("leg", encoded);
      answerUrl.searchParams.set(
        "legsig",
        legMac(settings.callbackPassword, encoded)
      );
      const body: JsonObject = {
        from: settings.number,
        to: request.to,
        applicationId: settings.applicationId,
        answerUrl: answerUrl.toString(),
        answerMethod: "POST",
        callTimeout: Math.min(300, Math.max(1, request.ringSeconds)),
        username: settings.callbackUser,
        password: settings.callbackPassword,
      };
      if (request.statusUrl !== undefined) {
        body.disconnectUrl = request.statusUrl;
        body.disconnectMethod = "POST";
      }
      const response = await call(ctl, "POST", "/calls", body);
      const created = createdSchema.safeParse(await response.json());
      if (!created.success) {
        throw new PortError(
          "telephony.unreadable",
          "Bandwidth's answer had no call."
        );
      }
      return { providerCallId: created.data.callId, status: "queued" };
    },
    async hangUp(providerCallId, ctl) {
      checkCall(providerCallId);
      const response = await call(ctl, "POST", `/calls/${providerCallId}`, {
        state: "completed",
      });
      await response.body?.cancel();
    },
    async status(providerCallId, ctl) {
      checkCall(providerCallId);
      const response = await call(ctl, "GET", `/calls/${providerCallId}`);
      const parsed = stateSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new PortError(
          "telephony.unreadable",
          "Bandwidth's answer had no call."
        );
      }
      if (parsed.data.state === "initiated")
        return { providerCallId, status: "ringing" };
      if (parsed.data.state === "answered") {
        return { providerCallId, status: "in_progress" };
      }
      return {
        providerCallId,
        status: causeStatus(parsed.data.disconnectCause),
      };
    },
    verifyWebhook(hook) {
      const password = deps.env.BANDWIDTH_CALLBACK_PASSWORD?.trim();
      const user = callbackUser(deps);
      const header = hook.headers.authorization;
      if (!password || header?.startsWith("Basic ") !== true) return false;
      const expected = Buffer.from(`${user}:${password}`).toString("base64");
      return same(header.slice(6).trim(), expected);
    },
    readStatus(hook) {
      let parsed;
      try {
        parsed = callbackSchema.safeParse(JSON.parse(hook.rawBody));
      } catch {
        return undefined;
      }
      if (!parsed.success) return undefined;
      const { eventType, callId: providerCallId, cause } = parsed.data;
      if (eventType === "initiate")
        return { providerCallId, status: "ringing" };
      if (eventType === "answer")
        return { providerCallId, status: "in_progress" };
      if (eventType === "disconnect") {
        return { providerCallId, status: causeStatus(cause) };
      }
      return undefined;
    },
    answerInbound(target) {
      return {
        contentType: "application/xml",
        body: `<?xml version="1.0" encoding="UTF-8"?><Response><Transfer><SipUri>${xmlText(target.sipUri)}</SipUri></Transfer></Response>`,
      };
    },
    answerOutbound(hook) {
      const password = deps.env.BANDWIDTH_CALLBACK_PASSWORD?.trim();
      if (!password) return undefined;
      let url: URL;
      try {
        url = new URL(hook.url);
      } catch {
        return undefined;
      }
      const encoded = url.searchParams.get("leg");
      const given = url.searchParams.get("legsig");
      if (encoded === null || given === null) return undefined;
      if (!same(legMac(password, encoded), given)) return undefined;
      const leg = decodeLeg(encoded);
      if (leg === undefined) return undefined;
      return { contentType: "application/xml", body: bandwidthBxml(leg) };
    },
  };
  return port;
}
