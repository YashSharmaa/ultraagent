import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { telnyxTelephonyDefinition } from "./definition";

describeAdapterContract("telnyx-telephony", {
  definition: telnyxTelephonyDefinition,
  env: {
    TELNYX_API_KEY: "test-key",
    TELNYX_CONNECTION_ID: "1234567890",
    TELNYX_PHONE_NUMBER: "+15005550007",
    TELNYX_PUBLIC_KEY: "dGVzdC1wdWJsaWMta2V5LXRoaXJ0eS10d28tYnl0ZXM=",
  },
  expectedHost: "api.telnyx.com",
  respond: () =>
    Response.json({ data: { call_control_id: "v3:abcdefgh12345678" } }),
  async exercise(port, ctl) {
    await port.dial(
      {
        to: "+14155550100",
        connectTo: { kind: "sip", uri: "sip:agent@sip.example" },
        statusUrl: "https://agent.example/calls/status",
        ringSeconds: 30,
        maxSeconds: 300,
      },
      ctl
    );
  },
});
