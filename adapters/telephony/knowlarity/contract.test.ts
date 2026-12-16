import type { DialRequest } from "@core/ports/telephony";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { describeTelephonyContract } from "@tests/helpers/telephony/contract";
import { knowlarityTelephonyDefinition } from "./definition";
import { FakeKnowlarity, knowlarityEnv } from "./tests/fake";

const definition = knowlarityTelephonyDefinition();
const respond = new FakeKnowlarity().respond;
const dial: DialRequest = {
  to: "+919826000000",
  connectTo: { kind: "number", number: "+918039000000" },
  ringSeconds: 30,
  maxSeconds: 600,
  disclosure: "Hi, this is Ava, an AI assistant calling on behalf of Sam Lee.",
};

describeTelephonyContract("knowlarity", {
  definition,
  env: knowlarityEnv,
  expectedHosts: ["kpi.knowlarity.com"],
  respond,
  dial,
});

describeAdapterContract("knowlarity-telephony", {
  definition,
  env: knowlarityEnv,
  hosts: ["kpi.knowlarity.com"],
  respond,
  // Midday in India, inside every provider's calling hours.
  now: Date.parse("2026-11-14T06:30:00Z"),
  exercise: (port, ctl) => port.dial(dial, ctl),
});
