import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fakeTelephony } from "@tests/helpers/fake-telephony";
import { plivoTelephonyDefinition } from "../definition";

const env = {
  PLIVO_AUTH_ID: "MAXXXXXXXXXXXXXXXXXX",
  PLIVO_AUTH_TOKEN: "test-token",
  PLIVO_PHONE_NUMBER: "+912240009999",
  PLIVO_ANSWER_URL: "https://agent.example/calls/answer/plivo",
};
const uuid = "0f4c3a2e-1111-4a5b-9c8d-123456789abc";

describe("Plivo", () => {
  it("dials with from, to and the answer URL as JSON, and names the call by its request until answered", async () => {
    const fake = fakeTelephony(() =>
      Response.json(
        { message: "call fired", request_uuid: uuid, api_id: "x" },
        { status: 201 }
      )
    );
    const port = plivoTelephonyDefinition.create(fake.deps(env));
    const call = await port.dial(
      {
        to: "+912240001234",
        connectTo: { kind: "sip", uri: "sip:agent@sip.example" },
        statusUrl: "https://agent.example/calls/status/plivo",
        ringSeconds: 30,
        maxSeconds: 300,
      },
      fake.ctl
    );
    expect(call).toEqual({ providerCallId: `req:${uuid}`, status: "queued" });
    expect(fake.seen[0]?.url.pathname).toBe(
      `/v1/Account/${env.PLIVO_AUTH_ID}/Call/`
    );
    expect(fake.seen[0]?.json).toMatchObject({
      from: "912240009999",
      to: "912240001234",
      answer_url: env.PLIVO_ANSWER_URL,
      ring_timeout: 30,
      time_limit: 300,
      hangup_url: "https://agent.example/calls/status/plivo",
    });
    await port.hangUp(call.providerCallId, fake.ctl);
    expect(fake.seen[1]).toMatchObject({ method: "DELETE" });
    expect(fake.seen[1]?.url.pathname).toBe(
      `/v1/Account/${env.PLIVO_AUTH_ID}/Request/${uuid}/`
    );
    await port.hangUp(uuid, fake.ctl);
    expect(fake.seen[2]?.url.pathname).toBe(
      `/v1/Account/${env.PLIVO_AUTH_ID}/Call/${uuid}/`
    );
  });

  it("checks V3 signatures with the nonce, against any of several tokens' signatures", () => {
    const port = plivoTelephonyDefinition.create(
      fakeTelephony(() => new Response()).deps(env)
    );
    const url = "https://agent.example/calls/status/plivo";
    const rawBody = `To=912240001234&CallUUID=${uuid}&CallStatus=completed`;
    const nonce = "12345678901234567890";
    const good = createHmac("sha256", env.PLIVO_AUTH_TOKEN)
      .update(
        `${url}.CallStatuscompletedCallUUID${uuid}To912240001234.${nonce}`
      )
      .digest("base64");
    const hook = {
      url,
      method: "POST",
      headers: {
        "x-plivo-signature-v3": `other==,${good}`,
        "x-plivo-signature-v3-nonce": nonce,
      },
      rawBody,
    };
    expect(port.verifyWebhook(hook, 0)).toBe(true);
    expect(port.readStatus(hook)).toEqual({
      providerCallId: uuid,
      status: "completed",
    });
    expect(
      port.verifyWebhook(
        {
          ...hook,
          headers: { ...hook.headers, "x-plivo-signature-v3-nonce": "1" },
        },
        0
      )
    ).toBe(false);
  });

  it("needs an answer URL before it dials", async () => {
    const fake = fakeTelephony(() => Response.json({}));
    const port = plivoTelephonyDefinition.create(
      fake.deps({ ...env, PLIVO_ANSWER_URL: "" })
    );
    await expect(
      port.dial(
        {
          to: "+912240001234",
          connectTo: { kind: "sip", uri: "sip:a@b" },
          ringSeconds: 30,
          maxSeconds: 60,
        },
        fake.ctl
      )
    ).rejects.toMatchObject({ code: "telephony.missing_key" });
    expect(fake.seen).toEqual([]);
  });
});
