import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fakeTelephony } from "@tests/helpers/fake-telephony";
import { twilioTelephonyDefinition } from "../definition";
import { twilioSignature } from "../port";

const env = {
  TWILIO_ACCOUNT_SID: "AC11111111111111111111111111111111",
  TWILIO_AUTH_TOKEN: "test-token",
  TWILIO_PHONE_NUMBER: "+15005550006",
};
const sid = `CA${"a".repeat(32)}`;

describe("Twilio", () => {
  it("is off until its keys and a number exist", () => {
    expect(twilioTelephonyDefinition.availability({})).toMatchObject({
      available: false,
      missingEnv: [
        "TWILIO_ACCOUNT_SID",
        "TWILIO_AUTH_TOKEN",
        "TWILIO_PHONE_NUMBER",
      ],
    });
  });

  it("dials with To, From, inline TwiML to the agent's SIP address, limits and no recording", async () => {
    const fake = fakeTelephony(() => Response.json({ sid, status: "queued" }));
    const port = twilioTelephonyDefinition.create(fake.deps(env));
    const call = await port.dial(
      {
        to: "+14155550100",
        connectTo: {
          kind: "sip",
          uri: "sip:agent@sip.example:5061;transport=tls",
        },
        statusUrl: "https://agent.example/calls/status",
        ringSeconds: 30,
        maxSeconds: 300,
      },
      fake.ctl
    );
    expect(call).toEqual({ providerCallId: sid, status: "queued" });
    const [request] = fake.seen;
    expect(request?.url.pathname).toBe(
      `/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Calls.json`
    );
    expect(request?.authorization).toBe(
      `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64")}`
    );
    expect(request?.form?.get("Twiml")).toBe(
      "<Response><Dial><Sip>sip:agent@sip.example:5061;transport=tls</Sip></Dial></Response>"
    );
    expect(request?.form?.get("Record")).toBe("false");
    expect(request?.form?.get("TimeLimit")).toBe("300");
    expect(request?.form?.getAll("StatusCallbackEvent")).toEqual([
      "initiated",
      "ringing",
      "answered",
      "completed",
    ]);
  });

  it("hangs up by setting Status=completed on the call", async () => {
    const fake = fakeTelephony(() =>
      Response.json({ sid, status: "completed" })
    );
    const port = twilioTelephonyDefinition.create(fake.deps(env));
    await port.hangUp(sid, fake.ctl);
    expect(fake.seen[0]?.url.pathname).toMatch(
      new RegExp(`/Calls/${sid}\\.json$`, "u")
    );
    expect(fake.seen[0]?.form?.get("Status")).toBe("completed");
    await expect(port.hangUp("../../evil", fake.ctl)).rejects.toMatchObject({
      code: "telephony.bad_call",
    });
  });

  it("accepts only a webhook signed with the auth token, over the exact URL and sorted parameters", () => {
    const port = twilioTelephonyDefinition.create(
      fakeTelephony(() => new Response()).deps(env)
    );
    const url = "https://agent.example/calls/status?leg=1";
    const rawBody =
      "CallStatus=completed&CallSid=" + sid + "&From=%2B15005550006";
    const signature = twilioSignature(
      env.TWILIO_AUTH_TOKEN,
      url,
      new URLSearchParams(rawBody)
    );
    // Twilio's documented example string: URL then each sorted name and value.
    expect(signature).toBe(
      createHmac("sha1", env.TWILIO_AUTH_TOKEN)
        .update(`${url}CallSid${sid}CallStatuscompletedFrom+15005550006`)
        .digest("base64")
    );
    const hook = {
      url,
      method: "POST",
      headers: { "x-twilio-signature": signature },
      rawBody,
    };
    expect(port.verifyWebhook(hook, 0)).toBe(true);
    expect(port.readStatus(hook)).toEqual({
      providerCallId: sid,
      status: "completed",
    });
    expect(
      port.verifyWebhook(
        { ...hook, rawBody: rawBody.replace("completed", "busy") },
        0
      )
    ).toBe(false);
    expect(port.verifyWebhook({ ...hook, headers: {} }, 0)).toBe(false);
  });

  it("answers an inbound call by handing it to the agent's SIP address, escaped", () => {
    const port = twilioTelephonyDefinition.create(
      fakeTelephony(() => new Response()).deps(env)
    );
    expect(
      port.answerInbound({ sipUri: "sip:a@b.example?x=1&y=<2>" }).body
    ).toContain("<Sip>sip:a@b.example?x=1&amp;y=&lt;2&gt;</Sip>");
  });
});
