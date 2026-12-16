/**
 * What the call agent is told for one call (decision VOX8): its first words, and its instructions.
 * The first words are fixed: who it is, that it is an AI, for whom, and leave to keep a note. The
 * instructions say what the call is for and what it may never do, and send every agreement
 * through `check_with_approval`, whose answers come from `checkProposal`, so what the model says it
 * may do is never what decides. Pure.
 *
 * Every word is the prompt registry's (`system/call.*`, registry batch 6, decision PRG194), read
 * from the view the caller hands in, in the safety class, so no row changes one: which pieces go,
 * and in what order, stays here (design 2.1), and code puts only a space or a new line between
 * them (`joinRegistered`). The names and the envelope's values fill the seeds' trusted slots as
 * slot text their caller made where each was read (the agent's name from the control plane, the
 * person's as kept, what the person said yes to), handed on whole (the registry release's fix,
 * decision PRG214), so no word written in code stands in one, and the brief reads byte for byte as
 * it did. Each envelope word must be the very value the person's yes bound (`approvalSubject`
 * binds the envelope): one that is not fails the brief, which the desk refuses as `bad_envelope`.
 */
import { RegistryFillError } from "../control-plane/registry/fill";
import { joinRegistered } from "../control-plane/registry/join";
import type { SlotText } from "../control-plane/registry/slot-text";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { RegisteredText } from "../ports/registered-text";
import type { CallEnvelope } from "./envelope";
import type { CallMarketRule } from "./markets";

export interface CallBrief {
  /** Said first: an AI, for whom, and the market's ask to keep a note. */
  readonly opening: RegisteredText;
  /** What it is for and the rules it keeps. */
  readonly instructions: RegisteredText;
  /** What the call is for, in the words the agent is told. */
  readonly purpose: string;
}

/**
 * Who is calling and for whom, as the call's first words and instructions name them: slot text its
 * caller made where each was read, the agent's name from the control plane and the person's as the
 * store keeps it.
 */
interface CallNames {
  readonly agentName: SlotText;
  readonly onBehalfOf: SlotText;
}

/** Each envelope field a brief says, as slot text, by the fields it says. */
type Said<Field extends string> = Readonly<Record<Field, SlotText>>;

/** What a booking or a change says: where, when, under whom, and what may be shared. */
type BookingWords = Said<
  "venue" | "name" | "date" | "earliest" | "latest" | "details"
>;

/**
 * The envelope's words, by its kind: each the envelope's own value as slot text, made where what
 * the person said yes to was read; `details` is what may be shared, its codes joined by a comma.
 */
export type CallEnvelopeWords =
  | ({ readonly kind: "book" } & BookingWords)
  | ({ readonly kind: "change" } & BookingWords)
  | ({ readonly kind: "cancel" } & Said<
      "venue" | "name" | "date" | "time" | "details"
    >)
  | ({ readonly kind: "refund_chase" } & Said<
      "business" | "reference" | "details"
    >);

/** Every word a brief says: the names, and the envelope's. */
export interface CallWords extends CallNames {
  readonly envelope: CallEnvelopeWords;
}

/** A brief whose words are another call's than the envelope the person said yes to. */
function notTheEnvelopes(): never {
  throw new RegistryFillError(
    "A call's words are the envelope's own values, as the person's yes bound them."
  );
}

/** The word, where it is the envelope's own value; anything else fails the brief (fail closed). */
function bound(word: SlotText, value: string): SlotText {
  return word.words === value ? word : notTheEnvelopes();
}

/** What may be shared, as the envelope lists it, its codes joined as the brief has said them. */
function detailsOf(envelope: CallEnvelope) {
  return envelope.mayShare.join(", ");
}

/**
 * The first sentence of a call the call agent makes: an AI, and for whom, which `callRefusal`
 * checks before anything is dialled (`core/calls/rules.ts`).
 */
export function callFirstWords(prompts: RegistryView, names: CallNames) {
  return prompts.text("system/call.opening", {
    agent_name: names.agentName,
    on_behalf_of: names.onBehalfOf,
  });
}

/** What the call is for, by its kind, in the envelope's own values. */
function purposeOf(
  prompts: RegistryView,
  envelope: CallEnvelope,
  words: CallEnvelopeWords
) {
  switch (envelope.kind) {
    case "book": {
      const said = words.kind === "book" ? words : notTheEnvelopes();
      return prompts.text("system/call.purpose-book", {
        venue: bound(said.venue, envelope.venue),
        party_size: envelope.partySize,
        date: bound(said.date, envelope.date),
        earliest: bound(said.earliest, envelope.earliest),
        latest: bound(said.latest, envelope.latest),
        name: bound(said.name, envelope.name),
      });
    }
    case "change": {
      const said = words.kind === "change" ? words : notTheEnvelopes();
      return prompts.text("system/call.purpose-change", {
        name: bound(said.name, envelope.name),
        venue: bound(said.venue, envelope.venue),
        date: bound(said.date, envelope.date),
        earliest: bound(said.earliest, envelope.earliest),
        latest: bound(said.latest, envelope.latest),
        party_size: envelope.partySize,
      });
    }
    case "cancel": {
      const said = words.kind === "cancel" ? words : notTheEnvelopes();
      return prompts.text("system/call.purpose-cancel", {
        name: bound(said.name, envelope.name),
        venue: bound(said.venue, envelope.venue),
        date: bound(said.date, envelope.date),
        time: bound(said.time, envelope.time),
      });
    }
    default: {
      const said = words.kind === "refund_chase" ? words : notTheEnvelopes();
      return prompts.text("system/call.purpose-refund", {
        business: bound(said.business, envelope.business),
        reference: bound(said.reference, envelope.reference),
      });
    }
  }
}

/** The envelope's own limits, a rule line each: no payment, what may be shared, ask first, a deposit. */
function limitsOf(
  prompts: RegistryView,
  envelope: CallEnvelope,
  words: CallEnvelopeWords
): readonly RegisteredText[] {
  const limits = [
    prompts.text("system/call.limit-no-payment"),
    prompts.text("system/call.limit-share", {
      details: bound(words.details, detailsOf(envelope)),
    }),
    prompts.text("system/call.limit-ask-first"),
  ];
  if (envelope.kind === "book" || envelope.kind === "change") {
    limits.push(
      envelope.maxDepositMinor === 0
        ? prompts.text("system/call.limit-no-deposit")
        : prompts.text("system/call.limit-deposit", {
            amount: envelope.maxDepositMinor,
          })
    );
  }
  return limits;
}

export function callBrief(
  prompts: RegistryView,
  input: {
    readonly envelope: CallEnvelope;
    /** The names and the envelope's words, as slot text made where each was read. */
    readonly words: CallWords;
    readonly rule: CallMarketRule;
    readonly language: string;
  }
): CallBrief {
  const { words } = input;
  const purpose = purposeOf(prompts, input.envelope, words.envelope);
  const opening = joinRegistered(
    [callFirstWords(prompts, words), prompts.text(input.rule.noteConsent)],
    " "
  );
  const intro = joinRegistered(
    [
      prompts.text("system/call.brief-intro", {
        agent_name: words.agentName,
        on_behalf_of: words.onBehalfOf,
      }),
      purpose,
    ],
    " "
  );
  const instructions = joinRegistered(
    [
      intro,
      prompts.text("system/call.brief-rules"),
      ...limitsOf(prompts, input.envelope, words.envelope),
      prompts.text("system/call.brief-close"),
    ],
    "\n"
  );
  return { opening, instructions, purpose: purpose.text };
}
