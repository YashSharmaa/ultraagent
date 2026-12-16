/**
 * What the person is told in chat after a call (decision VOX8): short, in our voice, and built
 * from what our code decided on the call (the ledger), never from the agent's own summary, since
 * the agent may have misheard and the other side's words are untrusted. A warning from the audit
 * is passed on with the words it was in. Pure.
 */
import type { AgentConversation } from "../ports/call-agent";
import type { AuditFlag, LedgerEntry } from "./audit";
import type { CallEnvelope, ProposalRefusal } from "./envelope";

type CallOutcome =
  | "done"
  | "not_done"
  | "note_declined"
  | "no_answer"
  | "failed"
  | "still_going";

export interface CallReportForChat {
  readonly outcome: CallOutcome;
  readonly message: string;
  /** What our code approved on the call, for the follow-ups (receipt, reminder, change). */
  readonly agreed?: LedgerEntry["proposal"] | undefined;
  readonly refused: readonly ProposalRefusal[];
  readonly flags: readonly AuditFlag[];
}

const refusedAs: Readonly<Record<ProposalRefusal, string>> = {
  unreadable: "something I couldn't check",
  wrong_action: "something you hadn't asked for",
  pay: "a payment on the call",
  missing_field: "something without a clear date and time",
  wrong_date: "a different date",
  outside_window: "a time outside what you gave me",
  wrong_party_size: "a different number of people",
  deposit: "a deposit",
  fee: "a fee",
  currency: "an amount in another currency",
  detail_not_allowed: "a detail you hadn't said I could share",
  refund_short: "a smaller refund than you're owed",
  refund_late: "a refund later than you'd accept",
};

function dayOf(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  const at = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1));
  return at.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

function agreedLine(envelope: CallEnvelope, agreed: LedgerEntry["proposal"]) {
  switch (envelope.kind) {
    case "book":
      return `Booked at ${envelope.venue}: ${String(agreed.party_size ?? envelope.partySize)} on ${dayOf(agreed.date ?? envelope.date)} at ${agreed.time ?? ""}, under ${envelope.name}.`;
    case "change":
      return `Moved your booking at ${envelope.venue} to ${dayOf(agreed.date ?? envelope.date)} at ${agreed.time ?? ""}, for ${String(agreed.party_size ?? envelope.partySize)}.`;
    case "cancel":
      return `Cancelled your booking at ${envelope.venue} on ${dayOf(envelope.date)}.`;
    default:
      return `${envelope.business} said the refund for ${envelope.reference} will arrive by ${dayOf(agreed.refund_by ?? envelope.acceptBy)}.`;
  }
}

export function reportForChat(input: {
  readonly envelope: CallEnvelope;
  readonly conversation: AgentConversation | undefined;
  readonly ledger: readonly LedgerEntry[];
  readonly flags: readonly AuditFlag[];
  readonly noteConsent: "given" | "declined" | "unknown";
}): CallReportForChat {
  const refused = [
    ...new Set(
      input.ledger.flatMap((entry) =>
        entry.verdict.verdict === "refused" ? [entry.verdict.reason] : []
      )
    ),
  ];
  const agreed = input.ledger.findLast(
    (entry) =>
      entry.verdict.verdict === "approved" &&
      entry.proposal.action !== "note_consent" &&
      entry.proposal.action !== "share_detail"
  )?.proposal;
  const warnings = input.flags.filter(
    (flag) => flag.kind !== "mentioned_refused"
  );
  const warningLines = warnings.map((flag) =>
    flag.kind === "card_like"
      ? `Heads up: the assistant said something shaped like a card number ("${flag.said}"). Nothing was paid, but worth a look.`
      : `Heads up: the assistant said "${flag.said}", and ${flag.figure ?? "a figure"} wasn't something you'd approved. Worth checking with them.`
  );
  const refusedLine =
    refused.length === 0
      ? undefined
      : `They asked for ${refused.map((reason) => refusedAs[reason]).join(" and ")}, which I didn't agree to.`;
  const status = input.conversation?.status;

  let outcome: CallOutcome;
  let lines: string[];
  if (input.noteConsent === "declined") {
    outcome = "note_declined";
    lines = [
      "They didn't want the call noted, so I ended it politely. Nothing was agreed.",
    ];
  } else if (
    status === undefined ||
    status === "initiated" ||
    status === "in_progress" ||
    status === "processing"
  ) {
    outcome = "still_going";
    lines = ["The call is still going. I'll tell you how it went."];
  } else if (status === "failed" && input.ledger.length === 0) {
    const reason = input.conversation?.endedBecause ?? "";
    outcome = /no.?answer|busy|unanswered/iu.test(reason)
      ? "no_answer"
      : "failed";
    lines = [
      outcome === "no_answer"
        ? "Nobody picked up. Want me to try again later?"
        : "The call didn't go through. Want me to try again?",
    ];
  } else if (agreed === undefined) {
    outcome = "not_done";
    lines = [
      "I couldn't get it done on that call.",
      ...(refusedLine === undefined ? [] : [refusedLine]),
      "Want me to try something else?",
    ];
  } else {
    outcome = "done";
    lines = [
      `Done. ${agreedLine(input.envelope, agreed)}`,
      ...(refusedLine === undefined ? [] : [refusedLine]),
    ];
  }
  return {
    outcome,
    message: [...lines, ...warningLines].join(" "),
    agreed,
    refused,
    flags: input.flags,
  };
}
