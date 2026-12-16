/**
 * Arithmetic for a job's worker, worked out by our code (decisions OWN58, OWN85 to OWN92): a year's
 * total for 25 users, a gap in per cent, a total per currency. The worker names one operation from
 * a closed list (`core/compute/work-out.ts`) and the figures it works on, each from one read of
 * this job by its evidence id, from their own request, or from an earlier result by its own id,
 * and says what each figure is and what the result is. Our code reads each figure by the one reader
 * (`core/compute/amounts.ts`), checks the read writes it so, works the operation out in exact
 * fractions with its units held, and asks the decision layer whether each read states its figure as
 * what the worker says it is (`core/compute/meaning.ts`): only a clear yes for every one works.
 * The result is kept as a read of the job's own (`execution`, source `work_out`) with each input's
 * label and the result's beside the working, so the judge reads what a figure is, never a value
 * alone, and a later step builds on it by its id, never by its words.
 */
import { z } from "zod";
import { workOutLimits } from "@config/settings";
import {
  exactlyOf,
  figuresIn,
  figureWritten,
  fraction,
  markOf,
  namesFigure,
  passageOf,
  placeOf,
  readFigure,
  sameStated,
  sameValue,
  tokensOf,
} from "@core/compute/amounts";
import type { Located, Token } from "@core/compute/amounts";
import {
  connectorReadSource,
  countListed,
  countWorked,
  dayCounts,
  daysBetween,
  figureLabelSchema,
  listPassageOf,
  operations,
  pathKeys,
  periods,
  unitOf,
  wholeDateOf,
  withPeriod,
  workOut,
} from "@core/compute/work-out";
import type { WholeDate } from "@core/compute/work-out";
import type {
  Operand,
  Period,
  Worked,
  WorkOutRefusal,
} from "@core/compute/work-out";
import {
  workOutNotShownPrefix,
  workOutPrefix,
  workOutRefusedPrefix,
  workOutRefusedSource,
  workOutSource,
} from "@core/orchestration/fan-in";
import { figureTextsOf } from "@core/orchestration/fan-in";
import type { EvidenceItem } from "@core/orchestration/report";
import { db } from "@db";
import { evidenceOfTask, personWordsOf, readTask } from "@db/services/tasks";
import { workOutReading } from "@agent/lib/orchestration/figure-readings";
import { pageZoneOf } from "@agent/lib/pages/zone";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { recordEvidence } from "@agent/lib/orchestration/worker";
import { toolWords } from "@agent/lib/registry/define";
import { defineDynamic, registeredTool } from "@agent/lib/tools/define";

const workOutWords = toolWords("tool/work-out");

export { workOutSource } from "@core/orchestration/fan-in";

/**
 * The evidence_id that names their own request (OWN70): an amount or a count they gave is held to
 * their request's words, its mark and scale as they wrote them, as a read's is.
 */
export const requestEvidenceId = "request";

/**
 * The evidence_id that names today, on their own clock (fd-fix, OWN195): a date for `days_between`
 * our code writes from the job's clock in the zone their conversation stands in, as a source of
 * ours, never a date the worker types. Refused where their zone is not known.
 */
export const todayEvidenceId = "today";

