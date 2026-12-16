import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { twilioTelephonyDefinition } from "./definition";

describeAdapterContract("twilio-telephony", {
  definition: twilioTelephonyDefinition,
  env: {
    TWILIO_ACCOUNT_SID: "AC11111111111111111111111111111111",
    TWILIO_AUTH_TOKEN: "test-token",
    TWILIO_PHONE_NUMBER: "+15005550006",
  },
  expectedHost: "api.twilio.com",
  respond: () =>
    Response.json({ sid: `CA${"a".repeat(32)}`, status: "queued" }),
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
