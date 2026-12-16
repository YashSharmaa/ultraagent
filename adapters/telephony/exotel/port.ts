/**
 * Exotel, India's most used cloud telephony, from its connect-call page (2026-11-14). Form-encoded,
 * basic auth with the API key and token, at the account's cluster (`EXOTEL_SUBDOMAIN`, the
 * Singapore cluster `api.exotel.com` by default; Exotel gives an India cluster to accounts that
 * ask). `Calls/connect` rings `From` first and then joins `To`, so it can only join two numbers:
 * the call agent's own Exotel integration is how the agent speaks on a call (`agentLeg: native`).
 *
 * Exotel does not sign its webhooks. Ours carry a secret token in the address, set as
 * `EXOTEL_WEBHOOK_TOKEN`, compared in constant time, and nothing without it is read. Exotel's v1
 * API has no call to end a call in progress, so `hangUp` says so, and every call carries a
 * `TimeLimit` instead.
 */
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { isE164 } from "@core/ports/telephony";
import type { ProviderCallStatus, TelephonyPort } from "@core/ports/telephony";

const defaultHost = "api.exotel.com";
const statusMap: ReadonlyMap<string, ProviderCallStatus> = new Map([
  ["queued", "queued"],
  ["ringing", "ringing"],
  ["in-progress", "in_progress"],
  ["completed", "completed"],
  ["failed", "failed"],
  ["busy", "busy"],
  ["no-answer", "no_answer"],
  ["canceled", "canceled"],
]);

const callSchema = z.looseObject({
  Call: z.looseObject({ Sid: z.string(), Status: z.string() }),
});
const statusHookSchema = z.looseObject({
  CallSid: z.string(),
  Status: z.string(),
});

/** A value with its blanks trimmed, or nothing when there is none. */
function present(value: string | undefined) {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

function same(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function config(deps: AdapterDeps) {
  const sid = deps.env.EXOTEL_ACCOUNT_SID?.trim();
  const key = deps.env.EXOTEL_API_KEY?.trim();
  const token = deps.env.EXOTEL_API_TOKEN?.trim();
  if (!sid || !key || !token) {
    throw new PortError(
      "telephony.missing_key",
      "EXOTEL_ACCOUNT_SID, EXOTEL_API_KEY and EXOTEL_API_TOKEN are needed.",
      { retryable: true }
    );
  }
  const host = present(deps.env.EXOTEL_SUBDOMAIN) ?? defaultHost;
  if (!/^api(?:\.[a-z0-9]+)?\.exotel\.com$/u.test(host)) {
    throw new PortError(
      "telephony.bad_host",
      "EXOTEL_SUBDOMAIN is not an Exotel API host."
    );
  }
  return {
    sid,
    key,
    token,
    host,
    number: deps.env.EXOTEL_PHONE_NUMBER?.trim() ?? "",
  };
}

async function send(
  deps: AdapterDeps,
  ctl: Ctl,
  path: string,
  init: { readonly method: string; readonly form?: URLSearchParams }
) {
  const { sid, key, token, host } = config(deps);
  const headers = new Headers({
    authorization: `Basic ${Buffer.from(`${key}:${token}`).toString("base64")}`,
    accept: "application/json",
  });
  if (init.form !== undefined) {
    headers.set("content-type", "application/x-www-form-urlencoded");
  }
  const response = await deps.fetch(
    `https://${host}/v1/Accounts/${encodeURIComponent(sid)}${path}`,
    {
      method: init.method,
      headers,
      body: init.form?.toString(),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(20_000)]),
    }
  );
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new PortError("telephony.key_refused", "Exotel refused the key.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new PortError(
      "telephony.status",
      `Exotel answered ${String(response.status)}.`,
      {
        retryable: response.status >= 500 || response.status === 429,
      }
    );
  }
  return response;
}

async function readCall(response: Response) {
  const body = callSchema.safeParse(await response.json());
  if (!body.success) {
    throw new PortError("telephony.unreadable", "Exotel's answer had no call.");
  }
  return {
    providerCallId: body.data.Call.Sid,
    status: statusMap.get(body.data.Call.Status) ?? "failed",
  };
}

const callSid = /^[0-9a-zA-Z]{16,64}$/u;

/** JSON, or nothing for what is not. */
function jsonOf(text: string): JsonValue | undefined {
  try {
    return jsonValueSchema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

export function createExotelTelephony(deps: AdapterDeps): TelephonyPort {
  return {
    provider: "exotel",
    agentLeg: "native",
    number: deps.env.EXOTEL_PHONE_NUMBER?.trim() ?? "",
    async dial(request, ctl) {
      const { number } = config(deps);
      if (request.connectTo.kind !== "number") {
        throw new PortUnsupportedError(
          "exotel-telephony",
          "joining a SIP address"
        );
      }
      if (
        !isE164(request.to) ||
        !isE164(request.connectTo.number) ||
        !isE164(number)
      ) {
        throw new PortError(
          "telephony.bad_number",
          "Every number must be E.164."
        );
      }
      const form = new URLSearchParams({
        From: request.to,
        To: request.connectTo.number,
        CallerId: number,
        TimeLimit: String(request.maxSeconds),
        TimeOut: String(request.ringSeconds),
        Record: "false",
      });
      if (request.statusUrl !== undefined) {
        form.set("StatusCallback", request.statusUrl);
        form.set("StatusCallbackContentType", "application/json");
        form.append("StatusCallbackEvents[0]", "terminal");
        form.append("StatusCallbackEvents[1]", "answered");
      }
      return readCall(
        await send(deps, ctl, "/Calls/connect.json", { method: "POST", form })
      );
    },
    hangUp() {
      return Promise.reject(
        new PortUnsupportedError(
          "exotel-telephony",
          "ending a call in progress"
        )
      );
    },
    async status(providerCallId, ctl) {
      if (!callSid.test(providerCallId)) {
        throw new PortError(
          "telephony.bad_call",
          "That is not an Exotel call."
        );
      }
      return readCall(
        await send(deps, ctl, `/Calls/${providerCallId}.json`, {
          method: "GET",
        })
      );
    },
    verifyWebhook(hook) {
      const secret = deps.env.EXOTEL_WEBHOOK_TOKEN?.trim();
      if (!secret) return false;
      const given = new URL(hook.url).searchParams.get("token");
      return given !== null && same(given, secret);
    },
    readStatus(hook) {
      const params = new URLSearchParams(hook.rawBody);
      const parsed = hook.rawBody.trimStart().startsWith("{")
        ? statusHookSchema.safeParse(jsonOf(hook.rawBody))
        : statusHookSchema.safeParse({
            CallSid: params.get("CallSid"),
            Status: params.get("Status"),
          });
      if (!parsed.success) return undefined;
      return {
        providerCallId: parsed.data.CallSid,
        status: statusMap.get(parsed.data.Status.toLowerCase()) ?? "failed",
      };
    },
    answerInbound() {
      // An Exotel number is pointed at the call agent in Exotel's own flow builder, not by markup.
      throw new PortUnsupportedError(
        "exotel-telephony",
        "answering with markup"
      );
    },
  };
}
