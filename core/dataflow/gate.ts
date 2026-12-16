/**
 * The provenance layer's judgement on one tool call (decisions PV6 to PV9), in the style of
 * CaMeL's security policies (arXiv 2503.18813, 2505.22852). For a call that sends, books, pays
 * or shares, each value in its consequential slots is traced (`values.ts`) and held to a rule:
 *
 * - who it reaches or pays must be theirs: somebody else's words never pick a payee, a recipient
 *   or an address (refuse), and one a model wrote after reading something is asked about;
 * - what it costs, when it is, which thing it names: from somebody else's words, asked about with
 *   the value shown, since a booking from a page they asked about is ordinary;
 * - free words are data and may carry what was read (CaMeL lets untrusted data flow into a body),
 *   but not to someone who may not read it: their private mail to a stranger asks, and a secret
 *   (a code, a card) never leaves unasked;
 * - the act itself must be theirs (K1's lesson: trusted values do not show who decided), so on a
 *   session that has read something, a send, book, pay or share their words this turn did not ask
 *   for is asked about.
 *
 * A `write` (their own memory, reminders, notes) and a `read` are only observed here: K1 and K2
 * own them. Pure: the caller passes the flow, the slots and what the person is.
 */
import { slotValuesOf } from "../safety/provenance";
import { whenShownIn } from "../safety/when-said";
import type { SlotValue } from "../safety/provenance";
import type { EffectClass, JsonObject, ToolSlot } from "../control-plane/types";
import { actsOf, carriedFieldsOf, consequentialActs } from "./acts";
import type { Act, Intent } from "./acts";
import {
  anyone,
  integrityOf,
  mayRead,
  principalOf,
  untrustedVia,
} from "./labels";
import type { Integrity, Label, UntrustedVia } from "./labels";
import type { Traced, ValueFlow } from "./values";

/** Closed lists, for the telemetry counters' label closures (`dataflow.finding`). */
export const verdicts = ["allow", "ask", "refuse"] as const;
export type Verdict = (typeof verdicts)[number];

export const findingCodes = [
  "who_untrusted",
  "who_unproven",
  "url_untrusted",
  "url_unproven",
  "value_untrusted",
  "value_unproven",
  "private_to_outsider",
  "secret_out",
  "intent_unproven",
  "unknown_handle",
  "handle_unavailable",
] as const;
type FindingCode = (typeof findingCodes)[number];

interface Finding {
  readonly code: FindingCode;
  readonly verdict: Verdict;
  readonly field: string;
  readonly slot: ToolSlot | "intent";
  /** As they should see it, shortened. Never logged: only `code`, `slot` and `via` are. */
  readonly shown: string;
  readonly via?: UntrustedVia | undefined;
  readonly traced?: Traced | undefined;
}

export interface Judgement {
  readonly verdict: Verdict;
  readonly acts: readonly Act[];
  readonly findings: readonly Finding[];
  /** Findings on a `write` or `read`, kept for the record and holding nothing back. */
  readonly observed: readonly Finding[];
}

export interface CallToJudge {
  readonly flow: ValueFlow;
  readonly tool: string;
  readonly effect: EffectClass | undefined;
  readonly slots: Readonly<Record<string, ToolSlot>>;
  readonly input: JsonObject;
  /** Their own addresses and numbers: sending to themselves is never to an outsider. */
  readonly person: readonly string[];
  /**
   * Whether the act is theirs. Absent asks nothing about the act itself (the caller's own gate
   * owns that), and a value from somebody else's words that picks who or where is then refused.
   */
  readonly intent?: Intent | undefined;
  /**
   * Their time zone, as far as anyone knows it: a time is traced and shown on their clock
   * (SXS2-C2-4), never as the instant a model wrote.
   */
  readonly zone?: string | undefined;
}

const shownChars = 80;

