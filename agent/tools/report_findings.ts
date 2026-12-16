/**
 * A worker's items from their own mail or calendar (wave 8, 8A; decision CH9): each bill with its
 * due date, each event with its day, copied as the reading writes it with that reading's
 * `evidence_id`, and kept only as far as that reading shows it, by code. A chain's next steps act
 * on these items and nothing else, so a reminder or a calendar entry is never bound to a model's
 * guess: "go through my mail from the last 3 days, find every bill due this week, put each on my
 * calendar and remind me the day before each" (X-O9).
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { statesOnlyWhatStood } from "@core/orchestration/fan-in";
import { formats } from "@core/ports/formats";
import { db } from "@db";
import { evidenceOfTask } from "@db/services/tasks";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const reportFindingsWords = toolWords("tool/report-findings");

const itemSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe(reportFindingsWords.parameter("items.title")),
  date: formats
    .isoDate()
    .optional()
    .describe(reportFindingsWords.parameter("items.date")),
  amount: z
    .string()
    .trim()
    .max(40)
    .optional()
    .describe(reportFindingsWords.parameter("items.amount")),
  note: z.string().trim().max(160).optional(),
  evidence_id: z
    .string()
    .min(1)
    .max(80)
    .describe(reportFindingsWords.parameter("items.evidence_id")),
});

/**
 * What `report_findings` takes (CH9): each item in the worker's own words, its title kept only where
 * most of its words are in the read it cites, its day and amount only where that read shows them.
 * Exported for the census of a worker's words (RSA85, `tests/source/exit-census.test.ts`).
 */
export const reportFindingsInput = z.object({
  items: z.array(itemSchema).min(1).max(20),
});

const monthNames = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

/** Words of a title worth matching: not joining words, and not a letter or two. */
function namingWords(text: string) {
  return text
    .toLowerCase()
    .normalize("NFKC")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(
      (word) =>
        word.length > 2 &&
        !/^(?:and|the|for|with|from|your|you|this|that|bill)$/u.test(word)
    );
}

/** Whether a reading writes this day in any of the ways mail writes a date. */
function showsDay(text: string, date: string) {
  const [year, month, day] = date.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    return false;
  }
  const name = monthNames[month - 1] ?? "";
  const lower = text.toLowerCase();
  const d = String(day);
  const dd = d.padStart(2, "0");
  const mm = String(month).padStart(2, "0");
  return (
    lower.includes(date) ||
    new RegExp(`(?<!\\d)0?${d}(?:st|nd|rd|th)?\\s+${name}`, "u").test(lower) ||
    new RegExp(`${name}[a-z]*\\.?\\s+0?${d}(?!\\d)`, "u").test(lower) ||
    lower.includes(`${dd}/${mm}/${String(year)}`) ||
    lower.includes(`${mm}/${dd}/${String(year)}`) ||
    lower.includes(`${dd}-${mm}-${String(year)}`)
  );
}

/**
 * Whether a reading shows this amount, by the one reader (sc-fix, live on main before): the same
 * figure in the normal form, its currency included, never a piece of a longer one, so "$50" never
 * stands on a mail's "$500" nor "A$50" on "US$50". An amount with no figure in it shows nothing.
 */
function showsAmount(text: string, amount: string) {
  return /\d/u.test(amount) && statesOnlyWhatStood(amount, [text]);
}

/** Whether a reading shows an item: most of its title's words, its day and its amount. */
export function readingShows(text: string, item: z.infer<typeof itemSchema>) {
  const words = namingWords(item.title);
  const held = new Set(namingWords(text));
  const named =
    words.length === 0 ||
    words.filter((word) => held.has(word)).length / words.length >= 0.6;
  if (!named) return false;
  if (item.date !== undefined && !showsDay(text, item.date)) return false;
  if (item.amount !== undefined && !showsAmount(text, item.amount)) {
    return false;
  }
  return true;
}

export const reportFindings = registeredTool("tool/report-findings", {
  inputSchema: reportFindingsInput,
  async execute(input, context) {
    const identity = taskWorkerIdentity(context.session.auth);
    if (!identity) {
      return { kept: 0, note: "Findings are kept only on a background job." };
    }
    const evidence = await evidenceOfTask(db, identity.taskId);
    // Each kept item names the read it was kept against and keeps its amount (read by code) apart
    // from its note (the worker's own words), so a chain's next step checks the title and the note
    // against that job's reads, and says the record's own safe fields where it cannot (RSA85).
    const kept: {
      readonly title: string;
      readonly date?: string | undefined;
      readonly amount?: string | undefined;
      readonly note?: string | undefined;
      readonly evidence_id: string;
    }[] = [];
    const dropped: string[] = [];
    for (const item of input.items) {
      const reading = evidence.find(({ id }) => id === item.evidence_id);
      if (!reading || !readingShows(reading.text, item)) {
        dropped.push(item.title);
        continue;
      }
      kept.push({
        title: item.title,
        date: item.date,
        amount: item.amount,
        note: item.note === "" ? undefined : item.note,
        evidence_id: item.evidence_id,
      });
    }
    const evidenceId =
      kept.length === 0
        ? undefined
        : await recordEvidence(context, {
            kind: "tool_result",
            source: "report_findings",
            text: `Items its reads showed: ${JSON.stringify(kept)}`,
          });
    return {
      kept: kept.length,
      evidence_id: evidenceId,
      dropped,
      note:
        dropped.length > 0
          ? "Those dropped were not shown by the reading you named: read the mail that shows each, then report it again with that reading's evidence_id."
          : "Kept. Cite this evidence_id for them in finish_task.",
    };
  },
});

export default defineDynamic((context) =>
  taskWorkerIdentity(context.session.auth)
    ? { report_findings: reportFindings }
    : null
);
