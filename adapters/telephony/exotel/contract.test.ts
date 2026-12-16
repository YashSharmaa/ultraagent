import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { exotelTelephonyDefinition } from "./definition";

describeAdapterContract("exotel-telephony", {
  definition: exotelTelephonyDefinition,
  env: {
    EXOTEL_ACCOUNT_SID: "exampleaccount1",
    EXOTEL_API_KEY: "test-key",
    EXOTEL_API_TOKEN: "test-token",
    EXOTEL_PHONE_NUMBER: "+918047000000",
    EXOTEL_SUBDOMAIN: "api.in.exotel.com",
    EXOTEL_WEBHOOK_TOKEN: "hook-secret",
  },
  expectedHost: "api.in.exotel.com",
  respond: () =>
    Response.json({
      Call: { Sid: "b6cfaf0a8f8c4bc29f5e5f1c2a7d1234", Status: "in-progress" },
    }),
  async exercise(port, ctl) {
    await port.dial(
      {
        to: "+912240001234",
        connectTo: { kind: "number", number: "+919800000000" },
        statusUrl: "https://agent.example/calls/status/exotel",
        ringSeconds: 30,
        maxSeconds: 300,
      },
      ctl
    );
  },
});