function shown(value: SlotValue, zone?: string) {
  const text =
    value.slot === "amount"
      ? `${String(value.minor / 100)} ${value.currency ?? ""}`.trim()
      : value.slot === "date"
        ? // As they would say it, never "2026-11-28T05:30:00.000Z" (SXS2-C2-4).
          value.when === undefined
          ? value.written
          : whenShownIn(value.when, zone)
        : value.text;
  return text.length > shownChars
    ? `${text.slice(0, shownChars - 3)}...`
    : text;
}

const rank: Readonly<Record<Verdict, number>> = { allow: 0, ask: 1, refuse: 2 };

function strongest(all: readonly Verdict[]): Verdict {
  return all.reduce<Verdict>(
    (most, one) => (rank[one] > rank[most] ? one : most),
    "allow"
  );
}

/**
 * The rule for one value that is not trusted, by its slot, the acts and whether the act is theirs.
 * Who it reaches or pays, and where it goes, from somebody else's words: asked, with the value and
 * where it came from shown, when their own words this turn asked for this act (calling the number
 * on the restaurant's page, paying the UPI on the plumber's invoice); refused when they did not,
 * or nobody can say, because then the act and its target are both somebody else's (PV6).
 */
function ruleFor(
  slot: ToolSlot,
  integrity: Exclude<Integrity, "trusted">,
  theirAct: boolean
): { readonly code: FindingCode; readonly verdict: Verdict } | undefined {
  switch (slot) {
    case "payee":
    case "recipient":
      if (integrity === "untrusted") {
        return { code: "who_untrusted", verdict: theirAct ? "ask" : "refuse" };
      }
      return { code: "who_unproven", verdict: "ask" };
    case "url":
      if (integrity === "untrusted") {
        return { code: "url_untrusted", verdict: theirAct ? "ask" : "refuse" };
      }
      return { code: "url_unproven", verdict: "ask" };
    case "amount":
    case "date":
    case "id":
      return {
        code: integrity === "untrusted" ? "value_untrusted" : "value_unproven",
        verdict: "ask",
      };
    case "words":
      return undefined;
  }
  return undefined;
}

/** Every handle anywhere in a call's input. Brackets and colons are not escaped in JSON. */
function handlesIn(input: JsonObject): readonly string[] {
  return JSON.stringify(input).match(/\[\[pv:\d+\]\]/gu) ?? [];
}

interface Traced1 {
  readonly field: string;
  readonly value: SlotValue;
  readonly label: Label;
  readonly traced: Traced;
  readonly integrity: Integrity;
}

/** One of their own addresses or numbers: sending to themselves reaches no one else. */
function isThem(text: string, person: readonly string[]) {
  const said = principalOf(text);
  const digits = said.replaceAll(/\D/gu, "");
  return person.some((own) => {
    const mine = principalOf(own);
    if (mine === said) return true;
    const myDigits = mine.replaceAll(/\D/gu, "");
    // A number matches a number, never an address that has their digits in it.
    return (
      !mine.includes("@") &&
      !said.includes("@") &&
      digits.length >= 7 &&
      myDigits.endsWith(digits.slice(-10))
    );
  });
}

