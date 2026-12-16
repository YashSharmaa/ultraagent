/**
 * The quick questions the work desk asks Jev, in one place, with their thresholds (the Jev-first
 * rule). Each is one judgment a person could make at a glance; what to do with the answers is
 * decided in code (`core/work/triage.ts`), never here. Each thread goes in its own questions, with
 * its words inside the question, because the same question is asked of many threads at once. Pure.
 */
import { asDecideQuestion } from "../control-plane/registry/snapshot";
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideQuestion } from "../ports/llm";
import { connectorTextShown } from "../safety/connector-text";

/** Read as yes from here, as no below the other, and as not settled between. */
export const triageThresholds = { yesFrom: 0.7, noBelow: 0.3 } as const;

/** Stable per question set, never per person: v2 since the kind question's fifth option (SXS3-8). */
export const triageCacheKey = "inbox-triage-v2";

/**
 * What kind of mail a thread is, as the kind question's options name them. Their words, which reach
 * the model, are the seed's (`question/mail-triage.kind`, decision PRG80). `notice_to_act` is an
 * automatic message that needs them to do or check something (SXS3-8): the acceptance run's three
 * real items were all such notices, a renewal to approve, a purchase turned into instalments and a
 * failed check, and the card listed none of them.
 */
export const triageKinds = [
  "person_writing",
  "newsletter_or_marketing",
  "automated_notification",
  "receipt_or_order",
  "notice_to_act",
] as const;

/** One thread's seeds, in the order they are asked (decision PRG80). */
const mailTriageArtifacts = {
  waits: "question/mail-triage.waits",
  kind: "question/mail-triage.kind",
  agent: "question/mail-triage.agent",
  deck: "question/mail-triage.deck",
  why: "question/mail-triage.why",
} as const;

/** The ids of one thread's questions, by its place in a batch. Ids never reach the model. */
export function triageIds(index: number) {
  const at = `t${String(index)}`;
  return {
    waits: `${at}_waits`,
    kind: `${at}_kind`,
    agent: `${at}_agent`,
    deck: `${at}_deck`,
    why: `${at}_why`,
  };
}

/**
 * One thread's questions: is someone waiting on the owner, what kind of mail it is, whether it
 * talks to an assistant rather than the owner, whether it shares a deck, and, asked speculatively
 * for a thread that may land on the card, which of its sentences says what the sender wants.
 */
export function triageQuestions(
  prompts: RegistryView,
  index: number,
  thread: string,
  sentences: readonly string[]
): readonly DecideQuestion[] {
  const ids = triageIds(index);
  // The thread is mail someone else wrote, framed by each seed as data (PRG82).
  const ask = (which: keyof typeof mailTriageArtifacts) =>
    asDecideQuestion(prompts.question(mailTriageArtifacts[which], { thread }), {
      id: ids[which],
    });
  const questions = [ask("waits"), ask("kind"), ask("agent"), ask("deck")];
  if (sentences.length > 1) {
    questions.push(
      asDecideQuestion(
        prompts.question(
          mailTriageArtifacts.why,
          { thread },
          sentences.map((sentence, at) => ({
            value: `sentence_${String(at + 1)}`,
            values: { sentence },
          }))
        ),
        { id: ids.why }
      )
    );
  }
  return questions;
}

/** Stable per question set, never per person: the kind question alone, asked of senders (QCN14). */
export const senderKindCacheKey = "sender-kind-v1";

/**
 * The ids of a first-time sender's two kind questions, by its place in a batch (QCN14): asked on
 * their name, address and subject, and on their name and address alone. Ids never reach the model.
 */
export function senderKindIds(index: number) {
  const at = `t${String(index)}`;
  return { whole: `${at}_sender`, identity: `${at}_identity` };
}

/**
 * What the kind question may read of a first-time sender (QCN14): only what the content screen let
 * through of their name, address and one subject, with a sign-in code or a card number taken out
 * as the triage takes them out; never a word of their mail. None of the three, nothing to ask.
 */
export function senderState(sender: {
  readonly name?: string | undefined;
  readonly address?: string | undefined;
  readonly subject?: string | undefined;
}) {
  const name =
    sender.name === undefined
      ? undefined
      : connectorTextShown(sender.name, 120).trim();
  const address = sender.address?.trim();
  const from =
    name !== undefined && name !== "" && address !== undefined
      ? `${name} <${address}>`
      : name !== undefined && name !== ""
        ? name
        : address;
  const subject =
    sender.subject === undefined
      ? undefined
      : connectorTextShown(sender.subject, 300).trim();
  if (from === undefined && (subject === undefined || subject === "")) {
    return undefined;
  }
  return [
    `From: ${from ?? "(none)"}`,
    `Subject: ${subject === undefined || subject === "" ? "(none)" : subject}`,
  ].join("\n");
}

/**
 * A first-time sender's two questions (QCN14): the kind question itself
 * (`question/mail-triage.kind`), its words the seed's, the sender's framed by the seed as data
 * (PRG82), once on their name, address and subject and once on their name and address alone.
 * Nothing to ask where the screen let none of them through.
 */
export function senderKindQuestions(
  prompts: RegistryView,
  index: number,
  sender: Parameters<typeof senderState>[0]
): readonly DecideQuestion[] {
  const ids = senderKindIds(index);
  const ask = (state: string | undefined, id: string) =>
    state === undefined
      ? []
      : [
          asDecideQuestion(
            prompts.question(mailTriageArtifacts.kind, { thread: state }),
            { id }
          ),
        ];
  return [
    ...ask(senderState(sender), ids.whole),
    ...ask(
      senderState({ name: sender.name, address: sender.address }),
      ids.identity
    ),
  ];
}