const inputSchema = z.object({
  inputs: z
    .array(
      z.object({
        name: z
          .string()
          .regex(/^[a-z_][a-z0-9_]{0,31}$/u)
          .describe(workOutWords.parameter("inputs.name")),
        value: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .describe(workOutWords.parameter("inputs.value")),
        evidence_id: z
          .string()
          .min(1)
          .max(80)
          .describe(workOutWords.parameter("inputs.evidence_id")),
        is: figureLabelSchema.describe(workOutWords.parameter("inputs.is")),
        per: z
          .enum(periods)
          .optional()
          .describe(workOutWords.parameter("inputs.per")),
      })
    )
    .max(workOutLimits.inputsAtMost)
    .describe(workOutWords.parameter("inputs")),
  operation: z.enum(operations).describe(workOutWords.parameter("operation")),
  to: z.enum(periods).optional().describe(workOutWords.parameter("to")),
  decimals: z
    .number()
    .int()
    .min(0)
    .max(4)
    .optional()
    .describe(workOutWords.parameter("decimals")),
  result_is: figureLabelSchema.describe(workOutWords.parameter("result_is")),
  result_per: z
    .enum(periods)
    .optional()
    .describe(workOutWords.parameter("result_per")),
  counting: z
    .enum(dayCounts)
    .optional()
    .describe(workOutWords.parameter("counting")),
  list: z
    .object({
      evidence_id: z
        .string()
        .min(1)
        .max(80)
        .describe(workOutWords.parameter("list.evidence_id")),
      path: z
        .string()
        .max(120)
        .regex(/^[\p{L}\p{N}_@$-]*(?:\.[\p{L}\p{N}_@$-]+)*$/u)
        .describe(workOutWords.parameter("list.path")),
      is: figureLabelSchema.describe(workOutWords.parameter("list.is")),
      where: z
        .object({
          field: z
            .string()
            .min(1)
            .max(60)
            .regex(/^[\p{L}\p{N}_@$-]+(?:\.[\p{L}\p{N}_@$-]+)*$/u)
            .describe(workOutWords.parameter("list.where.field")),
          is: z
            .string()
            .trim()
            .min(1)
            .max(60)
            .describe(workOutWords.parameter("list.where.is")),
        })
        .optional()
        .describe(workOutWords.parameter("list.where")),
    })
    .optional()
    .describe(workOutWords.parameter("list")),
});

/** A kept result, as our code wrote it: the exact value and its units, so a chain never reads words. */
const keptSchema = z.object({
  worked: z.string(),
  result: z.object({
    value: z.string(),
    is: z.string(),
    per: z.enum(periods).optional(),
  }),
  exact: z.object({
    kind: z.enum(["money", "percent", "count"]),
    // "625/2": a fraction no reader reads as a figure of its own (a slash joins it).
    fraction: z.string().regex(/^-?\d+\/\d+$/u),
    currency: z.string().optional(),
    unit: z.string().optional(),
    // Each currency over or under the other in a rate, in words, so no power reads as a figure.
    units: z.array(z.tuple([z.string(), z.enum(["over", "under"])])),
    mark: z.string().optional(),
  }),
});

/**
 * An earlier result of this job's own, by its id, as an operand: never read from its words. Its
 * kept label and working come with it, so the decision layer reads the worker's new words for it
 * against what it was worked out as (sb-fix-1, F5).
 */
function keptOperand(
  item: EvidenceItem,
  name: string
): (Operand & { readonly is: string; readonly kept: string }) | undefined {
  if (item.kind !== "execution" || item.source !== workOutSource) {
    return undefined;
  }
  if (!item.text.startsWith(workOutPrefix)) return undefined;
  try {
    const parsed = keptSchema.safeParse(
      JSON.parse(item.text.slice(workOutPrefix.length))
    );
    if (!parsed.success) return undefined;
    const { result, exact, worked } = parsed.data;
    const [top = "0", bottom = "1"] = exact.fraction.split("/");
    const value = fraction(BigInt(top), BigInt(bottom));
    const units = new Map(
      exact.units.map(([unit, side]) => [unit, side === "over" ? 1 : -1])
    );
    return {
      name,
      figure: {
        kind: exact.kind,
        value,
        currency: exact.currency,
        decimals: 4,
      },
      unit: exact.unit,
      from: item.id,
      per: result.per,
      mark: exact.mark,
      shown: result.value,
      units: units.size > 1 ? units : undefined,
      is: result.is,
      kept: `What our code worked out earlier: ${result.is}${
        result.per === undefined ? "" : `, for each ${result.per}`
      }. Its working: ${worked}`,
    };
  } catch {
    return undefined;
  }
}

type Refusal =
  | "not_a_figure"
  | "not_a_date"
  | "not_in_read"
  | "no_read"
  | "not_shown_as"
  | "unchecked";

const refused = (why: Refusal | WorkOutRefusal, input?: string) => ({
  worked: false as const,
  why,
  input: input ?? null,
});

/** One input as its kept record names it: a figure, a date or a list. */
interface KeptInput {
  readonly name: string;
  readonly is: string;
  readonly shown: string;
  readonly per?: Period | undefined;
  readonly from: string;
}

/**
 * The kept record of a result: the working, each input's label, and the exact value. A property
 * with no value is left out, as JSON writes it.
 */
