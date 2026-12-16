/**
 * Why a model route moved off its first adapter to the next one in its chain (decision BM4): the
 * founders' stack sends its routes to OpenAI first and OpenRouter behind it (ORV11), and when the first
 * cannot answer, the next does and the founders hear why (AL22), so they can top up or fix it. A
 * fixed code for the count (`model.route_moved`) and for the line, read from a policy denial's own
 * code or a failed call's reason, and never from anything a vendor or a person wrote.
 */

import { ownEntry } from "../control-plane/decide";

/** The fixed reasons, each one the founders can act on. */
export const routeMoveReasons = [
  // A 402, or a vendor saying the credit is gone.
  "out_of_credit",
  // A 401 or 403 about the key or the account.
  "key_refused",
  // Its key is not in this deployment's environment.
  "key_missing",
  // An attestation it needs is missing, false, future-dated or lapsed.
  "attestation",
  // No zero-retention endpoint serves its models.
  "no_private_endpoint",
  // No endpoint inside its models' pin takes the call.
  "no_routed_endpoint",
  // The call carries what its API cannot: a picture in a tool's result on chat completions.
  "unsupported_input",
  // It answered as another model, or from a host outside its models' pin, so the answer was not
  // used (ORV2).
  "not_as_asked",
  // No first word in its time.
  "timed_out",
  // It limits how many calls it takes a minute (a 429 that is not about credit), such as
  // OpenRouter's limit on a new account, 20 a minute for each model (ORF5).
  "rate_limited",
  // It failed: a server error, a dropped connection, a model it no longer has.
  "outage",
  // A toggle, a rule or the market's data policy keeps it off.
  "turned_off",
  "other",
] as const;
export type RouteMoveReason = (typeof routeMoveReasons)[number];

/** A policy denial's first code, such as `policy.attestation_missing`, as a move's reason. */
export function moveReasonOfDenial(code: string): RouteMoveReason {
  if (code.startsWith("policy.attestation_")) return "attestation";
  if (code === "availability.missing_env") return "key_missing";
  if (
    code.startsWith("toggle.") ||
    code.startsWith("rule") ||
    code.startsWith("policy.")
  ) {
    return "turned_off";
  }
  return "other";
}

const failureReasons = {
  billing: "out_of_credit",
  auth: "key_refused",
  no_private_endpoint: "no_private_endpoint",
  no_routed_endpoint: "no_routed_endpoint",
  unsupported_input: "unsupported_input",
  model_mismatch: "not_as_asked",
  outside_pin: "not_as_asked",
  first_output_timeout: "timed_out",
  budget_exhausted: "timed_out",
  server_error: "outage",
  network: "outage",
  rate_limited: "rate_limited",
  stream_broken: "outage",
  model_not_found: "outage",
  unsupported_setting: "outage",
  no_adapter_bound: "outage",
} as const satisfies Readonly<Record<string, RouteMoveReason>>;

/**
 * A failed call's reason as a move's reason: an `LlmUnavailableError`'s own (`billing`), or a port
 * error's code, where an adapter's missing key reads `<vendor>.missing_key`.
 */
export function moveReasonOfFailure(reason: string): RouteMoveReason {
  const known = ownEntry<RouteMoveReason>(failureReasons, reason);
  if (known !== undefined) return known;
  if (reason === "llm.billing") return "out_of_credit";
  if (reason.endsWith(".missing_key")) return "key_missing";
  return "other";
}
