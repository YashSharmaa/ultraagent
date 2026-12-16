/**
 * Enfonica's Cloud Voice, the Australian provider (built in Australia on Google Cloud), from its
 * REST reference, `calls.proto` (Apache-2.0), VoiceML, webhooks, request-signing and
 * authentication pages (read 2026-11-14).
 *
 * - Auth: a service-account key. We sign a JWT (RS256, `kid` the key id, `iss` the client
 *   email, `aud` the token URI, `scope` `https://api.enfonica.com/auth/platform`, one hour) and
 *   trade it at the token URI for a bearer token.
 * - A call: `POST voice.api.enfonica.com/v1beta1/projects/<p>/calls` with `to`, `from` and
 *   `options.handlerUris`, our VoiceML URL. When it is answered, Enfonica asks that URL, and we
 *   answer `<Say>` the disclosure and `<Call>` the call agent over SIP or a number.
 * - Every webhook and VoiceML request is signed: `X-Enfonica-Signature`, base64 HMAC-SHA256 with
 *   the console's base64-decoded 64-byte key over the full URL, the `X-Enfonica-Event` value
 *   (`CALL` for VoiceML) and the raw body.
 * - Enfonica's API has create, get and list for calls and no hang-up: the call ends when the
 *   call agent's SIP leg ends, or at `MaxDurationSeconds`.
 */