function keptText(
  input: z.infer<typeof inputSchema>,
  worked: Worked,
  operands: readonly KeptInput[]
) {
  return `${workOutPrefix}${JSON.stringify({
    operation: input.operation,
    from: [...new Set(operands.map(({ from }) => from))],
    inputs: operands.map((each) => ({
      name: each.name,
      is: each.is,
      value: each.shown,
      per: each.per,
      from: each.from,
    })),
    worked: `${worked.shown} = ${withPeriod(worked.written, worked.per)}`,
    result: { value: worked.written, is: input.result_is, per: worked.per },
    exact: {
      kind: worked.figure.kind,
      fraction: `${worked.figure.value.top.toString()}/${worked.figure.value.bottom.toString()}`,
      currency: worked.figure.currency,
      unit: worked.unit,
      units: [...worked.units].map(([unit, power]) => [
        unit,
        power > 0 ? "over" : "under",
      ]),
      mark: worked.mark,
    },
  })}`;
}

export const workOutTool = registeredTool("tool/work-out", {
  inputSchema,
  async execute(input, context) {
    const identity = taskWorkerIdentity(context.session.auth);
    if (!identity) return refused("no_read");
    const [evidence, task] = await Promise.all([
      evidenceOfTask(db, identity.taskId),
      readTask(db, identity.taskId),
    ]);
    // Their request: the person's own words of what the job asked alone (OWN70, sb-fix-3), never a
    // planner's step labels beside them, so a figure a planner worked out in its head is never
    // taken as theirs. With none, there is no request to name.
    const request =
      task === undefined ? "" : (personWordsOf(task) ?? "").trim();
    const job = {
      taskId: identity.taskId,
      market: identity.market,
      channel: identity.channel,
      subjectHash: identity.subjectHash,
      traceId: identity.traceId,
      request,
    };
    const keep = (text: string, kind: "execution" | "tool_result") =>
      recordEvidence(context, {
        kind,
        source: kind === "execution" ? workOutSource : workOutRefusedSource,
        text,
      });
    // A list names records for a count alone, and a count takes no figure (OWN195).
    if (input.operation === "count") {
      return countOfRecords(input, evidence, job, keep);
    }
    if (input.list !== undefined) return refused("operands");
    if (input.operation === "days_between") {
      const zone =
        task === undefined
          ? undefined
          : await pageZoneOf(task.conversationId).catch(() => undefined);
      return daysOfDates(input, evidence, { ...job, zone }, keep);
    }
    // How days are counted is for days_between alone (OWN213).
    if (input.counting !== undefined) return refused("operands");
    const operands: (Operand & { readonly is: string })[] = [];
    const asked: {
      readonly name: string;
      readonly figure: string;
      readonly exactly?: string | undefined;
      readonly is: string;
      readonly per?: Period | undefined;
      readonly passage: string;
      readonly request: boolean;
    }[] = [];
    // Each place a read writes a figure binds one input at most: a read that writes "A$10" once
    // gives one A$10, never two (sb-fix-1).
    const bound = new Set<string>();
    let unwritten: (typeof input.inputs)[number] | undefined;
    let mismatched: string | undefined;
    for (const each of input.inputs) {
      const item = evidence.find(({ id }) => id === each.evidence_id);
      // An earlier result, by its own id: its exact value, never its words (OWN86). A rate is named
      // as its record writes it (sb-fix-1).
      if (item?.source === workOutSource) {
        const kept = keptOperand(item, each.name);
        if (kept === undefined) return refused("no_read", each.name);
        const given = readFigure(each.value);
        const said = readFigure(kept.shown);
        const same =
          said === undefined
            ? each.value.trim() === kept.shown
            : given !== undefined && namesFigure(given, said);
        if (!same) {
          return refused(
            said !== undefined && given === undefined
              ? "not_a_figure"
              : "not_in_read",
            each.name
          );
        }
        if (bound.has(item.id)) return refused("not_in_read", each.name);
        bound.add(item.id);
        operands.push(kept);
        // The worker's words for it now, read against what it was worked out as (F5).
        asked.push({
          name: each.name,
          figure: kept.shown,
          exactly: exactlyOf(kept.figure),
          is: each.is,
          per: kept.per,
          passage: kept.kept,
          request: false,
        });
        continue;
      }
      const texts =
        each.evidence_id === requestEvidenceId
          ? request === ""
            ? undefined
            : [request]
          : item === undefined || figureTextsOf(item).length === 0
            ? undefined
            : figureTextsOf(item);
      // A read is a read of something (sb-fix-3): never our code's own record of a working, built
      // on only by its id as above, nor words the worker wrote itself (a document it made, a
      // card's heading).
      if (texts === undefined) return refused("no_read", each.name);
      const given = readFigure(each.value);
      if (given === undefined) return refused("not_a_figure", each.name);
      const found = texts.flatMap((text, place) =>
        figuresIn([text]).flatMap((stated) =>
          namesFigure(given, stated)
            ? [
                {
                  stated,
                  text,
                  key: `${each.evidence_id}:${String(place)}:${String(stated.at)}`,
                },
              ]
            : []
        )
      );
      const first = found.find(({ key }) => !bound.has(key));
      if (first === undefined) {
        if (found.length > 0) return refused("not_in_read", each.name);
        unwritten = each;
        break;
      }
      bound.add(first.key);
      // An amount's period is the read's where it writes one beside it (sb-fix-2): the worker's
      // word for it must be that one, and with none said it is that one. "A$150 a year" is never
      // taken as a month's. A count's stays the worker's, read on the decision layer: "12 monthly
      // payments" is twelve payments, not twelve a month.
      const stated =
        first.stated.kind === "money" ? first.stated.per : undefined;
      // A period phrase beside it the reader does not read one way ("A$99 for 3 months", "a
      // fortnight", sb-fix-3) gives it no period, and the worker's is never taken for it.
      const unread =
        first.stated.kind === "money" && first.stated.perUnread === true;
      if (
        ((stated !== undefined && each.per !== stated) || unread) &&
        each.per !== undefined &&
        mismatched === undefined
      ) {
        mismatched = each.name;
      }
      const per = stated ?? (unread ? undefined : each.per);
      operands.push({
        name: each.name,
        figure: first.stated,
        unit: unitOf(first.stated, each.evidence_id),
        from: each.evidence_id,
        per,
        mark: markOf(first.stated),
        shown: first.stated.written,
        is: each.is,
        rate: first.stated.rate,
      });
      asked.push({
        name: each.name,
        figure: first.stated.written,
        exactly: exactlyOf(first.stated),
        is: each.is,
        per,
        passage: passageOf(
          first.text,
          first.stated,
          workOutLimits.passageChars
        ),
        request: each.evidence_id === requestEvidenceId,
      });
    }
    if (unwritten !== undefined) {
      // A figure the read it was named from does not write is kept as our code's refusal, never
      // as a read, so a claim that states it anyway is found wrong and taken out (OWN84).
      await recordEvidence(context, {
        kind: "tool_result",
        source: workOutRefusedSource,
        text: `${workOutRefusedPrefix}${JSON.stringify(unwritten.value)}`,
      });
      return refused("not_in_read", unwritten.name);
    }
    if (mismatched !== undefined) {
      // What the worker's own periods would have come to is kept as refused, before any model is
      // asked, so a claim that states it is taken out (sb-fix-2).
      const claimed = workOut({
        operation: input.operation,
        operands: operands.map((operand) => ({
          ...operand,
          per:
            input.inputs.find(({ name }) => name === operand.name)?.per ??
            operand.per,
        })),
        to: input.to,
        decimals: input.decimals,
        per: input.result_per,
      });
      const value = claimed.worked ? claimed.figure : claimed.blind;
      // Kept only where the worker's periods change the value, not its label alone: "A$150 a
      // year" taken as a month's and made a year's is A$1,800, never what the read's periods give.
      const right = workOut({
        operation: input.operation,
        operands,
        to: input.to,
        decimals: input.decimals,
        per: input.result_per,
      });
      if (
        value !== undefined &&
        !(right.worked && sameValue(right.figure.value, value.value))
      ) {
        await recordEvidence(context, {
          kind: "tool_result",
          source: workOutRefusedSource,
          text: `${workOutNotShownPrefix}${JSON.stringify({
            result: claimed.worked
              ? claimed.written
              : figureWritten(
                  value,
                  value.value.bottom === 1n ? 0 : 2,
                  operands[0]?.mark
                ),
            exact: `${value.value.top.toString()}/${value.value.bottom.toString()}`,
            places: operands.map(({ from, shown }) => `${from}:${shown}`),
          })}`,
        });
      }
      return refused("mixed_periods", mismatched);
    }
    const worked = workOut({
      operation: input.operation,
      operands,
      to: input.to,
      decimals: input.decimals,
      per: input.result_per,
    });
    // A working the decision layer read as not what its worker said stays refused for the job:
    // the same result from any of the same places is not asked again (sb-fix-1, F8).
    const places = operands.map(({ from, shown }) => `${from}:${shown}`);
    if (!worked.worked) {
      // A working our code proved wrong by its units or periods is kept as refused, its value
      // with them set aside beside it, so a claim that states it anyway is taken out (sb-fix-2).
      if (worked.blind !== undefined) {
        await recordEvidence(context, {
          kind: "tool_result",
          source: workOutRefusedSource,
          text: `${workOutNotShownPrefix}${JSON.stringify({
            result: figureWritten(
              worked.blind,
              worked.blind.value.bottom === 1n ? 0 : 2,
              operands[0]?.mark
            ),
            exact: `${worked.blind.value.top.toString()}/${worked.blind.value.bottom.toString()}`,
            places,
          })}`,
        });
      }
      return refused(worked.why);
    }
    if (shownWrongBefore(evidence, worked.figure, places)) {
      return refused("not_shown_as", "result_is");
    }
    // What each figure is, and what the result is, read on the decision layer: only a clear yes
    // for every one works (OWN87, OWN88). Every figure is shown with its period, the result too.
    const read = await workOutReading(job, asked, {
      is: input.result_is,
      written: withPeriod(worked.written, worked.per),
      working: `${worked.shown} = ${withPeriod(worked.written, worked.per)}`,
    });
    if (read === undefined) return refused("unchecked");
    const notShown = asked.find((_, at) => !read.inputs.has(at));
    if (notShown !== undefined || !read.result) {
      // A clear no binds: the result it would have come to is kept as refused, so a claim that
      // states it anyway is taken out and no re-derivation asks it again (F8).
      await recordEvidence(context, {
        kind: "tool_result",
        source: workOutRefusedSource,
        text: `${workOutNotShownPrefix}${JSON.stringify({
          result: worked.written,
          exact: `${worked.figure.value.top.toString()}/${worked.figure.value.bottom.toString()}`,
          places,
        })}`,
      });
      return refused("not_shown_as", notShown?.name ?? "result_is");
    }
    const evidenceId = await recordEvidence(context, {
      kind: "execution",
      source: workOutSource,
      text: keptText(input, worked, operands),
    });
    return {
      worked: true,
      result: worked.written,
      per: worked.per ?? null,
      evidence_id: evidenceId ?? null,
    };
  },
});

