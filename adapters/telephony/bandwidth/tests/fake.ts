/**
 * A fake of Bandwidth's Voice API v2 and OAuth token endpoint as documented: client credentials
 * for a bearer token, create, get and update a call, and callbacks carrying the basic-auth
 * credentials set on the call, as Bandwidth sends them.
 */
import { z } from "zod";
import type { JsonObject } from "@core/control-plane/types";
import type { WireRequest } from "@tests/helpers/telephony/contract";

export const bandwidthEnv = {
  BANDWIDTH_ACCOUNT_ID: "9900000",
  BANDWIDTH_CLIENT_ID: "client-id-for-tests",
  BANDWIDTH_CLIENT_SECRET: "client-secret-for-tests",
  BANDWIDTH_APPLICATION_ID: "04e88489-df02-4e34-a0ee-27a91849555f",
  BANDWIDTH_PHONE_NUMBER: "+19195550100",
  BANDWIDTH_ANSWER_URL: "https://agent.example.test/calls/bandwidth/answer",
  BANDWIDTH_CALLBACK_PASSWORD: "callback-password-for-tests",
};

const createSchema = z.looseObject({
  to: z.string(),
  from: z.string(),
  answerUrl: z.string(),
  username: z.string(),
  password: z.string(),
  disconnectUrl: z.string().optional(),
});
const updateSchema = z.looseObject({ state: z.string() });

function readJson<T extends z.ZodType>(schema: T, text: string) {
  try {
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export interface BandwidthFakeCall {
  readonly callId: string;
  state: "initiated" | "answered" | "disconnected";
  disconnectCause?: string;
  readonly body: z.infer<typeof createSchema>;
}

export class FakeBandwidth {
  readonly calls = new Map<string, BandwidthFakeCall>();
  tokens = 0;
  onHangUp: (call: BandwidthFakeCall) => void = () => undefined;

  respond = (request: WireRequest): Response => {
    const url = new URL(request.url);
    if (
      url.hostname === "api.bandwidth.com" &&
      url.pathname === "/api/v1/oauth2/token"
    ) {
      const expected = `Basic ${Buffer.from(`${bandwidthEnv.BANDWIDTH_CLIENT_ID}:${bandwidthEnv.BANDWIDTH_CLIENT_SECRET}`).toString("base64")}`;
      if (request.headers.authorization !== expected)
        return new Response("", { status: 401 });
      if (
        new URLSearchParams(request.body).get("grant_type") !==
        "client_credentials"
      ) {
        return new Response("", { status: 400 });
      }
      this.tokens += 1;
      return Response.json({
        access_token: "bw-token",
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    if (request.headers.authorization !== "Bearer bw-token")
      return new Response("", { status: 401 });
    const base = `/api/v2/accounts/${bandwidthEnv.BANDWIDTH_ACCOUNT_ID}/calls`;
    if (request.method === "POST" && url.pathname === base) {
      const callId = `c-15ac29a2-1331029c-2cb0-4a07-b215-b22865662d${String(this.calls.size).padStart(2, "0")}`;
      const body = readJson(createSchema, request.body);
      if (body === undefined) return new Response("", { status: 400 });
      const call: BandwidthFakeCall = { callId, state: "initiated", body };
      this.calls.set(callId, call);
      return Response.json(
        { callId, accountId: bandwidthEnv.BANDWIDTH_ACCOUNT_ID },
        { status: 201 }
      );
    }
    const id = url.pathname.startsWith(`${base}/`)
      ? url.pathname.slice(base.length + 1)
      : "";
    const call = this.calls.get(id);
    if (call === undefined) return new Response("", { status: 404 });
    if (request.method === "POST") {
      if (readJson(updateSchema, request.body)?.state !== "completed") {
        return new Response("", { status: 400 });
      }
      call.state = "disconnected";
      call.disconnectCause = "hangup";
      this.onHangUp(call);
      return new Response(null, { status: 200 });
    }
    const answer: JsonObject = { callId: call.callId, state: call.state };
    if (call.disconnectCause !== undefined)
      answer.disconnectCause = call.disconnectCause;
    return Response.json(answer);
  };

  /** A callback as Bandwidth sends it, with the credentials the call was created with. */
  callback(call: BandwidthFakeCall, url: string, body: JsonObject) {
    return {
      url,
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${call.body.username}:${call.body.password}`).toString("base64")}`,
        "content-type": "application/json",
      },
      rawBody: JSON.stringify({
        callId: call.callId,
        accountId: bandwidthEnv.BANDWIDTH_ACCOUNT_ID,
        ...body,
      }),
    };
  }
}
