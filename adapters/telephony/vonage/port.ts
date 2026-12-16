/**
 * Vonage's Voice API, from its Calls reference, NCCO reference, WebSocket guide and signed
 * webhooks page (read 2026-11-14). JSON over HTTPS with a JWT we sign (RS256, the application's
 * private key, `application_id`, `iat`, `jti`, `exp`). A call is a UUID. The call flow is an
 * NCCO sent inline with the call: say the disclosure, then connect to the call agent over SIP,
 * to a number, or to our WebSocket as 16-bit linear PCM. Webhooks carry a JWT in
 * `Authorization: Bearer`, HS256 with the signature secret, with `payload_hash` the SHA-256 of
 * the body. Numbers go without the plus.
 */
import {
  createHash,
  createHmac,
  randomUUID,
  sign,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { isE164 } from "@core/ports/telephony";
import type { ProviderCall, ProviderCallStatus } from "@core/ports/telephony";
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

/** Vonage's documented API hosts: global, and the US, EU and Asia-Pacific regions. */
const hosts: ReadonlySet<string> = new Set([
  "api.nexmo.com",
  "api-us.vonage.com",
  "api-eu.vonage.com",
  "api-ap.vonage.com",
]);

function statusOf(word: string): ProviderCallStatus | undefined {
  switch (word) {
    case "started":
      return "queued";
    case "ringing":
      return "ringing";
    case "answered":
      return "in_progress";
    case "completed":
      return "completed";
    case "busy":
    case "rejected":
      return "busy";
    case "cancelled":
      return "canceled";
    case "failed":
      return "failed";
    case "timeout":
    case "unanswered":
      return "no_answer";
    default:
      return undefined;
  }
}

const callSchema = z.looseObject({ uuid: z.string(), status: z.string() });
const jwtHeaderSchema = z.looseObject({ alg: z.literal("HS256") });
const jwtClaimsSchema = z.looseObject({
  iat: z.number(),
  payload_hash: z.string().optional(),
});

/** The audio our WebSocket takes from Vonage: 16 kHz linear PCM, 20 ms a frame. */
const vonageStreamContentType = "audio/l16;rate=16000";
const callUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
/** How far a webhook's `iat` may be from now. */
const webhookSkewSeconds = 300;

function base64url(input: Buffer | string) {
  return Buffer.from(input).toString("base64url");
}

function vonageApiJwt(
  applicationId: string,
  privateKeyPem: string,
  nowSeconds: number
) {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      application_id: applicationId,
      iat: nowSeconds,
      exp: nowSeconds + 300,
      jti: randomUUID(),
    })
  );
  const signature = sign(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    privateKeyPem
  ).toString("base64url");
  return `${header}.${claims}.${signature}`;
}

/** A webhook JWT as Vonage signs it, for the fake and the tests. */
export function vonageWebhookJwt(secret: string, claims: JsonObject) {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(claims));
  const mac = createHmac("sha256", secret)
    .update(`${header}.${body}`)
    .digest("base64url");
  return `${header}.${body}.${mac}`;
}