type WorkOutInput = z.infer<typeof inputSchema>;

/** Whose job a count or a date working is for, as `workOutReading` takes it. */
type JobOf = Parameters<typeof workOutReading>[0] & {
  readonly request: string;
};

/** How a count or a date working keeps its record: a result, or a refusal of ours. */
type Keep = (
  text: string,
  kind: "execution" | "tool_result"
) => Promise<string | undefined>;

/** An input of a count or a date working as the decision layer is asked about it. */
type AskedInput = Parameters<typeof workOutReading>[1][number];

/**
 * A count or a date working read on the decision layer, then kept (OWN195), as every working is:
 * only a clear yes that each input is what the worker says it is, and that the result is what it
 * says it is, keeps it; a clear no is kept as refused for the job, the same result from the same
 * places never asked again (F8).
 */
async function readAndKeep(
  input: WorkOutInput,
  job: JobOf,
  evidence: readonly EvidenceItem[],
  keep: Keep,
  worked: Worked,
  inputs: readonly (KeptInput & { readonly asked: AskedInput })[]
) {
  const places = inputs.map(({ from, shown }) => `${from}:${shown}`);
  if (shownWrongBefore(evidence, worked.figure, places)) {
    return refused("not_shown_as", "result_is");
  }
  const read = await workOutReading(
    job,
    inputs.map(({ asked }) => asked),
    {
      is: input.result_is,
      written: worked.written,
      working: `${worked.shown} = ${worked.written}`,
    }
  );
  if (read === undefined) return refused("unchecked");
  const notShown = inputs.find((_, at) => !read.inputs.has(at));
  if (notShown !== undefined || !read.result) {
    await keep(
      `${workOutNotShownPrefix}${JSON.stringify({
        result: worked.written,
        exact: `${worked.figure.value.top.toString()}/${worked.figure.value.bottom.toString()}`,
        places,
      })}`,
      "tool_result"
    );
    return refused("not_shown_as", notShown?.name ?? "result_is");
  }
  const evidenceId = await keep(keptText(input, worked, inputs), "execution");
  return {
    worked: true as const,
    result: worked.written,
    per: null,
    evidence_id: evidenceId ?? null,
  };
}

