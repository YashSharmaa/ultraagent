import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { sipTrunkTelephonyDefinition } from "./definition";

describeAdapterContract("sip-trunk-telephony", {
  definition: sipTrunkTelephonyDefinition,
  env: {
    SIP_TRUNK_ADDRESS: "sip.carrier.example:5061",
    SIP_TRUNK_USERNAME: "trunk-user",
    SIP_TRUNK_PASSWORD: "trunk-password",
    SIP_TRUNK_PHONE_NUMBER: "+14155550199",
  },
  noVendor:
    "A bare trunk has no interface to call: the call agent places and ends calls over it.",
  respond: () => new Response(null, { status: 500 }),
  async exercise(port, ctl) {
    await port
      .dial(
        {
          to: "+14155550100",
          connectTo: { kind: "sip", uri: "sip:agent@sip.example" },
          ringSeconds: 30,
          maxSeconds: 300,
        },
        ctl
      )
      .catch(() => undefined);
  },
});
