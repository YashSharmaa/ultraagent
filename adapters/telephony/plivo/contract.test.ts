import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { plivoTelephonyDefinition } from "./definition";

describeAdapterContract("plivo-telephony", {
  definition: plivoTelephonyDefinition,
  env: {
    PLIVO_AUTH_ID: "MAXXXXXXXXXXXXXXXXXX",
    PLIVO_AUTH_TOKEN: "test-token",
    PLIVO_PHONE_NUMBER: "+912240009999",
    PLIVO_ANSWER_URL: "https://agent.example/calls/answer/plivo",
  },
  expectedHost: "api.plivo.com",
  respond: () =>
    Response.json(
      {
        message: "call fired",
        request_uuid: "0f4c3a2e-1111-4a5b-9c8d-123456789abc",
        api_id: "x",
      },
      { status: 201 }
    ),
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
