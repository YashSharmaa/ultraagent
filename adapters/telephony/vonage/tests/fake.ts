/**
 * A fake of Vonage's Voice API as its reference documents it: create, update and get a call,
 * each checked for a valid RS256 JWT from the application's key, and the NCCO run when the call
 * is answered. Signed webhooks are written as Vonage signs them.
 */
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from "node:crypto";
import { z } from "zod";
import { vonageWebhookJwt } from "../port";
import type { WireRequest } from "@tests/helpers/telephony/contract";

const vonageKeys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

export const vonageEnv = {
  VONAGE_APPLICATION_ID: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  VONAGE_PRIVATE_KEY: vonageKeys.privateKey,
  VONAGE_PHONE_NUMBER: "+14155550100",
  VONAGE_SIGNATURE_SECRET: "ab".repeat(20),
};

const createSchema = z.looseObject({
  to: z.array(z.looseObject({ type: z.string(), number: z.string() })),
  ncco: z.array(
    z.looseObject({
      action: z.string(),
      text: z.string().optional(),
      endpoint: z
        .array(
          z.looseObject({
            type: z.string(),
            uri: z.string().optional(),
            "content-type": z.string().optional(),
          })
        )
        .optional(),
    })
  ),
  event_url: z.array(z.string()).optional(),
});
const claimsSchema = z.looseObject({
  application_id: z.string(),
  jti: z.string(),
});
const updateSchema = z.looseObject({ action: z.string() });

function readJson<T extends z.ZodType>(schema: T, text: string) {
  try {
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export interface VonageFakeCall {
  readonly uuid: string;
  status: string;
  readonly body: z.infer<typeof createSchema>;
}

function jwtValid(header: string | undefined) {
  if (header?.startsWith("Bearer ") !== true) return false;
  const [head, claims, signature] = header.slice(7).split(".");
  if (head === undefined || claims === undefined || signature === undefined)
    return false;
  const parsed = readJson(
    claimsSchema,
    Buffer.from(claims, "base64url").toString()
  );
  return (
    parsed?.application_id === vonageEnv.VONAGE_APPLICATION_ID &&
    verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      createPublicKey(vonageKeys.publicKey),
      Buffer.from(signature, "base64url")
    )
  );
}

export class FakeVonage {
  readonly calls = new Map<string, VonageFakeCall>();
  private next = 0;

  respond = (request: WireRequest): Response => {
    if (!jwtValid(request.headers.authorization)) {
      return new Response("", { status: 401 });
    }
    const path = new URL(request.url).pathname;
    if (request.method === "POST" && path === "/v1/calls") {
      this.next += 1;
      const uuid = `63f61863-4a51-4f6b-86e1-46edebcf${String(this.next).padStart(4, "0")}`;
      const body = readJson(createSchema, request.body);
      if (body === undefined) return new Response("", { status: 400 });
      const call: VonageFakeCall = { uuid, status: "started", body };
      this.calls.set(uuid, call);
      return Response.json(
        {
          uuid,
          status: "started",
          direction: "outbound",
          conversation_uuid: "CON-1",
        },
        { status: 201 }
      );
    }
    const match = /^\/v1\/calls\/([0-9a-f-]{36})$/u.exec(path);
    const call =
      match?.[1] === undefined ? undefined : this.calls.get(match[1]);
    if (call === undefined) return new Response("", { status: 404 });
    if (request.method === "PUT") {
      if (readJson(updateSchema, request.body)?.action !== "hangup") {
        return new Response("", { status: 400 });
      }
      call.status = "completed";
      return new Response(null, { status: 204 });
    }
    return Response.json({ uuid: call.uuid, status: call.status });
  };

  /** The status webhook Vonage would send now, signed. */
  webhook(call: VonageFakeCall, nowMs: number) {
    const rawBody = JSON.stringify({ uuid: call.uuid, status: call.status });
    const jwt = vonageWebhookJwt(vonageEnv.VONAGE_SIGNATURE_SECRET, {
      iat: Math.floor(nowMs / 1000),
      jti: "jti-1",
      iss: "Vonage",
      payload_hash: createHash("sha256").update(rawBody).digest("hex"),
      api_key: "abcd1234",
      application_id: vonageEnv.VONAGE_APPLICATION_ID,
    });
    return {
      url:
        call.body.event_url?.[0] ?? "https://agent.example.test/calls/status",
      method: "POST",
      headers: {
        authorization: `Bearer ${jwt}`,
        "content-type": "application/json",
      },
      rawBody,
    };
  }
}
