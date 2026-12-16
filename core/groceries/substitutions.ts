/**
 * Substitutions the person allows (round 2b, builder GR, decision GRQ3). Before the order, each
 * line carries a rule; after it, each swap the shopper proposes is judged against that rule.
 *
 * A swap is accepted only with positive proof: the rule allows that kind of swap, the replacement
 * is the named one or the same brand where the rule says so, it costs no more than the rule's cap,
 * and it names nothing the person avoids. Anything else is asked, or refused where the rule is
 * `none` or the replacement names something they avoid. An unknown line is asked, never accepted.
 * Pure.
 */
import type { CartLine } from "../ports/booking/on-demand";
import type {
  ProposedSubstitution,
  SubstitutionAnswer,
  SubstitutionRule,
} from "../ports/booking/groceries";

/** The cap when a rule names none: a swap may cost up to a tenth more. */
export const defaultMaxRisePercent = 10;

export interface SubstitutionPrefs {
  /** By cart line item id, or by a lower-case word in the line's name ("milk"). */
  readonly rules: Readonly<Record<string, SubstitutionRule>>;
  /** When nothing names a line. Left out, a line is not swapped. */
  readonly fallback?: SubstitutionRule | undefined;
  /** Words the person never wants in a swap: an allergen, "pork", "dairy". Their own list. */
  readonly avoid?: readonly string[] | undefined;
}

const words = (text: string) => text.toLowerCase().normalize("NFKC");

/** The rule for one line: by its item id first, then by a word of its name, then the fallback. */
export function ruleFor(
  prefs: SubstitutionPrefs,
  line: { readonly itemId: string; readonly name: string }
) {
  const byId = prefs.rules[line.itemId];
  if (byId) return byId;
  const name = words(line.name);
  const named = Object.entries(prefs.rules).find(
    ([key]) =>
      key.length > 2 &&
      new RegExp(`\\b${escape(words(key))}\\b`, "u").test(name)
  );
  return (
    named?.[1] ??
    prefs.fallback ??
    ({ mode: "none" } satisfies SubstitutionRule)
  );
}

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** The cart lines with each one's rule as the port's `substitution` flag and a short note. */
export function withRules(
  lines: readonly CartLine[],
  prefs: SubstitutionPrefs
): CartLine[] {
  return lines.map((line) => {
    const rule = ruleFor(prefs, line);
    const note =
      rule.mode === "specific" && rule.replacement
        ? `If out, only ${rule.replacement}`
        : rule.mode === "same_brand"
          ? "If out, same brand only"
          : line.note;
    return {
      ...line,
      substitution: rule.mode === "none" ? "none" : "allow",
      note,
    };
  });
}

export type SwapVerdict =
  | { readonly verdict: "accept" }
  | {
      readonly verdict: "reject";
      readonly why:
        | "not_allowed"
        | "avoided"
        | "not_the_named_one"
        | "other_brand";
    }
  | {
      readonly verdict: "ask";
      readonly why: "costs_more" | "no_rule" | "unclear_brand" | "currency";
    };

function brandOf(name: string) {
  return words(name).split(/\s+/u)[0] ?? "";
}

/** Judge one proposed swap against the person's rule. */
export function judgeSwap(
  proposal: ProposedSubstitution,
  prefs: SubstitutionPrefs | undefined
): SwapVerdict {
  if (!prefs) return { verdict: "ask", why: "no_rule" };
  const replacement = words(proposal.replacementName);
  for (const avoided of prefs.avoid ?? []) {
    const term = words(avoided).trim();
    if (term && new RegExp(`\\b${escape(term)}`, "u").test(replacement)) {
      return { verdict: "reject", why: "avoided" };
    }
  }
  const rule = ruleFor(prefs, {
    itemId: proposal.itemId,
    name: proposal.originalName,
  });
  if (rule.mode === "none") return { verdict: "reject", why: "not_allowed" };
  if (rule.mode === "specific") {
    const named = words(rule.replacement ?? "").trim();
    if (!named || !replacement.includes(named))
      return { verdict: "reject", why: "not_the_named_one" };
  }
  if (rule.mode === "same_brand") {
    const brand = brandOf(proposal.originalName);
    if (!brand) return { verdict: "ask", why: "unclear_brand" };
    if (brandOf(proposal.replacementName) !== brand)
      return { verdict: "reject", why: "other_brand" };
  }
  if (proposal.replacementPrice.currency !== proposal.originalPrice.currency) {
    return { verdict: "ask", why: "currency" };
  }
  const cap = rule.maxRisePercent ?? defaultMaxRisePercent;
  const limit =
    Math.floor(proposal.originalPrice.amountMinor * (100 + cap)) / 100;
  if (proposal.replacementPrice.amountMinor > limit)
    return { verdict: "ask", why: "costs_more" };
  return { verdict: "accept" };
}

/**
 * Every proposal judged: the answers that can go now (accepts and rejects) and the ones to ask the
 * person about, each with why.
 */
export function answerSwaps(
  proposals: readonly ProposedSubstitution[],
  prefs: SubstitutionPrefs | undefined
) {
  const answers: SubstitutionAnswer[] = [];
  const ask: { proposal: ProposedSubstitution; why: string }[] = [];
  for (const proposal of proposals) {
    const judged = judgeSwap(proposal, prefs);
    if (judged.verdict === "ask") ask.push({ proposal, why: judged.why });
    else
      answers.push({
        proposalId: proposal.proposalId,
        accept: judged.verdict === "accept",
      });
  }
  return { answers, ask };
}