/**
 * `count` (fd-fix, OWN195): the records a structured read of the job lists, counted by our code
 * from the read's own list, never the worker's tally. The worker names the read, the path to its
 * list and, where it counts some of them, a field and the value it holds; our code parses the read
 * whole, walks to the list, counts, and the decision layer reads whether the list's records are
 * what the worker says they are and whether the count is what it says the result is. A read cut
 * short, one that is no list there, or one that says it is a page of more, is refused.
 */
async function countOfRecords(
  input: WorkOutInput,
  evidence: readonly EvidenceItem[],
  job: JobOf,
  keep: Keep
) {
  // Neither is for a period, and neither converts (OWN195); a count counts no days (OWN213).
  if (
    input.to !== undefined ||
    input.result_per !== undefined ||
    input.counting !== undefined
  ) {
    return refused("operands");
  }
  const { list } = input;
  if (list === undefined || input.inputs.length > 0) {
    return refused("operands");
  }
  const item = evidence.find(({ id }) => id === list.evidence_id);
  // Only a structured read of theirs lists records: one our connector door kept (fd-close,
  // OWN196), never a page's words, our own record or words the worker wrote.
  if (
    item?.kind !== "connector" ||
    item.source !== connectorReadSource ||
    figureTextsOf(item).length === 0
  ) {
    return refused("no_read", "list");
  }
  const where =
    list.where === undefined
      ? undefined
      : { field: pathKeys(list.where.field), is: list.where.is };
  const listed = countListed(item.text, { path: pathKeys(list.path), where });
  // A count of none by a value no record holds, where our code cannot show it was named exactly,
  // hands back the values the field holds, each as the list writes it, so the worker counts again
  // by one of them (OWN212): never a none that rests on the decision layer alone.
  if (!listed.worked && listed.why === "no_match") {
    return {
      ...refused(listed.why, "list"),
      values: listed.values.map(([value, records]) => ({ value, records })),
    };
  }
  if (!listed.worked) return refused(listed.why, "list");
  const worked = countWorked(listed, {
    path: list.path,
    where: list.where,
  });
  // Every record of the list, each marked counted or not, for the decision layer to read the
  // count on (fd-close, OWN196); a list too long to show whole is refused, never read on less.
  const digest = listPassageOf(
    { path: list.path, where: list.where, listed },
    item.text,
    workOutLimits
  );
  if (digest === undefined) return refused("list_long", "list");
  const { records, passage } = digest;
  return readAndKeep(input, job, evidence, keep, worked, [
    {
      name: "records",
      is: list.is,
      shown: records,
      from: item.id,
      asked: {
        figure: records,
        is: list.is,
        passage,
        request: false,
      },
    },
  ]);
}