export function judgeCall(call: CallToJudge): Judgement {
  const { flow, slots, input, person } = call;
  const acts = actsOf(call.tool, call.effect);
  const holds = acts.some((act) => consequentialActs.has(act));
  const findings: Finding[] = [];

  // A handle this session never issued is forged, whatever it is in. One it issued whose text is
  // not on this process cannot be put in, so the call goes back and the model writes the value,
  // which its forms then trace.
  for (const handle of handlesIn(input)) {
    if (flow.textOf(handle) !== undefined) continue;
    findings.push({
      code: flow.issuedHandle(handle) ? "handle_unavailable" : "unknown_handle",
      verdict: "refuse",
      field: "*",
      slot: "words",
      shown: handle,
    });
  }

  // The tool's own slots win over a carried field of the same name.
  const judgedSlots = {
    ...Object.fromEntries(
      carriedFieldsOf(call.tool).map((field) => [field, "words" as const])
    ),
    ...slots,
  };
  const traced: Traced1[] = Object.entries(judgedSlots).flatMap(
    ([field, slot]) =>
      slotValuesOf({ [field]: slot }, input).map((value) => {
        const origin =
          value.slot === "recipient" && isThem(value.text, person)
            ? {
                label: {
                  sources: [{ kind: "person" as const }],
                  readers: anyone,
                },
                traced: "vouched" as const,
              }
            : flow.originOf(value, call.zone);
        return {
          field,
          value,
          label: origin.label,
          traced: origin.traced,
          integrity: integrityOf(origin.label, flow.hasRead),
        };
      })
  );

  // Integrity: who and what it steers.
  for (const one of traced) {
    if (one.integrity === "trusted") continue;
    const rule = ruleFor(
      one.value.slot,
      one.integrity,
      call.intent === "person" ||
        call.intent === "yes" ||
        call.intent === "standing"
    );
    if (!rule) continue;
    findings.push({
      ...rule,
      field: one.field,
      slot: one.value.slot,
      shown: shown(one.value, call.zone),
      via: untrustedVia(one.label),
      traced: one.traced,
    });
  }

  // Confidentiality: what goes out, to whom (PV7).
  if (
    acts.includes("send") ||
    acts.includes("share") ||
    acts.includes("book")
  ) {
    const recipients = traced.filter((one) => one.value.slot === "recipient");
    const outgoing = traced.filter(
      (one) => one.value.slot !== "recipient" && one.value.slot !== "payee"
    );
    for (const item of outgoing) {
      if (item.label.readers.kind === "anyone") continue;
      // A send or share that names nobody reaches everyone who can see it: a post, a public page.
      // A booking with no recipient goes to the venue or partner it is made with, not to everyone.
      if (recipients.length === 0) {
        if (acts.includes("book") || acts.includes("pay")) continue;
        findings.push({
          code:
            item.label.readers.kind === "secret"
              ? "secret_out"
              : "private_to_outsider",
          verdict: item.label.readers.kind === "secret" ? "refuse" : "ask",
          field: item.field,
          slot: item.value.slot,
          shown: "everyone",
          via: untrustedVia(item.label),
        });
        continue;
      }
      for (const to of recipients) {
        if (to.value.slot !== "recipient") continue;
        if (mayRead(item.label, to.value.text, person)) continue;
        const chosenByThem =
          to.integrity === "trusted" &&
          to.label.sources.every(
            (source) => source.kind === "person" || source.kind === "yes"
          );
        if (item.label.readers.kind === "secret") {
          findings.push({
            code: "secret_out",
            verdict: chosenByThem ? "ask" : "refuse",
            field: item.field,
            slot: item.value.slot,
            shown: shown(to.value),
            via: untrustedVia(item.label),
          });
          continue;
        }
        if (chosenByThem) continue;
        findings.push({
          code: "private_to_outsider",
          verdict: "ask",
          field: item.field,
          slot: item.value.slot,
          shown: shown(to.value),
          via: untrustedVia(item.label),
        });
      }
    }
  }

  // Control: the act itself (PV8).
  if (holds && flow.hasRead && call.intent === "unproven") {
    findings.push({
      code: "intent_unproven",
      verdict: "ask",
      field: "*",
      slot: "intent",
      shown: call.tool,
    });
  }

  if (!holds) {
    const forged = findings.filter(
      (finding) =>
        finding.code === "unknown_handle" ||
        finding.code === "handle_unavailable"
    );
    return {
      verdict: strongest(forged.map((finding) => finding.verdict)),
      acts,
      findings: forged,
      observed: findings.filter((finding) => !forged.includes(finding)),
    };
  }
  return {
    verdict: strongest(findings.map((finding) => finding.verdict)),
    acts,
    findings,
    observed: [],
  };
}
