/**
 * Telnyx Call Control, from its API and webhook pages (2026-11-14). JSON with a bearer key; a call
 * is dialled on a Call Control application (`TELNYX_CONNECTION_ID`) and named by its
 * `call_control_id`, and is ended at `/v2/calls/{id}/actions/hangup`. Webhooks are signed with
 * Ed25519: `telnyx-signature-ed25519` over `{telnyx-timestamp}|{raw body}`, checked against the
 * account's public key, within five minutes. The call agent reaches Telnyx over a SIP trunk.
 */
import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { isE164, xmlText } from "@core/ports/telephony";
import type { ProviderCallStatus, TelephonyPort } from "@core/ports/telephony";

const host = "api.telnyx.com";
const toleranceSeconds = 300;
/** The DER header of an Ed25519 public key, before its 32 raw bytes. */
const ed25519SpkiHex = "302a300506032b6570032100";

const eventStatus: ReadonlyMap<string, ProviderCallStatus> = new Map([
  ["call.initiated", "queued"],
  ["call.answered", "in_progress"],
  ["call.bridged", "in_progress"],
  ["call.hangup", "completed"],
]);

const dialledSchema = z.looseObject({
  data: z.looseObject({ call_control_id: z.string() }),
});
const aliveSchema = z.looseObject({
  data: z.looseObject({ is_alive: z.boolean().optional() }),
});
const eventSchema = z.looseObject({
  data: z.looseObject({
    event_type: z.string(),
    payload: z.looseObject({
      call_control_id: z.string(),
      client_state: z.string().optional(),
    }),
  }),
});
const clientStateSchema = z.looseObject({ to: z.string() });

function jsonOf(text: string) {
  try {
    return jsonValueSchema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function config(deps: AdapterDeps) {
  const key = deps.env.TELNYX_API_KEY?.trim();
  const connection = deps.env.TELNYX_CONNECTION_ID?.trim();
  if (!key || !connection) {
    throw new PortError(
      "telephony.missing_key",
      "TELNYX_API_KEY and TELNYX_CONNECTION_ID are needed.",
      { retryable: true }
    );
  }
  return {
    key,
    connection,
    number: deps.env.TELNYX_PHONE_NUMBER?.trim() ?? "",
  };
}

async function send(
  deps: AdapterDeps,
  ctl: Ctl,
  path: string,
  init: { readonly method: string; readonly json?: JsonObject }
) {
  const { key } = config(deps);
  const headers = new Headers({ authorization: `Bearer ${key}` });
  if (init.json !== undefined) headers.set("content-type", "application/json");
  const response = await deps.fetch(`https://${host}${path}`, {
    method: init.method,
    headers,
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
    signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(20_000)]),
  });
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel();
    throw new PortError("telephony.key_refused", "Telnyx refused the key.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new PortError(
      "telephony.status",
      `Telnyx answered ${String(response.status)}.`,
      {
        retryable: response.status >= 500 || response.status === 429,
      }
    );
  }
  return response;
}

const controlId = /^[A-Za-z0-9:_-]{8,200}$/u;