/**
 * Whether the words right after a date write a time of day with it (fd-close, OWN196): "T22:00",
 * " 10:00:00 +1100", " at 5pm". Such a date may be another zone's day than theirs.
 */
const withTimeOfDay = (after: string) =>
  /^(?:T\d|,?\s+(?:at\s+)?\d{1,2}(?::\d{2}|\s?[ap]\.?m\b))/iu.test(after);

/**
 * A time of day written anywhere: "23:30", "22h00", "10pm", "10 a.m.", "noon", "midnight", and
 * (OWN238) "23.30" not after a currency sign, "14 Uhr", "23h" and "2330 hrs". Only ever a refusal
 * of a date beside it (OWN214), so a form read too broadly costs a date, never grants one.
 */
const timeOfDay = new RegExp(
  [
    /(?<![\p{N}])\d{1,2}(?:[:h]\d{2}(?![\p{N}])|\s?[ap]\.?m(?![\p{L}]))/u
      .source,
    /(?<![\p{L}])(?:noon|midday|midnight)(?![\p{L}])/u.source,
    /(?<![\p{N}\p{Sc}.,])(?:[01]?\d|2[0-3])\.[0-5]\d(?![\p{N}%])/u.source,
    /(?<![\p{N}.,])\d{1,2}\s?(?:uhr|h)(?![\p{L}\p{N}])/u.source,
    /(?<![\p{N}.,])(?:[01]\d|2[0-3])[0-5]\d\s?(?:hrs|hours|h)(?![\p{L}])/u
      .source,
  ].join("|"),
  "iu"
);

