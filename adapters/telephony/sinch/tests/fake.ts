/**
 * A fake of Sinch's Voice API as its reference documents it: conference callouts, get call
 * result, kick everyone from a conference, each request's application signature checked, and
 * DiCE callbacks signed the same way.
 */
import { z } from "zod";
import { sinchSignature } from "../port";
import type { WireRequest } from "@tests/helpers/telephony/contract";

export const sinchEnv = {
  SINCH_APPLICATION_KEY: "ab".repeat(16),
  SINCH_APPLICATION_SECRET: Buffer.from("sinch-secret-for-tests").toString(
    "base64"
  ),
  SINCH_PHONE_NUMBER: "+14155550100",
};

const calloutSchema = z.looseObject({
  method: z.literal("conferenceCallout"),
  conferenceCallout: z.looseObject({
    cli: z.string(),
    destination: z.looseObject({ type: z.string(), endpoint: z.string() }),
    conferenceId: z.string(),
    custom: z.string(),
    greeting: z.string().optional(),
    maxDuration: z.number(),
  }),
});

function readCallout(text: string) {
  try {
    return calloutSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export interface SinchFakeLeg {
  readonly callId: string;
  readonly body: z.infer<typeof calloutSchema>["conferenceCallout"];
  status: "ONGOING" | "FINAL";
  result: "N/A" | "ANSWERED";
}

export class FakeSinch {
  readonly legs: SinchFakeLeg[] = [];
  readonly kicked: string[] = [];
  onKick: (conferenceId: string) => void = () => undefined;

  respond = (request: WireRequest): Response => {
    const url = new URL(request.url);
    const match = /^application ([^:]+):(.+)$/iu.exec(
      request.headers.authorization ?? ""
    );
    const timestamp = request.headers["x-timestamp"] ?? "";
    const expected = sinchSignature({
      secretBase64: sinchEnv.SINCH_APPLICATION_SECRET,
      method: request.method,
      body: request.body,
      contentType: request.headers["content-type"] ?? "",
      timestamp,
      path: url.pathname,
    });
    if (
      match?.[1] !== sinchEnv.SINCH_APPLICATION_KEY ||
      match[2] !== expected
    ) {
      return new Response("", { status: 401 });
    }
    if (request.method === "POST" && url.pathname === "/calling/v1/callouts") {
      const body = readCallout(request.body);
      if (body === undefined) return new Response("", { status: 400 });
      const callId = `adf92089-d9e8-4f14-a377-1e975f58${String(this.legs.length).padStart(4, "0")}`;
      this.legs.push({
        callId,
        body: body.conferenceCallout,
        status: "ONGOING",
        result: "N/A",
      });
      return Response.json({ callId });
    }
    const call = /^\/calling\/v1\/calls\/id\/(.+)$/u.exec(url.pathname)?.[1];
    if (request.method === "GET" && call !== undefined) {
      const leg = this.legs.find((item) => item.callId === call);
      if (leg === undefined) return new Response("", { status: 404 });
      return Response.json({
        callId: leg.callId,
        status: leg.status,
        result: leg.result,
        custom: leg.body.custom,
      });
    }
    const conference = /^\/calling\/v1\/conferences\/id\/(.+)$/u.exec(
      url.pathname
    )?.[1];
    if (request.method === "DELETE" && conference !== undefined) {
      this.kicked.push(conference);
      for (const leg of this.legs) {
        if (leg.body.conferenceId === conference) leg.status = "FINAL";
      }
      this.onKick(conference);
      return new Response(null, { status: 204 });
    }
    return new Response("", { status: 404 });
  };

  dice(leg: SinchFakeLeg, nowMs: number) {
    const rawBody = JSON.stringify({
      event: "dice",
      callid: leg.callId,
      conferenceId: leg.body.conferenceId,
      custom: leg.body.custom,
      result: leg.result,
      reason: "MANAGERHANGUP",
      timestamp: new Date(nowMs).toISOString(),
    });
    const url = "https://agent.example.test/calls/sinch/callback";
    const timestamp = new Date(nowMs).toISOString();
    const contentType = "application/json; charset=utf-8";
    const signature = sinchSignature({
      secretBase64: sinchEnv.SINCH_APPLICATION_SECRET,
      method: "POST",
      body: rawBody,
      contentType,
      timestamp,
      path: new URL(url).pathname,
    });
    return {
      url,
      method: "POST",
      headers: {
        authorization: `Application ${sinchEnv.SINCH_APPLICATION_KEY}:${signature}`,
        "x-timestamp": timestamp,
        "content-type": contentType,
      },
      rawBody,
    };
  }
}
