/**
 * Plivo's Voice API, from its make-a-call and signature validation pages (2026-11-14). JSON, basic
 * auth with the auth ID and auth token. A new call answers with a `request_uuid`, which stands for
 * it until it is answered and Plivo's webhooks name its `CallUUID`; a request is ended at
 * `/Request/{uuid}/`, a call at `/Call/{uuid}/`. Webhooks are signed in `X-Plivo-Signature-V3`:
 * HMAC-SHA256 with the auth token over the URL, a dot and the POST parameters sorted by name with
 * each name and value run together, then a dot and `X-Plivo-Signature-V3-Nonce`, in base64, with
 * one signature per active token separated by commas. Plivo's own examples disagree on a detail,
 * so a live request is checked before it carries a call (VOX6).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { isE164, xmlText } from "@core/ports/telephony";
import type { ProviderCallStatus, TelephonyPort } from "@core/ports/telephony";

const host = "api.plivo.com";
const requestPrefix = "req:";
const statusMap: ReadonlyMap<string, ProviderCallStatus> = new Map([
  ["queued", "queued"],
  ["ringing", "ringing"],
  ["in-progress", "in_progress"],
  ["completed", "completed"],
  ["busy", "busy"],
  ["failed", "failed"],
  ["timeout", "no_answer"],
  ["no-answer", "no_answer"],
  ["cancel", "canceled"],
  ["canceled", "canceled"],
]);

const firedSchema = z.looseObject({
  request_uuid: z.union([z.string(), z.array(z.string()).min(1)]),
});
const callRecordSchema = z.looseObject({
  call_status: z.string().optional(),
  call_state: z.string().optional(),
});

function plivoSignature(
  authToken: string,
  url: string,
  params: URLSearchParams,
  nonce: string
) {
  const names = [...new Set(params.keys())].toSorted();
  const joined = names
    .map((name) =>
      params
        .getAll(name)
        .map((value) => name + value)
        .join("")
    )
    .join("");
  const base = joined === "" ? url : `${url}.${joined}`;
  return createHmac("sha256", authToken)
    .update(`${base}.${nonce}`, "utf8")
    .digest("base64");
}

function same(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function config(deps: AdapterDeps) {
  const id = deps.env.PLIVO_AUTH_ID?.trim();
  const token = deps.env.PLIVO_AUTH_TOKEN?.trim();
  if (!id || !token) {
    throw new PortError(
      "telephony.missing_key",
      "PLIVO_AUTH_ID and PLIVO_AUTH_TOKEN are needed.",
      { retryable: true }
    );
  }
  return { id, token, number: deps.env.PLIVO_PHONE_NUMBER?.trim() ?? "" };
}

async function send(
  deps: AdapterDeps,
  ctl: Ctl,
  path: string,
  init: { readonly method: string; readonly json?: JsonObject }
) {
  const { id, token } = config(deps);
  const headers = new Headers({
    authorization: `Basic ${Buffer.from(`${id}:${token}`).toString("base64")}`,
  });
  if (init.json !== undefined) headers.set("content-type", "application/json");
  const response = await deps.fetch(
    `https://${host}/v1/Account/${encodeURIComponent(id)}${path}`,
    {
      method: init.method,
      headers,
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(20_000)]),
    }
  );
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new PortError("telephony.key_refused", "Plivo refused the key.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new PortError(
      "telephony.status",
      `Plivo answered ${String(response.status)}.`,
      { retryable: response.status >= 500 || response.status === 429 }
    );
  }
  return response;
}

const uuid = /^[0-9a-f-]{36}$/u;

function pathFor(providerCallId: string) {
  const isRequest = providerCallId.startsWith(requestPrefix);
  const id = isRequest
    ? providerCallId.slice(requestPrefix.length)
    : providerCallId;
  if (!uuid.test(id)) {
    throw new PortError("telephony.bad_call", "That is not a Plivo call.");
  }
  return isRequest ? `/Request/${id}/` : `/Call/${id}/`;
}

export function createPlivoTelephony(deps: AdapterDeps): TelephonyPort {
  return {
    provider: "plivo",
    agentLeg: "sip_trunk",
    number: deps.env.PLIVO_PHONE_NUMBER?.trim() ?? "",
    async dial(request, ctl) {
      const { number } = config(deps);
      if (!isE164(request.to) || !isE164(number)) {
        throw new PortError(
          "telephony.bad_number",
          "Both numbers must be E.164."
        );
      }
      const answerUrl = deps.env.PLIVO_ANSWER_URL?.trim();
      if (!answerUrl) {
        // Plivo asks an answer URL what to do with the call; ours serves `answerInbound`'s XML.
        throw new PortError(
          "telephony.missing_key",
          "PLIVO_ANSWER_URL is needed to dial out on Plivo.",
          { retryable: true }
        );
      }
      const json: JsonObject = {
        from: number.replace(/^\+/u, ""),
        to: request.to.replace(/^\+/u, ""),
        answer_url: answerUrl,
        answer_method: "POST",
        ring_timeout: request.ringSeconds,
        time_limit: request.maxSeconds,
      };
      if (request.statusUrl !== undefined) {
        json.hangup_url = request.statusUrl;
        json.hangup_method = "POST";
      }
      const response = await send(deps, ctl, "/Call/", {
        method: "POST",
        json,
      });
      const body = firedSchema.safeParse(await response.json());
      const id = body.success ? [body.data.request_uuid].flat()[0] : undefined;
      if (id === undefined) {
        throw new PortError(
          "telephony.unreadable",
          "Plivo's answer had no call."
        );
      }
      return { providerCallId: `${requestPrefix}${id}`, status: "queued" };
    },
    async hangUp(providerCallId, ctl) {
      const response = await send(deps, ctl, pathFor(providerCallId), {
        method: "DELETE",
      });
      await response.body?.cancel();
    },
    async status(providerCallId, ctl) {
      const path = pathFor(providerCallId);
      if (path.startsWith("/Request/")) {
        return { providerCallId, status: "queued" };
      }
      const response = await send(deps, ctl, path, { method: "GET" });
      const body = callRecordSchema.safeParse(await response.json());
      const status = (
        body.data?.call_status ??
        body.data?.call_state ??
        ""
      ).toLowerCase();
      return { providerCallId, status: statusMap.get(status) ?? "completed" };
    },
    verifyWebhook(hook) {
      const token = deps.env.PLIVO_AUTH_TOKEN?.trim();
      const given = hook.headers["x-plivo-signature-v3"];
      const nonce = hook.headers["x-plivo-signature-v3-nonce"];
      if (!token || given === undefined || nonce === undefined) return false;
      const params =
        hook.method.toUpperCase() === "POST"
          ? new URLSearchParams(hook.rawBody)
          : new URLSearchParams();
      const expected = plivoSignature(token, hook.url, params, nonce);
      return given.split(",").some((one) => same(one.trim(), expected));
    },
    readStatus(hook) {
      const params = new URLSearchParams(hook.rawBody);
      const id = params.get("CallUUID");
      const status = params.get("CallStatus")?.toLowerCase();
      if (id === null || status === undefined) return undefined;
      return { providerCallId: id, status: statusMap.get(status) ?? "failed" };
    },
    answerInbound(target) {
      return {
        contentType: "application/xml",
        body: `<?xml version="1.0" encoding="UTF-8"?><Response><Dial><User>${xmlText(target.sipUri)}</User></Dial></Response>`,
      };
    },
  };
}
