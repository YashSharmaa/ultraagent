/**
 * How a read of their records is kept on the job's record (decision OWN2): one evidence item per
 * call, of kind `connector` and source `connector_records`, whose text is JSON our code wrote: what
 * was read (`read`) and each row's id and line. The line is what a claim says to stand on it with
 * no model asked (`recordsBacked`, OWN3), so the text is never cut through: rows are left off the
 * end until it fits, and the read says how many went. A disconnect deletes the item by its source,
 * and delivery deletes every item of the job. Pure.
 */
import { z } from "zod";
import type { JsonObject } from "../control-plane/types";

/** The source every records item is kept under, which the judge and a disconnect read. */
export const recordsSource = "connector_records";

/** The most one item's text may run to, as every connector read is held to. */
const recordsTextMost = 20_000;

const rowLineSchema = z.object({
  row: z.string().min(1).max(40),
  line: z.string().min(1).max(600),
  /**
   * The thread the row turns on, by its mailbox's own id (QCN35): the one thread a worker may read
   * after the count to give that row a reason. An id, never words.
   */
  thread: z.string().min(1).max(400).optional(),
});

const recordsTextSchema = z.object({
  read: z.record(z.string(), z.unknown()),
  rows: z.array(rowLineSchema),
});

export type RowLine = z.infer<typeof rowLineSchema>;

/**
 * The item's text: the read and as many rows as fit, whole, in order. `read.rows_left_off` says
 * how many did not, where any did not.
 */
export function recordsEvidenceText(
  read: JsonObject,
  rows: readonly RowLine[]
) {
  for (let kept = rows.length; kept >= 0; kept -= 1) {
    const left = rows.length - kept;
    const text = JSON.stringify({
      read: left === 0 ? read : { ...read, rows_left_off: left },
      rows: rows.slice(0, kept),
    });
    if (text.length <= recordsTextMost) return { text, kept };
  }
  return { text: JSON.stringify({ read, rows: [] }), kept: 0 };
}

/** Each row's id and line in a records item's text, or none where it cannot be read whole. */
export function recordLinesOf(text: string): readonly RowLine[] {
  try {
    const parsed = recordsTextSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.rows : [];
  } catch {
    return [];
  }
}

const listedSchema = z.object({
  read: z.object({
    listed: z.array(z.string().min(1).max(40)).optional(),
    gone_quiet: z.array(z.string().min(1).max(40)).optional(),
    /** How many the read line counts as gone quiet each way, each person once (QCN43). */
    quiet: z
      .object({
        owed: z.number().int().min(0),
        unanswered: z.number().int().min(0),
      })
      .nullable()
      .optional(),
  }),
});

/**
 * The rows the count itself chose for the answer's list, in its own order (QCN33): `read.listed`,
 * as the count wrote it, every row it found gone quiet, `read.gone_quiet` (QCN40), and how many its
 * line counts as gone quiet (`counted`, QCN43), past the rows it handed back too. None where the read
 * lists none or cannot be read.
 */
export function listedRowsOf(text: string) {
  const none: readonly string[] = [];
  const nothing = { listed: none, quiet: none, counted: 0 };
  try {
    const parsed = listedSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return nothing;
    const { listed, gone_quiet: quiet, quiet: kinds } = parsed.data.read;
    return {
      listed: listed ?? none,
      quiet: quiet ?? none,
      counted: (kinds?.owed ?? 0) + (kinds?.unanswered ?? 0),
    };
  } catch {
    return nothing;
  }
}

const countedSchema = z.object({
  read: z.object({
    source: z.string(),
    provider: z.string().nullable().optional(),
    rows: z.number().optional(),
  }),
  rows: z.array(rowLineSchema),
});

/**
 * Whether a job's records reads hold a count of this mailbox with rows (QCN35), and the threads
 * its listed rows turn on: after it, a worker answers from the rows, and reads only those threads.
 * Undefined where no such count was made.
 */
export function mailCountIn(
  texts: readonly string[],
  provider: "google" | "microsoft"
): { readonly threads: ReadonlySet<string> } | undefined {
  let counted = false;
  const threads = new Set<string>();
  for (const text of texts) {
    try {
      const parsed = countedSchema.safeParse(JSON.parse(text));
      if (
        !parsed.success ||
        parsed.data.read.source !== "mail" ||
        parsed.data.read.provider !== provider ||
        parsed.data.rows.length === 0
      ) {
        continue;
      }
      counted = true;
      for (const { thread } of parsed.data.rows) {
        if (thread !== undefined) threads.add(thread);
      }
    } catch {
      continue;
    }
  }
  return counted ? { threads } : undefined;
}

/** Spaces as one, so a line said with its spacing changed is still that line. */
export function spacedAsOne(text: string) {
  return text.replaceAll(/\s+/gu, " ").trim();
}
