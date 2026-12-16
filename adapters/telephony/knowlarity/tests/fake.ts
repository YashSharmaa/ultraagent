/**
 * A fake of Knowlarity's click-to-call as its partners document it: `makecall` with both keys,
 * answering with a call id, then the first leg (the call agent's number) rung before the
 * second, and the call record posted to the dashboard's webhook when the bridge drops.
 */
import { z } from "zod";
import type { WireRequest } from "@tests/helpers/telephony/contract";

export const knowlarityEnv = {
  KNOWLARITY_API_KEY: "x-api-key-for-tests",
  KNOWLARITY_SR_API_KEY: "sr-api-key-for-tests",
  KNOWLARITY_PHONE_NUMBER: "+918929700000",
  KNOWLARITY_WEBHOOK_TOKEN: "knowlarity-webhook-token-for-tests",
};

const knowlarityWebhookUrl = `https://agent.example.test/calls/knowlarity/status?token=${knowlarityEnv.KNOWLARITY_WEBHOOK_TOKEN}`;

const makeCallSchema = z.looseObject({
  k_number: z.string(),
  agent_number: z.string(),
  customer_number: z.string(),
});

function readMakeCall(text: string) {
  try {
    return makeCallSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export interface KnowlarityFakeCall {
  readonly callId: string;
  readonly body: z.infer<typeof makeCallSchema>;
}

export class FakeKnowlarity {
  readonly calls: KnowlarityFakeCall[] = [];

  respond = (request: WireRequest): Response => {
    const url = new URL(request.url);
    if (
      request.headers["x-api-key"] !== knowlarityEnv.KNOWLARITY_API_KEY ||
      request.headers.authorization !== knowlarityEnv.KNOWLARITY_SR_API_KEY
    ) {
      return Response.json({ message: "Forbidden" }, { status: 403 });
    }
    if (
      request.method === "POST" &&
      url.pathname === "/Basic/v1/account/call/makecall"
    ) {
      const body = readMakeCall(request.body);
      if (body?.k_number !== knowlarityEnv.KNOWLARITY_PHONE_NUMBER) {
        return Response.json(
          { error: { message: "Invalid k_number" } },
          { status: 400 }
        );
      }
      const callId = `29ecc330-a617-4529-ac19-ffe0dcacd7${String(this.calls.length).padStart(2, "0")}`;
      this.calls.push({ callId, body });
      return Response.json({
        success: {
          status: "success",
          message: "Call successfully placed",
          call_id: callId,
        },
      });
    }
    return new Response("", { status: 404 });
  };

  record(call: KnowlarityFakeCall, status: string) {
    return {
      url: knowlarityWebhookUrl,
      method: "POST",
      headers: { "content-type": "application/json" },
      rawBody: JSON.stringify({
        call_id: call.callId,
        call_status: status,
        agent_number: call.body.agent_number,
        customer_number: call.body.customer_number,
      }),
    };
  }
}
