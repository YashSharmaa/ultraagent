/**
 * Reading only what bears on the job. A worker's search results and the parts of a page it opens
 * are each asked one question on the decision model before the worker's own model reads them, and
 * code decides from the answers: a confident no is left out, anything else stays, and a failed
 * call keeps everything. The judge still sees all of it, because evidence is recorded whole.
 */
import type { RegistryView } from "../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion, LlmMessage } from "../ports/llm";
import { asUntrustedData } from "../safety/untrusted";
import { chanceOfYes } from "../turn/chance";
import { relevanceQuestion, relevanceThresholds } from "../turn/questions";

/** One question each, and no more than this many in a request. */
const mostItemsAsked = 24;
const partChars = 1400;

export function relevanceInput(
  prompts: RegistryView,
  job: {
    readonly request: string;
    readonly assignment: string;
  }
): readonly LlmMessage[] {
  return [
    {
      role: "system",
      content: [
        {
          type: "text",
          text: prompts.text("system/research-relevance"),
        },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: `<job>\n<person_asked>${asUntrustedData(job.request)}</person_asked>\n<task>${asUntrustedData(job.assignment)}</task>\n</job>`,
        },
      ],
    },
  ];
}

export function itemQuestions(
  prompts: RegistryView,
  what: "search result" | "part of a page",
  items: readonly string[]
): readonly DecideQuestion[] {
  return items
    .slice(0, mostItemsAsked)
    .map((item, index) =>
      relevanceQuestion(
        prompts,
        `item_${String(index)}`,
        what,
        asUntrustedData(item)
      )
    );
}

/**
 * Which items stay, by index. Unasked, unanswered or refused stays. If every one was a confident
 * no, the likeliest stays anyway, because a whole result set judged off topic is more often a
 * reading that went wrong than a search that found nothing.
 */
export function keptItems(
  count: number,
  answers: readonly DecideAnswer[] | undefined
) {
  if (!answers) return Array.from({ length: count }, (_, index) => index);
  const probability = (index: number) => {
    const answer = answers.find(
      (candidate) => candidate.id === `item_${String(index)}`
    );
    if (answer?.value !== true && answer?.value !== false) return undefined;
    // A value with no chance is as unanswered as none, so the item stays (decision QQ1).
    return chanceOfYes(answer);
  };
  const kept = Array.from({ length: count }, (_, index) => index).filter(
    (index) => {
      const p = probability(index);
      return p === undefined || p >= relevanceThresholds.dropBelow;
    }
  );
  if (kept.length > 0) return kept;
  const best = Array.from({ length: count }, (_, index) => index).toSorted(
    (a, b) => (probability(b) ?? 0) - (probability(a) ?? 0)
  )[0];
  return best === undefined ? [] : [best];
}

/** A page in parts of about a screen each, split at paragraphs where it can be. */
export function pageParts(text: string): string[] {
  const paragraphs = text
    .split(/\n{2,}|\n(?=\S)/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const parts: string[] = [];
  let current = "";
  for (const paragraph of paragraphs) {
    if (current !== "" && current.length + paragraph.length > partChars) {
      parts.push(current);
      current = "";
    }
    if (paragraph.length > partChars) {
      for (let at = 0; at < paragraph.length; at += partChars) {
        parts.push(paragraph.slice(at, at + partChars));
      }
      continue;
    }
    current = current === "" ? paragraph : `${current}\n${paragraph}`;
  }
  if (current !== "") parts.push(current);
  return parts;
}

/**
 * What of a page goes to the worker: its first part always, since that is where a page says what
 * it is, every part not judged off topic, and every part past what was asked about.
 */
export function keptParts(
  parts: readonly string[],
  answers: readonly DecideAnswer[] | undefined
) {
  const asked = Math.min(parts.length, mostItemsAsked);
  const kept = new Set(keptItems(asked, answers));
  kept.add(0);
  return parts.filter((_, index) => index >= asked || kept.has(index));
}
