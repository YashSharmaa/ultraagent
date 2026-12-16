/**
 * The decision layer's second read of a first-time sender (QCN14, the design of QCN13). The header
 * rule (`automatedMail`, `machineAddress`) keeps as a person writing to them any sender whose mail
 * carries no program's mark and whose address is no machine's, so a shop's order@ or a clinic's
 * appointments@ counted as someone owed a reply. Of each first-time sender it kept, and never of
 * someone the person has written to or met (their own send is the proof), the kind question is
 * asked on what the content screen let through of the sender's name, address and one subject, and
 * again on the name and address alone. Only where both read a person writing as a clear no, and
 * one picks another kind as a clear yes (the triage's own lines), is the sender moved to "notices and automated senders",
 * as their own mark would have; no answer, an unsure one or a failure keeps the header rule's
 * verdict, because a person left out of who they owe a reply is worse than a receipt kept in it.
 * Pure.
 */
import type { DecideAnswer } from "../ports/llm";
import { chanceOfChosen } from "../turn/chance";
import { triageKinds, triageThresholds } from "../work/questions";
import type { MailRow } from "./normalize";
import type { RosterRow } from "./roster";

/** A sender the read moved to notices, or kept as the header rule had it. */
export type SenderKindVerdict = "moved" | "kept";

/**
 * The first-time senders to ask, newest first as the roster ranks them, at most `most`: past it a
 * sender keeps the header rule's verdict and is counted as not checked.
 */
export function firstTimeToAsk(rows: readonly RosterRow[], most: number) {
  return rows
    .filter((row) => row.firstTime === true)
    .toSorted((a, b) => (b.last ?? 0) - (a.last ?? 0))
    .slice(0, Math.max(0, most));
}

/** One reading of a sender: whether a person writing is a clear no, and another kind a clear yes. */
interface Reading {
  readonly noPerson: boolean;
  readonly otherKind: boolean;
}

/**
 * One answer read against the triage's own lines (`triageThresholds`, the kind question's own
 * chance as `chanceOfChosen` reads it): a person writing is a no below `noBelow`, from the chance
 * the vendor gave it, else from the chance of the kind it picked instead; another kind is a yes
 * from `yesFrom`. No answer, a refusal or a value that is no kind of the question's is no reading.
 */
function readingOf(answer: DecideAnswer | undefined): Reading | undefined {
  if (answer === undefined || answer.refused === true) return undefined;
  const kind = triageKinds.find((one) => one === answer.value);
  if (kind === undefined) return undefined;
  const chosen = chanceOfChosen(answer);
  const otherKind =
    kind !== "person_writing" &&
    chosen !== undefined &&
    chosen >= triageThresholds.yesFrom;
  const person =
    answer.options?.person_writing ??
    (kind === "person_writing"
      ? chosen
      : chosen === undefined
        ? undefined
        : 1 - chosen);
  return {
    noPerson: person !== undefined && person < triageThresholds.noBelow,
    otherKind,
  };
}

/**
 * A sender's verdict from its two readings (QCN14): the kind question asked on their name, address
 * and subject, and asked again on their name and address alone. Moved only where both read a
 * person writing as a clear no and at least one picks another kind as a clear yes. Measured on 50
 * made messages through the real question, one reading alone moved people: a subject (a friend's
 * forward read as a newsletter, a bank manager's renewal as a notice) or an address (alert.ravi@);
 * where both must say no, none was moved, and a support desk's human reply, which no kind fit
 * clearly, stays with no kind a yes. Kept where either reading leaves a person possible; no
 * verdict, so not checked, where either reading did not come back and the other did not keep them.
 */
export function senderKindVerdict(
  whole: DecideAnswer | undefined,
  identity: DecideAnswer | undefined
): SenderKindVerdict | undefined {
  const readings = [readingOf(whole), readingOf(identity)];
  if (readings.some((one) => one !== undefined && !one.noPerson)) return "kept";
  const [first, second] = readings;
  if (first === undefined || second === undefined) return undefined;
  return first.otherKind || second.otherKind ? "moved" : "kept";
}

/**
 * Their mail with each message from a moved sender marked as a program's, as its own header would
 * have marked it: counted again, the sender is among "notices and automated senders", and their
 * word answers nothing in its thread. Mail the person sent is never touched.
 */
export function asNotices(
  mail: readonly MailRow[],
  senders: ReadonlySet<string>
): readonly MailRow[] {
  if (senders.size === 0) return mail;
  return mail.map((row) =>
    row.direction === "received" &&
    row.from !== undefined &&
    senders.has(row.from)
      ? { ...row, automated: true }
      : row
  );
}
