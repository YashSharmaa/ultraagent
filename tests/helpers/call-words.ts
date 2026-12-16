/**
 * A call's words for an eval, a script or a test, from its own case: the names and each of the
 * envelope's values as slot text of the case file (`slotFromEvalCase`, decision PRG84), which is
 * what the desk and the brief take since the registry release's fix (decision PRG214). Code that
 * ships makes its call words where it reads what the person said yes to; no shipping file may
 * import this one, or the eval-case source.
 */
import { slotFromEvalCase } from "@core/control-plane/registry/slot-text";
import type { CallEnvelopeWords, CallWords } from "@core/calls/brief";
import { callEnvelopeSchema } from "@core/calls/envelope";
import type { CallEnvelopeInput } from "@core/calls/envelope";

/** The envelope's words, each its own value, by its kind. */
export function envelopeWordsOf(input: CallEnvelopeInput): CallEnvelopeWords {
  const envelope = callEnvelopeSchema.parse(input);
  const said = slotFromEvalCase;
  const details = said(envelope.mayShare.join(", "));
  switch (envelope.kind) {
    case "book":
    case "change":
      return {
        kind: envelope.kind,
        venue: said(envelope.venue),
        name: said(envelope.name),
        date: said(envelope.date),
        earliest: said(envelope.earliest),
        latest: said(envelope.latest),
        details,
      };
    case "cancel":
      return {
        kind: envelope.kind,
        venue: said(envelope.venue),
        name: said(envelope.name),
        date: said(envelope.date),
        time: said(envelope.time),
        details,
      };
    default:
      return {
        kind: envelope.kind,
        business: said(envelope.business),
        reference: said(envelope.reference),
        details,
      };
  }
}

/** Every word a call says, from a case's names and its envelope. */
export function callWordsOf(
  envelope: CallEnvelopeInput,
  names: { readonly agentName: string; readonly onBehalfOf: string }
): CallWords {
  return {
    agentName: slotFromEvalCase(names.agentName),
    onBehalfOf: slotFromEvalCase(names.onBehalfOf),
    envelope: envelopeWordsOf(envelope),
  };
}
