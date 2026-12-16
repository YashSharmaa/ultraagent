import { describe, expect, it } from "vitest";
import { fakeTelephony } from "@tests/helpers/fake-telephony";
import { sipTrunkTelephonyDefinition } from "../definition";
import { trunkSettings } from "../port";

describe("a generic SIP trunk", () => {
  it("holds checked settings, TLS by default, and leaves dialling to the call agent", async () => {
    expect(
      trunkSettings({ SIP_TRUNK_ADDRESS: "sip.carrier.example:5061" })
    ).toMatchObject({
      address: "sip.carrier.example:5061",
      transport: "tls",
      mediaEncryption: "required",
    });
    expect(() =>
      trunkSettings({ SIP_TRUNK_ADDRESS: "evil.example/path@x" })
    ).toThrow("SIP_TRUNK_ADDRESS is not a host and port.");
    expect(() =>
      trunkSettings({
        SIP_TRUNK_ADDRESS: "a.example",
        SIP_TRUNK_TRANSPORT: "udp",
      })
    ).toThrow("SIP_TRUNK_TRANSPORT is tls or tcp.");
    const fake = fakeTelephony(() => new Response());
    const port = sipTrunkTelephonyDefinition.create(fake.deps({}));
    await expect(
      port.dial(
        {
          to: "+14155550100",
          connectTo: { kind: "sip", uri: "sip:a@b" },
          ringSeconds: 1,
          maxSeconds: 1,
        },
        fake.ctl
      )
    ).rejects.toMatchObject({ code: "adapter.unsupported" });
    expect(
      port.verifyWebhook(
        { url: "https://x", method: "POST", headers: {}, rawBody: "" },
        0
      )
    ).toBe(false);
    expect(fake.seen).toEqual([]);
  });

  it("names no vendor nobody chose, and is off until configured", () => {
    expect(sipTrunkTelephonyDefinition.handling.vendor.legalEntity).toBe(
      "Not chosen"
    );
    expect(sipTrunkTelephonyDefinition.availability({}).available).toBe(false);
  });
});