/**
 * Where the sentence a date stands in begins and ends (OWN214): at a line's end, a quote (a field
 * of a structured read), a "!" or "?", or a stop after a word of two letters or more followed by
 * a space, so "10 a.m. on 6 December" stays one sentence. Read past the date's own words.
 */
function sentenceAround(text: string, at: number, end: number) {
  let start = 0;
  for (const found of text.slice(0, at).matchAll(sentenceEnds)) {
    start = found.index + found[0].length;
  }
  const next = text.slice(end).search(sentenceEnd);
  return {
    before: text.slice(start, at),
    after: text.slice(end, next === -1 ? text.length : end + next),
  };
}

const sentenceEnd = /[\n"!?]|(?<=[\p{L}\p{N}]{2})\.(?=\s|$)/u;
const sentenceEnds = new RegExp(sentenceEnd.source, "gu");

/**
 * Whether a date's sentence writes a time of day anywhere, before it or after it (OWN214, the
 * figures verifier's low): "departs 23:30 UTC on 6 December 2026", "Sat 22:00, 6 Dec 2026". Such a
 * date may be another zone's day than theirs, so it is refused, never taken as theirs.
 */
function timeInSentence(text: string, at: number, end: number) {
  if (withTimeOfDay(text.slice(end))) return true;
  const { before, after } = sentenceAround(text, at, end);
  return timeOfDay.test(before) || timeOfDay.test(after);
}

/** The one date a value writes, whole, as our reader reads it; undefined for any other. */
function dateTokenOf(value: string) {
  const tokens = tokensOf(value);
  const [only] = tokens;
  return tokens.length === 1 &&
    only?.class === "not_figure" &&
    only.why === "date"
    ? only
    : undefined;
}

/** Today on their own clock, as our reader writes a date, or undefined where their zone is unknown. */
function todayOn(zone: string | undefined) {
  if (zone === undefined) return undefined;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      day: "numeric",
      month: "long",
      year: "numeric",
    }).formatToParts(Date.now());
    const part = (type: string) =>
      parts.find((each) => each.type === type)?.value ?? "";
    const written = `${part("day")} ${part("month")} ${part("year")}`;
    const token = dateTokenOf(written);
    const whole = wholeDateOf(token?.date);
    return token === undefined || whole === undefined
      ? undefined
      : { token, whole, written };
  } catch {
    return undefined;
  }
}

/**
 * `days_between` (fd-fix, OWN195): the days from the first date to the second, each a whole date
 * our reader reads where the worker says it is written (a read of this job, their request), or
 * today on their own clock (`today`), worked out by our code by the calendar. A date with no year,
 * or one written either way round, is refused: no year is ever taken from anywhere but its words.
 * Each date is then read on the decision layer as what the worker says it is, and the result as
 * what it says the result is.
 */
