/**
 * Twilio's Programmable Voice, from its Call resource and webhook security pages (2026-11-14).
 * Form-encoded, basic auth with the account SID and auth token, a call's SID in `CA…`, and every
 * webhook signed in `X-Twilio-Signature`: HMAC-SHA1 with the auth token over the full URL followed
 * by each POST parameter's name and value, sorted by name, in base64.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { isE164, xmlText } from "@core/ports/telephony";
import type {
  ProviderCall,
  ProviderCallStatus,
  TelephonyPort,
} from "@core/ports/telephony";

const host = "api.twilio.com";
const statusMap: ReadonlyMap<string, ProviderCallStatus> = new Map([
  ["queued", "queued"],
  ["initiated", "queued"],
  ["ringing", "ringing"],
  ["in-progress", "in_progress"],
  ["answered", "in_progress"],
  ["completed", "completed"],
  ["busy", "busy"],
  ["failed", "failed"],
  ["no-answer", "no_answer"],
  ["canceled", "canceled"],
]);

const callSchema = z.looseObject({ sid: z.string(), status: z.string() });

export function twilioSignature(
  authToken: string,
  url: string,
  params: URLSearchParams
) {
  const names = [...new Set(params.keys())].toSorted();
  let data = url;
  for (const name of names) {
    for (const value of params.getAll(name)) data += name + value;
  }
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

function same(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function config(deps: AdapterDeps) {
  const sid = deps.env.TWILIO_ACCOUNT_SID?.trim();
  const token = deps.env.TWILIO_AUTH_TOKEN?.trim();
  const number = deps.env.TWILIO_PHONE_NUMBER?.trim() ?? "";
  if (!sid || !token) {
    throw new PortError(
      "telephony.missing_key",
      "TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are needed.",
      { retryable: true }
    );
  }
  return { sid, token, number };
}

async function send(
  deps: AdapterDeps,
  ctl: Ctl,
  path: string,
  init: { readonly method: string; readonly form?: URLSearchParams }
) {
  const { sid, token } = config(deps);
  const headers = new Headers({
    authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
  });
  if (init.form !== undefined) {
    headers.set("content-type", "application/x-www-form-urlencoded");
  }
  const response = await deps.fetch(
    `https://${host}/2010-04-01/Accounts/${encodeURIComponent(sid)}${path}`,
    {
      method: init.method,
      headers,
      body: init.form?.toString(),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(20_000)]),
    }
  );
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new PortError("telephony.key_refused", "Twilio refused the key.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new PortError(
      "telephony.status",
      `Twilio answered ${String(response.status)}.`,
      { retryable: response.status >= 500 || response.status === 429 }
    );
  }
  return response;
}

async function readCall(response: Response): Promise<ProviderCall> {
  const body = callSchema.safeParse(await response.json());
  if (!body.success) {
    throw new PortError("telephony.unreadable", "Twilio's answer had no call.");
  }
  return {
    providerCallId: body.data.sid,
    status: statusMap.get(body.data.status) ?? "failed",
  };
}

const callSid = /^CA[0-9a-f]{32}$/u;

export function createTwilioTelephony(deps: AdapterDeps): TelephonyPort {
  const number = deps.env.TWILIO_PHONE_NUMBER?.trim() ?? "";
  return {
    provider: "twilio",
    agentLeg: "native",
    number,
    async dial(request, ctl) {
      const { number: from } = config(deps);
      if (!isE164(request.to) || !isE164(from)) {
        throw new PortError(
          "telephony.bad_number",
          "Both numbers must be E.164."
        );
      }
      if (request.connectTo.kind === "stream") {
        throw new PortError(
          "telephony.bad_target",
          "This provider hands a call to a SIP address or a number, not a media stream."
        );
      }
      const target =
        request.connectTo.kind === "sip"
          ? `<Sip>${xmlText(request.connectTo.uri)}</Sip>`
          : `<Number>${xmlText(request.connectTo.number)}</Number>`;
      const form = new URLSearchParams({
        To: request.to,
        From: from,
        Twiml: `<Response><Dial>${target}</Dial></Response>`,
        Timeout: String(request.ringSeconds),
        TimeLimit: String(request.maxSeconds),
        Record: "false",
      });
      if (request.statusUrl !== undefined) {
        form.set("StatusCallback", request.statusUrl);
        for (const event of ["initiated", "ringing", "answered", "completed"]) {
          form.append("StatusCallbackEvent", event);
        }
      }
      return readCall(
        await send(deps, ctl, "/Calls.json", { method: "POST", form })
      );
    },
    async hangUp(providerCallId, ctl) {
      if (!callSid.test(providerCallId)) {
        throw new PortError("telephony.bad_call", "That is not a Twilio call.");
      }
      const response = await send(deps, ctl, `/Calls/${providerCallId}.json`, {
        method: "POST",
        form: new URLSearchParams({ Status: "completed" }),
      });
      await response.body?.cancel();
    },
    async status(providerCallId, ctl) {
      if (!callSid.test(providerCallId)) {
        throw new PortError("telephony.bad_call", "That is not a Twilio call.");
      }
      return readCall(
        await send(deps, ctl, `/Calls/${providerCallId}.json`, {
          method: "GET",
        })
      );
    },
    verifyWebhook(hook) {
      const token = deps.env.TWILIO_AUTH_TOKEN?.trim();
      const given = hook.headers["x-twilio-signature"];
      if (!token || given === undefined) return false;
      const params =
        hook.method.toUpperCase() === "POST"
          ? new URLSearchParams(hook.rawBody)
          : new URLSearchParams();
      return same(twilioSignature(token, hook.url, params), given);
    },
    readStatus(hook) {
      const params = new URLSearchParams(hook.rawBody);
      const sid = params.get("CallSid");
      const status = params.get("CallStatus");
      if (sid === null || status === null) return undefined;
      return { providerCallId: sid, status: statusMap.get(status) ?? "failed" };
    },
    answerInbound(target) {
      return {
        contentType: "text/xml",
        body: `<?xml version="1.0" encoding="UTF-8"?><Response><Dial><Sip>${xmlText(target.sipUri)}</Sip></Dial></Response>`,
      };
    },
  };
}
