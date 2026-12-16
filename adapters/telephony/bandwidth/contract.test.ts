import type { DialRequest } from "@core/ports/telephony";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { describeTelephonyContract } from "@tests/helpers/telephony/contract";
import { bandwidthTelephonyDefinition } from "./definition";
import { FakeBandwidth, bandwidthEnv } from "./tests/fake";

const definition = bandwidthTelephonyDefinition();
const respond = new FakeBandwidth().respond;
const dial: DialRequest = {
  to: "+19195550123",
  connectTo: {
    kind: "stream",
    url: "wss://agent.example.test/media/bandwidth",
  },
  ringSeconds: 30,
  maxSeconds: 600,
  disclosure: "Hi, this is Ava, an AI assistant calling on behalf of Sam Lee.",
};

describeTelephonyContract("bandwidth", {
  definition,
  env: bandwidthEnv,
  expectedHosts: ["api.bandwidth.com", "voice.bandwidth.com"],
  respond,
  dial,
});

describeAdapterContract("bandwidth-telephony", {
  definition,
  env: bandwidthEnv,
  hosts: ["api.bandwidth.com", "voice.bandwidth.com"],
  respond,
  // Midday in India, inside every provider's calling hours.
  now: Date.parse("2026-11-14T06:30:00Z"),
  exercise: (port, ctl) => port.dial(dial, ctl),
});
