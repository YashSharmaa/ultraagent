import { describe, expect, it } from "vitest";
import { fakeTelephony } from "@tests/helpers/fake-telephony";
import { exotelTelephonyDefinition } from "../definition";

const env = {
  EXOTEL_ACCOUNT_SID: "exampleaccount1",
  EXOTEL_API_KEY: "test-key",
  EXOTEL_API_TOKEN: "test-token",
  EXOTEL_PHONE_NUMBER: "+918047000000",
  EXOTEL_SUBDOMAIN: "api.in.exotel.com",
  EXOTEL_WEBHOOK_TOKEN: "hook-secret",
};
const callSid = "b6cfaf0a8f8c4bc29f5e5f1c2a7d1234";

describe("Exotel", () => {
  it("joins two numbers through Calls/connect, form-encoded, on the account's cluster, with no recording", async () => {
    const fake = fakeTelephony(() =>
      Response.json({ Call: { Sid: callSid, Status: "in-progress" } })
    );
    const port = exotelTelephonyDefinition.create(fake.deps(env));
    const call = await port.dial(
      {
        to: "+912240001234",
        connectTo: { kind: "number", number: "+919800000000" },
        statusUrl:
          "https://agent.example/calls/status/exotel?token=hook-secret",
        ringSeconds: 30,
        maxSeconds: 300,
      },
      fake.ctl
    );
    expect(call).toEqual({ providerCallId: callSid, status: "in_progress" });
    expect(fake.seen[0]?.url.host).toBe("api.in.exotel.com");
    expect(fake.seen[0]?.url.pathname).toBe(
      `/v1/Accounts/${env.EXOTEL_ACCOUNT_SID}/Calls/connect.json`
    );
    expect(Object.fromEntries(fake.seen[0]?.form ?? [])).toMatchObject({
      From: "+912240001234",
      To: "+919800000000",
      CallerId: "+918047000000",
      TimeLimit: "300",
      Record: "false",
    });
  });

  it("cannot join a SIP address or end a call in progress, and says so", async () => {
    const fake = fakeTelephony(() => Response.json({}));
    const port = exotelTelephonyDefinition.create(fake.deps(env));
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
    ).rejects.toMatchObject({ code: "adapter.unsupported" });
    await expect(port.hangUp(callSid, fake.ctl)).rejects.toMatchObject({
      code: "adapter.unsupported",
    });
    expect(fake.seen).toEqual([]);
  });

  it("takes a webhook only with our secret token in its address, and refuses a host that is not Exotel's", async () => {
    const fake = fakeTelephony(() => Response.json({}));
    const port = exotelTelephonyDefinition.create(fake.deps(env));
    const rawBody = JSON.stringify({ CallSid: callSid, Status: "completed" });
    const hook = {
      url: "https://agent.example/calls/status/exotel?token=hook-secret",
      method: "POST",
      headers: {},
      rawBody,
    };
    expect(port.verifyWebhook(hook, 0)).toBe(true);
    expect(port.readStatus(hook)).toEqual({
      providerCallId: callSid,
      status: "completed",
    });
    expect(
      port.verifyWebhook(
        {
          ...hook,
          url: "https://agent.example/calls/status/exotel?token=guess",
        },
        0
      )
    ).toBe(false);
    const evil = exotelTelephonyDefinition.create(
      fake.deps({ ...env, EXOTEL_SUBDOMAIN: "evil.example" })
    );
    await expect(evil.status(callSid, fake.ctl)).rejects.toMatchObject({
      code: "telephony.bad_host",
    });
  });
});
