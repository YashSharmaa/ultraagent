/**
 * What Meta's numeric error codes mean to the core. A code here is a refusal the core can
 * act on, such as picking a template when the window has closed. Anything else is a send
 * that failed. Meta can give one of these on the request or later on a status webhook.
 */
import { z } from "zod";
import { ChannelSendError } from "@core/ports/channel";
import type { Outcome, SendFailureClass } from "@core/ports/channel";
import { PortError } from "@core/ports/common";

type BlockedReason = Extract<Outcome, { mode: "blocked" }>["reason"];

const blockedByCode: ReadonlyMap<number, BlockedReason> = new Map<
  number,
  BlockedReason
>([
  // More than 24 hours since the person last wrote.
  [131047, "window"],
  // One message per 6 seconds to one person, and the number's own throughput.
  [131056, "rate"],
  [130429, "rate"],
  [80007, "rate"],
  [4, "rate"],
  // They asked not to get marketing from us.
  [131050, "opt_out"],
  // Our account or number is restricted.
  [368, "line_flagged"],
  [131031, "line_flagged"],
  [131048, "line_flagged"],
  [131064, "line_flagged"],
  // Barred from messaging this person's country.
  [130497, "market"],
  // Meta refused it for this person or this template.
  [131049, "policy"],
  [131062, "policy"],
  [132000, "policy"],
  [132001, "policy"],
  [132007, "policy"],
  [132012, "policy"],
  [132015, "policy"],
  [132016, "policy"],
]);

/** Worth another go later, and no other request would have fared better. */
const transientCodes: ReadonlySet<number> = new Set([
  1, 2, 131000, 131016, 133004,
]);

/** Meta's own pair rate, and a pause long enough for a bigger limit to pass. */
const pairRetryMs = 6000;
const accountRetryMs = 60_000;

export function blockedReasonFor(code: number) {
  return blockedByCode.get(code);
}

const errorBodySchema = z.looseObject({
  error: z.looseObject({ code: z.coerce.number() }),
});

/** Meta's code from an error body. Its words can quote what we sent, so they stay out. */
export function errorCodeOf(text: string) {
  try {
    const parsed = errorBodySchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.error.code : undefined;
  } catch {
    return undefined;
  }
}

/** A failed call, by Meta's code when it gave one. Never by what it said. */
export function failureOf(code: number | undefined, status: number) {
  return new PortError(
    `whatsapp.error_${String(code ?? status)}`,
    `The Cloud API refused this with status ${String(status)}.`,
    {
      retryable:
        status >= 500 || (code !== undefined && transientCodes.has(code)),
    }
  );
}

/** A status Meta answered, as the port's closed class. */
function classOfStatus(status: number): SendFailureClass {
  if (status >= 500) return "server";
  if (status === 429) return "rate";
  if (status === 401 || status === 403) return "forbidden";
  if (status === 413) return "too_large";
  return "bad_request";
}

/**
 * A message's own request that failed with Meta's answer, as the port's send failure (RW1, LAH7).
 * A 4xx is Meta's own refusal: the message never went. A 5xx, with its code or without, may have
 * come after Meta took it (and charged it), so it may have landed, and its key is kept.
 */
export function messageFailureOf(code: number | undefined, status: number) {
  const failed = failureOf(code, status);
  const landing = status >= 500 ? "unknown" : "not_sent";
  return new ChannelSendError(failed.code, failed.message, {
    failure: classOfStatus(status),
    landing,
    resendable: landing === "not_sent",
    transient: failed.retryable,
    retryable: failed.retryable,
    landed: [],
  });
}

/**
 * What a refused send comes to: an outcome the core can act on, or a failure, as `fail` makes it
 * (a message's own request says whether it may have landed: `messageFailureOf`).
 */
export function outcomeOfRefusal(
  code: number | undefined,
  status: number,
  now: number,
  fail: (code: number | undefined, status: number) => Error = failureOf
): Outcome {
  const reason = code === undefined ? undefined : blockedByCode.get(code);
  if (!reason) throw fail(code, status);
  return reason === "rate"
    ? {
        mode: "blocked",
        reason,
        retryAfter: new Date(
          now + (code === 131056 ? pairRetryMs : accountRetryMs)
        ).toISOString(),
      }
    : { mode: "blocked", reason };
}
