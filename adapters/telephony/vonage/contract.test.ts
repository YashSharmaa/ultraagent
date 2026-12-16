import type { DialRequest } from "@core/ports/telephony";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { describeTelephonyContract } from "@tests/helpers/telephony/contract";
import { vonageTelephonyDefinition } from "./definition";
import { FakeVonage, vonageEnv } from "./tests/fake";

const fake = new FakeVonage();

const definition = vonageTelephonyDefinition();
const respond = fake.respond;
const dial: DialRequest = {
  to: "+14155550123",
  connectTo: { kind: "stream", url: "wss://agent.example.test/media/vonage" },
  ringSeconds: 30,
  maxSeconds: 600,
  disclosure: "Hi, this is Ava, an AI assistant calling on behalf of Sam Lee.",
};

describeTelephonyContract("vonage", {
  definition,
  env: vonageEnv,
  expectedHosts: ["api.nexmo.com"],
  respond,
  dial,
});

describeAdapterContract("vonage-telephony", {
  definition,
  env: vonageEnv,
  hosts: ["api.nexmo.com"],
  respond,
  // Midday in India, inside every provider's calling hours.
  now: Date.parse("2026-11-14T06:30:00Z"),
  exercise: (port, ctl) => port.dial(dial, ctl),
});
