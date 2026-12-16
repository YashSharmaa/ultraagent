import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fakeTelephony } from "@tests/helpers/fake-telephony";
import { telnyxTelephonyDefinition } from "../definition";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const rawPublic = publicKey
  .export({ format: "der", type: "spki" })
  .subarray(12)
  .toString("base64");
const env = {
  TELNYX_API_KEY: "test-key",
  TELNYX_CONNECTION_ID: "1234567890",
  TELNYX_PHONE_NUMBER: "+15005550007",
  TELNYX_PUBLIC_KEY: rawPublic,
};
const id = "v3:abcdefgh12345678";

describe("Telnyx", () => {
  it("dials on the Call Control application, carries the target in client_state and transfers on answer", async () => {
    const fake = fakeTelephony(() =>
      Response.json({ data: { call_control_id: id } })
    );
    const port = telnyxTelephonyDefinition.create(fake.deps(env));
    const call = await port.dial(
      {
        to: "+14155550100",
        connectTo: { kind: "sip", uri: "sip:agent@sip.example" },
        ringSeconds: 30,
        maxSeconds: 300,
      },
      fake.ctl
    );
    expect(call.providerCallId).toBe(id);
    expect(fake.seen[0]?.authorization).toBe("Bearer test-key");
    expect(fake.seen[0]?.json).toMatchObject({
      connection_id: "1234567890",
      to: "+14155550100",
      from: "+15005550007",
      time_limit_secs: 300,
    });
    const clientState = z.string().parse(fake.seen[0]?.json?.client_state);
    const rawBody = JSON.stringify({
      data: {
        event_type: "call.answered",
        payload: { call_control_id: id, client_state: clientState },
      },
    });
    await port.continueOnAnswer?.(
      { url: "https://agent.example/t", method: "POST", headers: {}, rawBody },
      fake.ctl
    );
    expect(fake.seen[1]?.url.pathname).toBe(
      `/v2/calls/${encodeURIComponent(id)}/actions/transfer`
    );
    expect(fake.seen[1]?.json).toEqual({ to: "sip:agent@sip.example" });
    await port.hangUp(id, fake.ctl);
    expect(fake.seen[2]?.url.pathname).toBe(
      `/v2/calls/${encodeURIComponent(id)}/actions/hangup`
    );
  });

  it("checks Ed25519 signatures over timestamp|body, inside five minutes", () => {
    const port = telnyxTelephonyDefinition.create(
      fakeTelephony(() => new Response()).deps(env)
    );
    const now = 1_763_000_000_000;
    const timestamp = String(now / 1000);
    const rawBody = JSON.stringify({
      data: { event_type: "call.hangup", payload: { call_control_id: id } },
    });
    const signature = sign(
      null,
      Buffer.from(`${timestamp}|${rawBody}`),
      privateKey
    ).toString("base64");
    const hook = {
      url: "https://agent.example/t",
      method: "POST",
      headers: {
        "telnyx-signature-ed25519": signature,
        "telnyx-timestamp": timestamp,
      },
      rawBody,
    };
    expect(port.verifyWebhook(hook, now)).toBe(true);
    expect(port.readStatus(hook)).toEqual({
      providerCallId: id,
      status: "completed",
    });
    expect(port.verifyWebhook(hook, now + 301_000)).toBe(false);
    expect(
      port.verifyWebhook(
        { ...hook, rawBody: rawBody.replace("hangup", "answered") },
        now
      )
    ).toBe(false);
  });
});
