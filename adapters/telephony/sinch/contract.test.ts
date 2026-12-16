import type { DialRequest } from "@core/ports/telephony";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { describeTelephonyContract } from "@tests/helpers/telephony/contract";
import { sinchTelephonyDefinition } from "./definition";
import { FakeSinch, sinchEnv } from "./tests/fake";

const definition = sinchTelephonyDefinition();
const respond = new FakeSinch().respond;
const dial: DialRequest = {
  to: "+14155550123",
  connectTo: { kind: "sip", uri: "sip:agent@sip.agent.example.test" },
  ringSeconds: 30,
  maxSeconds: 600,
  disclosure: "Hi, this is Ava, an AI assistant calling on behalf of Sam Lee.",
};

describeTelephonyContract("sinch", {
  definition,
  env: sinchEnv,
  expectedHosts: ["calling.api.sinch.com"],
  respond,
  dial,
});

describeAdapterContract("sinch-telephony", {
  definition,
  env: sinchEnv,
  hosts: ["calling.api.sinch.com"],
  respond,
  // Midday in India, inside every provider's calling hours.
  now: Date.parse("2026-11-14T06:30:00Z"),
  exercise: (port, ctl) => port.dial(dial, ctl),
});