function same(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function digits(number: string) {
  return number.replace(/^\+/u, "");
}

function config(deps: AdapterDeps) {
  const applicationId = deps.env.VONAGE_APPLICATION_ID?.trim();
  const privateKey = deps.env.VONAGE_PRIVATE_KEY?.trim();
  if (!applicationId || !privateKey) {
    throw missingKey("VONAGE_APPLICATION_ID and VONAGE_PRIVATE_KEY");
  }
  const named = deps.env.VONAGE_API_HOST?.trim() ?? "";
  const host = named === "" ? "api.nexmo.com" : named;
  if (!hosts.has(host)) {
    throw new PortError(
      "telephony.bad_host",
      "VONAGE_API_HOST is not one of Vonage's documented API hosts."
    );
  }
  return {
    applicationId,
    // A PEM kept in one line of an env file has its line breaks written as \n.
    privateKey: privateKey.replaceAll("\\n", "\n"),
    host,
    number: deps.env.VONAGE_PHONE_NUMBER?.trim() ?? "",
  };
}

function endpointFor(target: MarketConnectTo): JsonObject {
  if (target.kind === "sip") return { type: "sip", uri: target.uri };
  if (target.kind === "number") {
    return { type: "phone", number: digits(target.number) };
  }
  return {
    type: "websocket",
    uri: target.url,
    "content-type": vonageStreamContentType,
    headers: {},
  };
}

function vonageNcco(target: MarketConnectTo, disclosure?: string) {
  const connect: JsonObject = {
    action: "connect",
    endpoint: [endpointFor(target)],
  };
  return disclosure === undefined
    ? [connect]
    : [{ action: "talk", text: disclosure }, connect];
}

async function readCall(response: Response): Promise<ProviderCall> {
  const parsed = callSchema.safeParse(await response.json());
  if (!parsed.success) {
    throw new PortError("telephony.unreadable", "Vonage's answer had no call.");
  }
  return {
    providerCallId: parsed.data.uuid,
    status: statusOf(parsed.data.status) ?? "failed",
  };
}

function jwtPart<T extends z.ZodType>(schema: T, part: string) {
  try {
    return schema.safeParse(
      JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
    ).data;
  } catch {
    return undefined;
  }
}

export function createVonageTelephony(deps: AdapterDeps): MarketTelephonyPort {
  async function call(
    ctl: Ctl,
    method: string,
    path: string,
    body?: JsonObject
  ) {
    const { applicationId, privateKey, host } = config(deps);
    const jwt = vonageApiJwt(
      applicationId,
      privateKey,
      Math.floor(deps.now() / 1000)
    );
    return providerFetch(deps, ctl, "Vonage", `https://${host}${path}`, {
      method,
      headers:
        body === undefined
          ? { authorization: `Bearer ${jwt}` }
          : {
              authorization: `Bearer ${jwt}`,
              "content-type": "application/json",
            },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  const port: MarketTelephonyPort = {
    provider: "vonage",
    agentLeg: "stream",
    accepts: ["stream", "sip", "number"],
    hangUpBy: "api",
    number: deps.env.VONAGE_PHONE_NUMBER?.trim() ?? "",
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
      const body: JsonObject = {
        to: [{ type: "phone", number: digits(request.to) }],
        from: { type: "phone", number: digits(from) },
        ncco: vonageNcco(request.connectTo, disclosure),
        ringing_timer: request.ringSeconds,
        length_timer: request.maxSeconds,
      };
      if (request.statusUrl !== undefined) {
        body.event_url = [request.statusUrl];
        body.event_method = "POST";
      }
      return readCall(await call(ctl, "POST", "/v1/calls", body));
    },
    async hangUp(providerCallId, ctl) {
      if (!callUuid.test(providerCallId)) {
        throw new PortError("telephony.bad_call", "That is not a Vonage call.");
      }
      const response = await call(ctl, "PUT", `/v1/calls/${providerCallId}`, {
        action: "hangup",
      });
      await response.body?.cancel();
    },
    async status(providerCallId, ctl) {
      if (!callUuid.test(providerCallId)) {
        throw new PortError("telephony.bad_call", "That is not a Vonage call.");
      }
      return readCall(await call(ctl, "GET", `/v1/calls/${providerCallId}`));
    },
    verifyWebhook(hook, nowMs) {
      const secret = deps.env.VONAGE_SIGNATURE_SECRET?.trim();
      const bearer = hook.headers.authorization;
      if (!secret || bearer?.startsWith("Bearer ") !== true) return false;
      const [header, body, mac] = bearer.slice(7).trim().split(".");
      if (header === undefined || body === undefined || mac === undefined) {
        return false;
      }
      if (jwtPart(jwtHeaderSchema, header) === undefined) return false;
      const expected = createHmac("sha256", secret)
        .update(`${header}.${body}`)
        .digest("base64url");
      if (!same(expected, mac)) return false;
      const claims = jwtPart(jwtClaimsSchema, body);
      if (claims === undefined) return false;
      if (Math.abs(nowMs / 1000 - claims.iat) > webhookSkewSeconds)
        return false;
      // Vonage hashes the body it sent; a body is only read when its hash matches.
      if (hook.rawBody !== "") {
        const hash = createHash("sha256")
          .update(hook.rawBody, "utf8")
          .digest("hex");
        if (claims.payload_hash === undefined) return false;
        if (!same(hash, claims.payload_hash.toLowerCase())) return false;
      }
      return true;
    },
    readStatus(hook) {
      let parsed;
      try {
        parsed = callSchema.safeParse(JSON.parse(hook.rawBody));
      } catch {
        return undefined;
      }
      if (!parsed.success) return undefined;
      const status = statusOf(parsed.data.status);
      return status === undefined
        ? undefined
        : { providerCallId: parsed.data.uuid, status };
    },
    answerInbound(target) {
      return {
        contentType: "application/json",
        body: JSON.stringify(vonageNcco({ kind: "sip", uri: target.sipUri })),
      };
    },
  };
  return port;
}