async function daysOfDates(
  input: WorkOutInput,
  evidence: readonly EvidenceItem[],
  job: JobOf & { readonly zone: string | undefined },
  keep: Keep
) {
  // Neither is for a period, and neither converts (OWN195).
  if (input.to !== undefined || input.result_per !== undefined) {
    return refused("operands");
  }
  if (input.inputs.length !== 2) return refused("operands");
  const names = new Set(input.inputs.map(({ name }) => name));
  if (names.size !== input.inputs.length) return refused("operands");
  const bound = new Set<string>();
  const dates: (KeptInput & {
    readonly asked: AskedInput;
    readonly whole: WholeDate;
  })[] = [];
  for (const each of input.inputs) {
    if (each.evidence_id === todayEvidenceId) {
      const today = todayOn(job.zone);
      if (today === undefined) return refused("no_read", each.name);
      const given = dateTokenOf(each.value);
      const named =
        each.value.trim().toLowerCase() === "today" ||
        (given !== undefined && sameStated(given, today.token));
      if (!named) return refused("not_in_read", each.name);
      dates.push({
        name: each.name,
        is: each.is,
        shown: today.written,
        from: todayEvidenceId,
        whole: today.whole,
        asked: {
          figure: today.written,
          is: each.is,
          passage: `Today on their own clock, by our code: ${today.written}.`,
          request: false,
        },
      });
      continue;
    }
    const given = dateTokenOf(each.value);
    if (given === undefined) return refused("not_a_date", each.name);
    const item = evidence.find(({ id }) => id === each.evidence_id);
    const texts =
      each.evidence_id === requestEvidenceId
        ? job.request === ""
          ? undefined
          : [job.request]
        : item === undefined || figureTextsOf(item).length === 0
          ? undefined
          : figureTextsOf(item);
    if (texts === undefined) return refused("no_read", each.name);
    const found = texts.flatMap((text, place) =>
      tokensOf(text).flatMap((stated: Token) =>
        sameStated(given, stated)
          ? [
              {
                stated,
                text,
                key: `${each.evidence_id}:${String(place)}:${String(placeOf(stated).at)}`,
              },
            ]
          : []
      )
    );
    const first = found.find(({ key }) => !bound.has(key));
    if (first === undefined) return refused("not_in_read", each.name);
    bound.add(first.key);
    const { stated } = first;
    // The read's own date, whole: never a year or an order the worker added to it. A date written
    // with a time of day ("2026-12-06T22:00:00Z", "3 Dec 2026 10:00 +1100") may be another zone's
    // day than theirs, so it is refused, never taken as theirs (fd-close, OWN196).
    // Nor one whose sentence writes a time of day anywhere, before it too (OWN214).
    const whole =
      stated.class === "not_figure" &&
      !timeInSentence(first.text, placeOf(stated).at, placeOf(stated).end)
        ? wholeDateOf(stated.date)
        : undefined;
    if (whole === undefined) return refused("inexact_date", each.name);
    const shown = placeOf(stated).written;
    dates.push({
      name: each.name,
      is: each.is,
      shown,
      from: each.evidence_id,
      whole,
      asked: {
        figure: shown,
        exactly: `exactly ${String(whole.year)}-${String(whole.month).padStart(2, "0")}-${String(whole.day).padStart(2, "0")}`,
        is: each.is,
        passage: passageOf(
          first.text,
          placeOf(stated),
          workOutLimits.passageChars
        ),
        request: each.evidence_id === requestEvidenceId,
      },
    });
  }
  const [from, to] = dates;
  if (from === undefined || to === undefined) return refused("operands");
  const worked = daysBetween(
    from.whole,
    to.whole,
    { from: from.shown, to: to.shown },
    input.counting
  );
  return readAndKeep(input, job, evidence, keep, worked, dates);
}

const notShownSchema = z.object({
  exact: z.string().regex(/^-?\d+\/\d+$/u),
  places: z.array(z.string()),
});

/**
 * Whether this job's decision layer read a working as not what its worker said, for the same
 * result from any of the same places (F8): then no rewording of its labels asks it again.
 */
function shownWrongBefore(
  evidence: readonly EvidenceItem[],
  result: Pick<Located, "value">,
  places: readonly string[]
) {
  return evidence.some((item) => {
    if (
      item.source !== workOutRefusedSource ||
      !item.text.startsWith(workOutNotShownPrefix)
    ) {
      return false;
    }
    try {
      const parsed = notShownSchema.safeParse(
        JSON.parse(item.text.slice(workOutNotShownPrefix.length))
      );
      if (!parsed.success) return false;
      const [top = "0", bottom = "1"] = parsed.data.exact.split("/");
      return (
        sameValue(fraction(BigInt(top), BigInt(bottom)), result.value) &&
        parsed.data.places.some((place) => places.includes(place))
      );
    } catch {
      return false;
    }
  });
}

export default defineDynamic((context) =>
  taskWorkerIdentity(context.session.auth) ? { "work-out": workOutTool } : null
);
