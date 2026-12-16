/**
 * A send our own code makes on someone's yes, outside a tool call: a chaser's [Send], a chain's
 * email (wave 7 leftover 24). As for a tool (XA5), the ledger says what happened and never what
 * was meant to: the intent goes first, so nothing leaves without a row, and `send.third_party`
 * only once the send went. One that did not go is `send.blocked`, with why, and so "what did you
 * do?", the weekly recap and the rights desk never count a send that never went.
 */
import { productionComposition } from "@compose/production";
import { irreversibleEndingOf } from "@core/audit/events";
import type { AuditEventInput } from "@core/audit/events";

type Where = Pick<
  AuditEventInput,
  "subject" | "market" | "channel" | "target" | "traceId"
> & { readonly reasonCode: string };

export async function sendOnRecord<T>(input: {
  readonly where: Where;
  /** One send's own key: a retry of the same send is the same row. */
  readonly key: string;
  readonly send: () => Promise<T>;
}): Promise<T> {
  const base = {
    ...input.where,
    actor: { kind: "user" as const },
    effectClass: "irreversible" as const,
  };
  const attempt = input.where.traceId ?? "no-trace";
  await productionComposition.ledger.require({
    ...base,
    type: "action.irreversible_intent",
    dedupeKey: `intent:${input.key}:${attempt}`,
  });
  const ended = (decision: string) =>
    productionComposition.ledger.record({
      ...base,
      // Done only once it went: a send that failed is stopped, as it was (OQ6).
      type: irreversibleEndingOf(decision),
      actor: { kind: "agent" },
      decision,
      dedupeKey: `done:${input.key}:${attempt}`,
    });
  let result: T;
  try {
    result = await input.send();
  } catch (error) {
    // `record` never throws: a row it could not write is a counted gap, and the send's own
    // failure is what the caller hears.
    await Promise.all([
      productionComposition.ledger.record({
        ...base,
        type: "send.blocked",
        actor: { kind: "agent" },
        reasonCode: "failed",
        dedupeKey: `send.blocked:${input.key}:${attempt}`,
      }),
      ended("failed"),
    ]);
    throw error;
  }
  await Promise.all([
    productionComposition.ledger.record({
      ...base,
      type: "send.third_party",
      dedupeKey: `send.${input.key}`,
    }),
    ended("completed"),
  ]);
  return result;
}
