import type { DialRequest } from "@core/ports/telephony";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { describeTelephonyContract } from "@tests/helpers/telephony/contract";
import { ozonetelTelephonyDefinition } from "./definition";
import { FakeOzonetel, ozonetelEnv } from "./tests/fake";

const definition = ozonetelTelephonyDefinition();
const respond = new FakeOzonetel().respond;
const dial: DialRequest = {
  to: "+919876543210",
  connectTo: {
    kind: "stream",
    url: "wss://agent.example.test/media/ozonetel",
  },
  ringSeconds: 30,
  maxSeconds: 600,
  disclosure: "Hi, this is Ava, an AI assistant calling on behalf of Sam Lee.",
};

describeTelephonyContract("ozonetel", {
  definition,
  env: ozonetelEnv,
  expectedHosts: ["in1-cpaas.ozonetel.com", "in-ccaas.ozonetel.com"],
  respond,
  dial,
});

describeAdapterContract("ozonetel-telephony", {
  definition,
  env: ozonetelEnv,
  hosts: ["in1-cpaas.ozonetel.com", "in-ccaas.ozonetel.com"],
  respond,
  // Midday in India, inside every provider's calling hours.
  now: Date.parse("2026-11-14T06:30:00Z"),
  exercise: (port, ctl) => port.dial(dial, ctl),
});
