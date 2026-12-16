/**
 * Any SIP trunk: a carrier that gives an address, digest credentials and numbers and nothing else
 * (Vonage, Bandwidth, an Indian operator's trunk, a company's own PBX). There is no API to ring
 * through: the call agent places and ends calls over the trunk itself, and inbound calls reach it
 * by the trunk's own routing. What this adapter holds is the trunk's settings, checked, for the
 * call agent's phone number import (`trunkSettings`), with TLS and SRTP unless the operator says
 * the carrier cannot.
 */
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { TelephonyPort } from "@core/ports/telephony";

const transports: ReadonlyMap<string, "tls" | "tcp"> = new Map([
  ["tls", "tls"],
  ["tcp", "tcp"],
]);

function unsupported(what: string) {
  return Promise.reject(new PortUnsupportedError("sip-trunk-telephony", what));
}

export function trunkSettings(env: AdapterDeps["env"]) {
  const address = env.SIP_TRUNK_ADDRESS?.trim() ?? "";
  // A host name or address and an optional port, nothing that could carry a path or a user.
  if (!/^[a-z0-9.-]+(?::\d{2,5})?$/iu.test(address)) {
    throw new PortError(
      "telephony.bad_trunk",
      "SIP_TRUNK_ADDRESS is not a host and port."
    );
  }
  const wanted = env.SIP_TRUNK_TRANSPORT?.trim().toLowerCase();
  const transport = transports.get(
    wanted === undefined || wanted === "" ? "tls" : wanted
  );
  if (transport === undefined) {
    throw new PortError(
      "telephony.bad_trunk",
      "SIP_TRUNK_TRANSPORT is tls or tcp."
    );
  }
  return {
    address,
    transport,
    mediaEncryption:
      transport === "tls" ? ("required" as const) : ("disabled" as const),
    username: env.SIP_TRUNK_USERNAME?.trim() ?? "",
    number: env.SIP_TRUNK_PHONE_NUMBER?.trim() ?? "",
  };
}

export function createSipTrunkTelephony(deps: AdapterDeps): TelephonyPort {
  return {
    provider: "sip-trunk",
    agentLeg: "sip_trunk",
    number: deps.env.SIP_TRUNK_PHONE_NUMBER?.trim() ?? "",
    dial: () => unsupported("dialling outside the call agent"),
    hangUp: () => unsupported("ending a call outside the call agent"),
    status: () => unsupported("a call's status outside the call agent"),
    // A bare trunk sends no webhooks, so none is ever its own.
    verifyWebhook: () => false,
    readStatus: () => undefined,
    answerInbound() {
      throw new PortUnsupportedError(
        "sip-trunk-telephony",
        "answering with markup"
      );
    },
  };
}
