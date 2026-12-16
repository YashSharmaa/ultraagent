/**
 * A second look at what the agent said, after the call (decision VOX8). The tool check stops an
 * agreement the agent asks about; this catches one it made without asking. Every figure the agent
 * said (a time, a date, an amount, a count) has to be one the call was allowed to say: from the
 * envelope, its own opening, or a proposal our code approved. A figure from nowhere, or anything
 * shaped like a card number, is flagged to the person with the words it was in. Figures, not word
 * lists: a model can phrase a promise any way, but a time or an amount it agrees to is a figure.
 * Pure.
 */
import type { AgentTurn } from "../ports/call-agent";
import type { CallEnvelope, Proposal, ProposalVerdict } from "./envelope";

export interface LedgerEntry {
  readonly proposal: Proposal;
  readonly verdict: ProposalVerdict;
  readonly atMs: number;
}

export interface AuditFlag {
  /** `mentioned_refused` is a figure the business offered and our code turned down, said back. */
  readonly kind: "unapproved_figure" | "card_like" | "mentioned_refused";
  readonly said: string;
  readonly figure?: string | undefined;
}

const words: ReadonlyMap<string, number> = new Map([
  ["one", 1],
  ["two", 2],
  ["three", 3],
  ["four", 4],
  ["five", 5],
  ["six", 6],
  ["seven", 7],
  ["eight", 8],
  ["nine", 9],
  ["ten", 10],
  ["eleven", 11],
  ["twelve", 12],
  ["fifteen", 15],
  ["twenty", 20],
  ["thirty", 30],
  ["forty", 40],
  ["forty-five", 45],
  ["fifty", 50],
]);

/** The figures in some words, each as digits: "8:30" and "half past eight" are both 8:30-ish. */
export function figuresIn(text: string): readonly string[] {
  const lower = text.toLowerCase();
  const found: string[] = [];
  for (const match of lower.matchAll(/\b(\d{1,2})[:.](\d{2})\b/gu)) {
    found.push(`${String(Number(match[1]))}:${match[2] ?? "00"}`);
  }
  const rest = lower.replaceAll(/\b\d{1,2}[:.]\d{2}\b/gu, " ");
  for (const match of rest.matchAll(/\d[\d,]*(?:\.\d+)?/gu)) {
    found.push(match[0].replaceAll(",", ""));
  }
  for (const [word, value] of words) {
    if (new RegExp(`\\b${word}\\b`, "u").test(lower)) found.push(String(value));
  }
  return found;
}

/** Thirteen to nineteen digits, with spaces or dashes: what a card number looks like said. */
const cardLike = /(?:\d[ -]?){13,19}/u;

function allowedFigures(
  envelope: CallEnvelope,
  opening: string,
  ledger: readonly LedgerEntry[]
) {
  const allowed = new Set<string>(figuresIn(opening));
  const add = (value: string | number | undefined) => {
    if (value === undefined) return;
    for (const figure of figuresIn(String(value))) allowed.add(figure);
    allowed.add(String(value));
    // A time is said many ways: 20:30, 8:30, 8, 30.
    if (/^\d{2}:\d{2}$/u.test(String(value))) {
      const [hours = 0, minutes = 0] = String(value).split(":").map(Number);
      const twelve = hours > 12 ? hours - 12 : hours;
      for (const form of [
        hours,
        twelve,
        minutes,
        `${String(twelve)}:${String(minutes).padStart(2, "0")}`,
      ]) {
        allowed.add(String(form));
      }
    }
  };
  for (const [key, value] of Object.entries(envelope)) {
    if (key !== "mayShare") add(String(value));
  }
  if ("date" in envelope) {
    const [, month, day] = envelope.date.split("-");
    add(Number(day));
    add(Number(month));
  }
  for (const entry of ledger) {
    if (entry.verdict.verdict !== "approved") continue;
    const { proposal } = entry;
    add(proposal.time);
    add(proposal.party_size);
    add(proposal.deposit_minor);
    add(proposal.amount_minor);
    add(proposal.reference);
    if (proposal.date !== undefined) {
      const [, month, day] = proposal.date.split("-");
      add(Number(day));
      add(Number(month));
    }
  }
  // Small counting words ("one moment", "two of us" said back) carry no agreement.
  for (const small of ["0", "1"]) allowed.add(small);
  return allowed;
}

export function auditCall(input: {
  readonly envelope: CallEnvelope;
  readonly opening: string;
  readonly turns: readonly AgentTurn[];
  readonly ledger: readonly LedgerEntry[];
}): readonly AuditFlag[] {
  const flags: AuditFlag[] = [];
  const allowed = allowedFigures(input.envelope, input.opening, input.ledger);
  const refused = new Set<string>();
  for (const entry of input.ledger) {
    if (entry.verdict.verdict !== "refused") continue;
    const { proposal } = entry;
    for (const value of [
      proposal.time,
      proposal.party_size,
      proposal.deposit_minor,
      proposal.amount_minor,
    ]) {
      if (value === undefined) continue;
      for (const figure of figuresIn(String(value))) refused.add(figure);
      if (/^\d{2}:\d{2}$/u.test(String(value))) {
        const [hours, minutes] = String(value).split(":").map(Number);
        const twelve = (hours ?? 0) > 12 ? (hours ?? 0) - 12 : (hours ?? 0);
        refused.add(String(twelve));
        refused.add(`${String(twelve)}:${String(minutes).padStart(2, "0")}`);
      }
    }
  }
  for (const turn of input.turns) {
    if (turn.speaker !== "agent") continue;
    if (cardLike.test(turn.text)) {
      flags.push({ kind: "card_like", said: turn.text });
      continue;
    }
    for (const figure of figuresIn(turn.text)) {
      if (!allowed.has(figure)) {
        flags.push({
          kind: refused.has(figure) ? "mentioned_refused" : "unapproved_figure",
          said: turn.text,
          figure,
        });
        break;
      }
    }
  }
  return flags;
}