import { createHmac, sign, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { isE164, xmlText } from "@core/ports/telephony";
import type { ProviderCall, ProviderCallStatus } from "@core/ports/telephony";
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

const apiHost = "voice.api.enfonica.com";
const scope = "https://api.enfonica.com/auth/platform";
const callName = /^projects\/[a-z0-9-]{3,64}\/calls\/[A-Za-z0-9_-]{6,128}$/u;

function stateStatus(state: string): ProviderCallStatus {
  switch (state) {
    case "QUEUED":
    case "STARTING":
      return "queued";
    case "RINGING":
      return "ringing";
    case "IN_PROGRESS":
      return "in_progress";
    case "COMPLETED":
      return "completed";
    case "NOT_ANSWERED":
      return "no_answer";
    case "BUSY":
    case "REJECTED":
      return "busy";
    default:
      return "failed";
  }
}

const serviceAccountKeySchema = z.looseObject({
  private_key_id: z.string(),
  private_key: z.string(),
  client_email: z.string(),
  token_uri: z.url({ protocol: /^https$/u, hostname: /\.enfonica\.com$/u }),
});
type ServiceAccountKey = z.infer<typeof serviceAccountKeySchema>;
const tokenSchema = z.looseObject({ access_token: z.string() });
const callSchema = z.looseObject({ name: z.string(), state: z.string() });

function same(left: Buffer, right: Buffer) {
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Enfonica's signature over a request it sent. */
export function enfonicaSignature(
  signingKeyBase64: string,
  url: string,
  event: string,
  body: string
) {
  return createHmac("sha256", Buffer.from(signingKeyBase64, "base64"))
    .update(url + event + body, "utf8")
    .digest("base64");
}

function readKey(raw: string): ServiceAccountKey {
  let parsed;
  try {
    parsed = serviceAccountKeySchema.safeParse(JSON.parse(raw));
  } catch {
    throw new PortError(
      "telephony.missing_key",
      "ENFONICA_SERVICE_ACCOUNT_KEY is not a key file."
    );
  }
  if (!parsed.success) {
    // The token goes only to Enfonica, whatever a key file says.
    throw new PortError(
      "telephony.bad_host",
      "ENFONICA_SERVICE_ACCOUNT_KEY is incomplete, or its token URI is not Enfonica's."
    );
  }
  return parsed.data;
}

function config(deps: AdapterDeps) {
  const project = deps.env.ENFONICA_PROJECT?.trim();
  const rawKey = deps.env.ENFONICA_SERVICE_ACCOUNT_KEY?.trim();
  const voiceMlUrl = deps.env.ENFONICA_VOICEML_URL?.trim();
  const signingKey = deps.env.ENFONICA_SIGNING_KEY?.trim();
  if (!project || !rawKey || !voiceMlUrl || !signingKey) {
    throw missingKey(
      "ENFONICA_PROJECT, ENFONICA_SERVICE_ACCOUNT_KEY, ENFONICA_VOICEML_URL and ENFONICA_SIGNING_KEY"
    );
  }
  if (!/^[a-z0-9-]{3,64}$/u.test(project)) {
    throw new PortError(
      "telephony.missing_key",
      "ENFONICA_PROJECT is not a project id."
    );
  }
  if (!voiceMlUrl.startsWith("https://")) {
    throw new PortError(
      "telephony.bad_url",
      "ENFONICA_VOICEML_URL must be https."
    );
  }
  return {
    project,
    key: readKey(rawKey),
    voiceMlUrl,
    signingKey,
    number: deps.env.ENFONICA_PHONE_NUMBER?.trim() ?? "",
  };
}

function legMac(signingKey: string, encoded: string) {
  const derived = createHmac("sha256", Buffer.from(signingKey, "base64"))
    .update("leg")
    .digest();
  return createHmac("sha256", derived).update(encoded).digest("base64url");
}

function endpoint(target: MarketConnectTo) {
  if (target.kind === "sip") return target.uri;
  if (target.kind === "number") return target.number;
  throw new PortError(
    "telephony.bad_target",
    "Enfonica takes SIP or a number."
  );
}

function enfonicaVoiceMl(leg: SignedLeg) {
  const say =
    leg.disclosure === undefined ? "" : `<Say>${xmlText(leg.disclosure)}</Say>`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${say}<Call MaxDurationSeconds="${String(Math.min(14_400, Math.max(1, leg.maxSeconds)))}">${xmlText(endpoint(leg.connectTo))}</Call></Response>`;
}

async function readCall(response: Response): Promise<ProviderCall> {
  const parsed = callSchema.safeParse(await response.json());
  if (!parsed.success) {
    throw new PortError(
      "telephony.unreadable",
      "Enfonica's answer had no call."
    );
  }
  return {
    providerCallId: parsed.data.name,
    status: stateStatus(parsed.data.state),
  };
}

export function createEnfonicaTelephony(
  deps: AdapterDeps
): MarketTelephonyPort {
  // The token lives on this instance, which the composition root owns.
  let token: { readonly value: string; readonly until: number } | undefined;

  async function accessToken(ctl: Ctl) {
    const now = deps.now();
    if (token !== undefined && token.until > now) return token.value;
    const { key } = config(deps);
    const iat = Math.floor(now / 1000);
    const header = Buffer.from(
      JSON.stringify({ alg: "RS256", typ: "JWT", kid: key.private_key_id })
    ).toString("base64url");
    const claims = Buffer.from(
      JSON.stringify({
        iss: key.client_email,
        aud: key.token_uri,
        scope,
        iat,
        exp: iat + 3600,
      })
    ).toString("base64url");
    const signature = sign(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      key.private_key.replaceAll("\\n", "\n")
    ).toString("base64url");
    const response = await providerFetch(deps, ctl, "Enfonica", key.token_uri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${header}.${claims}.${signature}`,
      }).toString(),
    });
    const parsed = tokenSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new PortError("telephony.key_refused", "Enfonica gave no token.");
    }
    // The token lasts until the JWT's `exp`; we stop using it a minute early.
    token = { value: parsed.data.access_token, until: now + 59 * 60 * 1000 };
    return token.value;
  }

  const port: MarketTelephonyPort = {
    provider: "enfonica",
    agentLeg: "sip_trunk",
    accepts: ["sip", "number"],
    hangUpBy: "agent_leg",
    number: deps.env.ENFONICA_PHONE_NUMBER?.trim() ?? "",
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
      const handler = new URL(settings.voiceMlUrl);
      handler.searchParams.set("leg", encoded);
      handler.searchParams.set("legsig", legMac(settings.signingKey, encoded));
      const options: JsonObject = {
        handlerUris: [handler.toString()],
        timeoutSeconds: Math.min(600, Math.max(1, request.ringSeconds)),
      };
      if (request.statusUrl !== undefined)
        options.stateUpdateUri = request.statusUrl;
      const bearer = await accessToken(ctl);
      const response = await providerFetch(
        deps,
        ctl,
        "Enfonica",
        `https://${apiHost}/v1beta1/projects/${settings.project}/calls`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            to: request.to,
            from: settings.number,
            options,
          }),
        }
      );
      return readCall(response);
    },
    hangUp() {
      return Promise.reject(
        new PortError(
          "telephony.hangup_by_agent_leg",
          "Enfonica ends the call when the call agent's SIP leg hangs up."
        )
      );
    },
    async status(providerCallId, ctl) {
      if (!callName.test(providerCallId)) {
        throw new PortError(
          "telephony.bad_call",
          "That is not an Enfonica call."
        );
      }
      const bearer = await accessToken(ctl);
      const response = await providerFetch(
        deps,
        ctl,
        "Enfonica",
        `https://${apiHost}/v1beta1/${providerCallId}`,
        { method: "GET", headers: { authorization: `Bearer ${bearer}` } }
      );
      return readCall(response);
    },
    verifyWebhook(hook) {
      const signingKey = deps.env.ENFONICA_SIGNING_KEY?.trim();
      const given = hook.headers["x-enfonica-signature"];
      if (!signingKey || !given) return false;
      const event = hook.headers["x-enfonica-event"] ?? "CALL";
      const expected = enfonicaSignature(
        signingKey,
        hook.url,
        event,
        hook.rawBody
      );
      return same(Buffer.from(expected), Buffer.from(given.trim()));
    },
    readStatus(hook) {
      if ((hook.headers["x-enfonica-event"] ?? "") !== "CALL_STATE_UPDATE") {
        return undefined;
      }
      let parsed;
      try {
        parsed = callSchema.safeParse(JSON.parse(hook.rawBody));
      } catch {
        return undefined;
      }
      if (!parsed.success) return undefined;
      return {
        providerCallId: parsed.data.name,
        status: stateStatus(parsed.data.state),
      };
    },
    answerInbound(target) {
      return {
        contentType: "application/xml",
        body: `<?xml version="1.0" encoding="UTF-8"?><Response><Call>${xmlText(target.sipUri)}</Call></Response>`,
      };
    },
    answerOutbound(hook) {
      const signingKey = deps.env.ENFONICA_SIGNING_KEY?.trim();
      if (!signingKey) return undefined;
      let url: URL;
      try {
        url = new URL(hook.url);
      } catch {
        return undefined;
      }
      const encoded = url.searchParams.get("leg");
      const given = url.searchParams.get("legsig");
      if (encoded === null || given === null) return undefined;
      if (!same(Buffer.from(legMac(signingKey, encoded)), Buffer.from(given))) {
        return undefined;
      }
      const leg = decodeLeg(encoded);
      return leg === undefined
        ? undefined
        : { contentType: "application/xml", body: enfonicaVoiceMl(leg) };
    },
  };
  return port;
}
