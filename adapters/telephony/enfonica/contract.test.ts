import type { DialRequest } from "@core/ports/telephony";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { describeTelephonyContract } from "@tests/helpers/telephony/contract";
import { enfonicaTelephonyDefinition } from "./definition";
import { FakeEnfonica, enfonicaEnv } from "./tests/fake";

const definition = enfonicaTelephonyDefinition();
const respond = new FakeEnfonica().respond;
const dial: DialRequest = {
  to: "+61491570157",
  connectTo: { kind: "sip", uri: "sip:agent@sip.agent.example.test" },
  ringSeconds: 30,
  maxSeconds: 600,
  disclosure: "Hi, this is Ava, an AI assistant calling on behalf of Sam Lee.",
};

describeTelephonyContract("enfonica", {
  definition,
  env: enfonicaEnv,
  expectedHosts: ["oauth2.api.enfonica.com", "voice.api.enfonica.com"],
  respond,
  dial,
});

describeAdapterContract("enfonica-telephony", {
  definition,
  env: enfonicaEnv,
  hosts: ["oauth2.api.enfonica.com", "voice.api.enfonica.com"],
  respond,
  // Midday in India, inside every provider's calling hours.
  now: Date.parse("2026-11-14T06:30:00Z"),
  exercise: (port, ctl) => port.dial(dial, ctl),
});