export function createTelnyxTelephony(deps: AdapterDeps): TelephonyPort {
  return {
    provider: "telnyx",
    agentLeg: "sip_trunk",
    number: deps.env.TELNYX_PHONE_NUMBER?.trim() ?? "",
    async dial(request, ctl) {
      const { connection, number } = config(deps);
      if (!isE164(request.to) || !isE164(number)) {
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
          ? request.connectTo.uri
          : request.connectTo.number;
      const json: JsonObject = {
        connection_id: connection,
        to: request.to,
        from: number,
        timeout_secs: request.ringSeconds,
        time_limit_secs: request.maxSeconds,
        // A dial only rings: once answered, `continueOnAnswer` transfers the call to the target
        // it carries here, so the webhook that says "answered" needs nothing stored of ours.
        client_state: Buffer.from(JSON.stringify({ to: target })).toString(
          "base64"
        ),
      };
      if (request.statusUrl !== undefined) json.webhook_url = request.statusUrl;
      const response = await send(deps, ctl, "/v2/calls", {
        method: "POST",
        json,
      });
      const body = dialledSchema.safeParse(await response.json());
      if (!body.success) {
        throw new PortError(
          "telephony.unreadable",
          "Telnyx's answer had no call."
        );
      }
      return {
        providerCallId: body.data.data.call_control_id,
        status: "queued",
      };
    },
    async hangUp(providerCallId, ctl) {
      if (!controlId.test(providerCallId)) {
        throw new PortError("telephony.bad_call", "That is not a Telnyx call.");
      }
      const response = await send(
        deps,
        ctl,
        `/v2/calls/${encodeURIComponent(providerCallId)}/actions/hangup`,
        { method: "POST", json: {} }
      );
      await response.body?.cancel();
    },
    async status(providerCallId, ctl) {
      if (!controlId.test(providerCallId)) {
        throw new PortError("telephony.bad_call", "That is not a Telnyx call.");
      }
      const response = await send(
        deps,
        ctl,
        `/v2/calls/${encodeURIComponent(providerCallId)}`,
        { method: "GET" }
      );
      const body = aliveSchema.safeParse(await response.json());
      return {
        providerCallId,
        status: body.data?.data.is_alive === true ? "in_progress" : "completed",
      };
    },
    verifyWebhook(hook, nowMs) {
      const publicKey = deps.env.TELNYX_PUBLIC_KEY?.trim();
      const signature = hook.headers["telnyx-signature-ed25519"];
      const timestamp = hook.headers["telnyx-timestamp"];
      if (!publicKey || signature === undefined || timestamp === undefined)
        return false;
      const seconds = Number(timestamp);
      if (
        !Number.isFinite(seconds) ||
        Math.abs(nowMs / 1000 - seconds) > toleranceSeconds
      ) {
        return false;
      }
      const raw = Buffer.from(publicKey, "base64");
      if (raw.length !== 32) return false;
      try {
        return verify(
          null,
          Buffer.from(`${timestamp}|${hook.rawBody}`, "utf8"),
          createPublicKey({
            key: Buffer.concat([Buffer.from(ed25519SpkiHex, "hex"), raw]),
            format: "der",
            type: "spki",
          }),
          Buffer.from(signature, "base64")
        );
      } catch {
        return false;
      }
    },
    readStatus(hook) {
      const event = eventSchema.safeParse(jsonOf(hook.rawBody));
      if (!event.success) return undefined;
      const status = eventStatus.get(event.data.data.event_type);
      return status === undefined
        ? undefined
        : { providerCallId: event.data.data.payload.call_control_id, status };
    },
    async continueOnAnswer(hook, ctl) {
      const event = eventSchema.safeParse(jsonOf(hook.rawBody));
      if (!event.success || event.data.data.event_type !== "call.answered")
        return;
      const id = event.data.data.payload.call_control_id;
      const state = event.data.data.payload.client_state;
      if (state === undefined || !controlId.test(id)) return;
      const target = clientStateSchema.safeParse(
        jsonOf(Buffer.from(state, "base64").toString("utf8"))
      );
      if (!target.success) return;
      const to = target.data.to;
      if (!(isE164(to) || /^sips?:[^\s<>"]+$/u.test(to))) return;
      const response = await send(
        deps,
        ctl,
        `/v2/calls/${encodeURIComponent(id)}/actions/transfer`,
        { method: "POST", json: { to } }
      );
      await response.body?.cancel();
    },
    answerInbound(target) {
      // TeXML, Telnyx's TwiML-compatible markup, for a number pointed at a TeXML application.
      return {
        contentType: "text/xml",
        body: `<?xml version="1.0" encoding="UTF-8"?><Response><Dial><Sip>${xmlText(target.sipUri)}</Sip></Dial></Response>`,
      };
    },
  };
}
