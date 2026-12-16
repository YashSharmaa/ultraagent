/**
 * A fake of Enfonica's Cloud Voice as its docs and `calls.proto` describe it: a JWT-bearer token
 * exchange checked against the service account's public key, create and get a call, VoiceML
 * requests to the handler URI, and state webhooks, each signed as Enfonica signs them.
 */
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { z } from "zod";
import { enfonicaSignature } from "../port";
import type { WireRequest } from "@tests/helpers/telephony/contract";

const keys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

export const enfonicaEnv = {
  ENFONICA_PROJECT: "agent-calls",
  ENFONICA_SERVICE_ACCOUNT_KEY: JSON.stringify({
    type: "service_account",
    project_id: "agent-calls",
    private_key_id: "key-1",
    private_key: keys.privateKey,
    client_email: "calls@agent-calls.iam.enfonica.com",
    token_uri: "https://oauth2.api.enfonica.com/token",
  }),
  ENFONICA_PHONE_NUMBER: "+61280000000",
  ENFONICA_VOICEML_URL: "https://agent.example.test/calls/enfonica/voiceml",
  ENFONICA_SIGNING_KEY: Buffer.from(
    Array.from({ length: 64 }, (_, index) => 63 - index)
  ).toString("base64"),
};

const createSchema = z.looseObject({
  to: z.string(),
  from: z.string(),
  options: z.looseObject({
    handlerUris: z.array(z.string()).min(1),
    stateUpdateUri: z.string().optional(),
  }),
});
const headerSchema = z.looseObject({
  alg: z.literal("RS256"),
  kid: z.literal("key-1"),
});
const claimsSchema = z.looseObject({
  iss: z.literal("calls@agent-calls.iam.enfonica.com"),
  aud: z.literal("https://oauth2.api.enfonica.com/token"),
  scope: z.literal("https://api.enfonica.com/auth/platform"),
});

function readJson<T extends z.ZodType>(schema: T, text: string) {
  try {
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export interface EnfonicaFakeCall {
  readonly name: string;
  state: string;
  readonly body: z.infer<typeof createSchema>;
}

function tokenRequestValid(body: string) {
  const form = new URLSearchParams(body);
  if (form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer")
    return false;
  const [head, claims, signature] = (form.get("assertion") ?? "").split(".");
  if (head === undefined || claims === undefined || signature === undefined)
    return false;
  return (
    readJson(headerSchema, Buffer.from(head, "base64url").toString()) !==
      undefined &&
    readJson(claimsSchema, Buffer.from(claims, "base64url").toString()) !==
      undefined &&
    verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      createPublicKey(keys.publicKey),
      Buffer.from(signature, "base64url")
    )
  );
}

export class FakeEnfonica {
  readonly calls: EnfonicaFakeCall[] = [];

  respond = (request: WireRequest): Response => {
    const url = new URL(request.url);
    if (url.hostname === "oauth2.api.enfonica.com") {
      return tokenRequestValid(request.body)
        ? Response.json({ access_token: "enfonica-token" })
        : Response.json(
            {
              error: "invalid_grant",
              error_description: "Invalid JWT signature",
            },
            { status: 400 }
          );
    }
    if (request.headers.authorization !== "Bearer enfonica-token")
      return new Response("", { status: 401 });
    if (
      request.method === "POST" &&
      url.pathname === "/v1beta1/projects/agent-calls/calls"
    ) {
      const body = readJson(createSchema, request.body);
      if (body === undefined) return new Response("", { status: 400 });
      const call: EnfonicaFakeCall = {
        name: `projects/agent-calls/calls/cl-${String(this.calls.length).padStart(6, "0")}`,
        state: "QUEUED",
        body,
      };
      this.calls.push(call);
      return Response.json({
        name: call.name,
        state: call.state,
        to: body.to,
        from: body.from,
      });
    }
    const call = this.calls.find(
      (item) => `/v1beta1/${item.name}` === url.pathname
    );
    if (request.method === "GET" && call !== undefined) {
      return Response.json({ name: call.name, state: call.state });
    }
    return new Response("", { status: 404 });
  };

  private signed(url: string, event: string, rawBody: string) {
    return {
      url,
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        "x-enfonica-event": event,
        "x-enfonica-signature": enfonicaSignature(
          enfonicaEnv.ENFONICA_SIGNING_KEY,
          url,
          event,
          rawBody
        ),
      },
      rawBody,
    };
  }

  /** The VoiceML request Enfonica makes to the handler when the call is answered. */
  voiceMlRequest(call: EnfonicaFakeCall) {
    return this.signed(
      call.body.options.handlerUris[0] ?? "",
      "CALL",
      JSON.stringify({ call: call.name })
    );
  }

  stateUpdate(call: EnfonicaFakeCall) {
    return this.signed(
      call.body.options.stateUpdateUri ?? "",
      "CALL_STATE_UPDATE",
      JSON.stringify({
        name: call.name,
        state: call.state,
        to: call.body.to,
        from: call.body.from,
      })
    );
  }
}
