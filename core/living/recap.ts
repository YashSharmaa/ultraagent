/**
 * The weekly "what I did for you" card (bet 20, decision AT12; A-15). Drawn from the ledger and from
 * nowhere else: each line is a count of rows the ledger holds about them this week, so nothing a
 * model remembers doing can get a line, and nothing done is left out by a model forgetting it. What
 * can still be undone from our own rows (a page still shared, a watch or an automation set this
 * week) gets a button that does exactly that. A week with nothing on the record says so in one
 * line. Every word is code's own, from rows and fixed copy. Pure.
 */
import type { AutomationCopy } from "../automations/copy";
import { fill } from "../automations/words";
import type { Button, ButtonRows } from "../ports/channel";

/** A ledger row, as much of it as a recap reads: codes only, never words. */
export interface RecapRow {
  readonly type: string;
  readonly reasonCode?: string | null | undefined;
  readonly decision?: string | null | undefined;
  readonly traceId?: string | null | undefined;
}

/** Something done this week that can still be undone from our own rows. */
export interface RecapUndo {
  readonly kind: "page" | "watch" | "automation";
  /** The row it undoes, by its id. */
  readonly id: string;
  /** What it is, in their words or the page's title, as the button says it. */
  readonly label: string;
}

/** How many of each kind of thing done, from the rows. */
export interface RecapCounts {
  readonly sent: number;
  readonly wrote: number;
  readonly placed: number;
  readonly handed: number;
  readonly shared: number;
  readonly told: number;
  readonly jobs: number;
  readonly stopped: number;
}

const toldReasons: ReadonlySet<string> = new Set([
  "reminder",
  "report",
  "reminder_no_health",
  "report_no_health",
]);

/** The week's counts, by the ledger's own types. */
export function recapCounts(rows: readonly RecapRow[]): RecapCounts {
  const of = (type: string) => rows.filter((row) => row.type === type);
  const finished = new Set(
    of("task.ended")
      .filter((row) => row.decision === "done")
      .map((row) => row.traceId ?? undefined)
      .filter((trace): trace is string => trace !== undefined)
  );
  return {
    sent: of("send.third_party").length,
    wrote: of("connector.write").length,
    placed: of("purchase.submitted").length,
    handed: of("purchase.handoff_sent").length,
    shared: of("page.shared").length,
    told: of("send.proactive").filter((row) =>
      toldReasons.has(row.reasonCode ?? "")
    ).length,
    jobs: finished.size,
    stopped: of("send.blocked").length,
  };
}

function counted(count: number, one: string, many: string) {
  return { count: String(count), word: count === 1 ? one : many };
}

/** The undo buttons' key: `n:q<what>:<id>`, eight characters of the row's id. */
function recapUndoKey(undo: Pick<RecapUndo, "kind" | "id">) {
  const letter = undo.kind === "page" ? "s" : undo.kind === "watch" ? "w" : "p";
  return `n:q${letter}:${undo.id.replaceAll("-", "").slice(0, 8)}`;
}

export function readRecapUndoKey(
  value: string
): { readonly kind: RecapUndo["kind"]; readonly id: string } | undefined {
  const match = /^n:q([swp]):([0-9a-f]{8})$/u.exec(value);
  if (!match?.[1] || !match[2]) return undefined;
  const kind =
    match[1] === "s" ? "page" : match[1] === "w" ? "watch" : "automation";
  return { kind, id: match[2] };
}

const mostUndos = 4;

function shortLabel(label: string) {
  const line = label.replaceAll(/\s+/gu, " ").trim();
  return line.length <= 28 ? line : `${line.slice(0, 27).trimEnd()}…`;
}

/** The recap's words and its buttons, and whether the week held nothing worth a line. */
export interface RecapCard {
  readonly text: string;
  readonly buttons?: ButtonRows | undefined;
  readonly empty: boolean;
}

/** The recap's words and its buttons. */
export function recapCard(input: {
  readonly rows: readonly RecapRow[];
  readonly undos: readonly RecapUndo[];
  /** Their standing errands now, by kind, for the line that says what is still running. */
  readonly standing: {
    readonly watches: number;
    readonly automations: number;
    readonly routines: number;
    readonly reminders: number;
  };
  readonly copy: AutomationCopy;
}): RecapCard {
  const { copy } = input;
  const counts = recapCounts(input.rows);
  const lines: string[] = [];
  const add = (
    template: string,
    key: string,
    count: number,
    one: string,
    many: string
  ) => {
    if (count <= 0) return;
    const { count: shown, word } = counted(count, one, many);
    lines.push(`• ${fill(template, { count: shown, [key]: word })}`);
  };
  add(copy.recapSent, "messages", counts.sent, "message", "messages");
  add(copy.recapWrote, "changes", counts.wrote, "change", "changes");
  add(copy.recapPlaced, "orders", counts.placed, "order", "orders");
  add(copy.recapHanded, "payments", counts.handed, "payment", "payments");
  add(copy.recapShared, "pages", counts.shared, "page", "pages");
  add(
    copy.recapTold,
    "alerts",
    counts.told,
    "alert or reminder",
    "alerts and reminders"
  );
  add(copy.recapJobs, "jobs", counts.jobs, "job", "jobs");
  add(copy.recapStopped, "sends", counts.stopped, "send", "sends");
  if (lines.length === 0) {
    return { text: copy.recapNone, empty: true };
  }
  const standing = [
    input.standing.watches > 0
      ? `${String(input.standing.watches)} ${input.standing.watches === 1 ? "watch" : "watches"}`
      : undefined,
    input.standing.automations > 0
      ? `${String(input.standing.automations)} ${input.standing.automations === 1 ? "automation" : "automations"}`
      : undefined,
    input.standing.routines > 0
      ? `${String(input.standing.routines)} ${input.standing.routines === 1 ? "routine" : "routines"}`
      : undefined,
    input.standing.reminders > 0
      ? `${String(input.standing.reminders)} ${input.standing.reminders === 1 ? "reminder" : "reminders"}`
      : undefined,
  ].filter((part): part is string => part !== undefined);
  const undos = input.undos.slice(0, mostUndos);
  const text = [
    copy.recapHead,
    ...lines,
    ...(standing.length === 0
      ? []
      : [`${copy.recapStanding} ${standing.join(", ")}.`]),
    ...(undos.length === 0 ? [] : [copy.recapUndoNote]),
    copy.recapFoot,
  ].join("\n");
  const buttons: Button[][] = undos.map((undo) => [
    {
      kind: "callback",
      label:
        undo.kind === "page"
          ? fill(copy.buttonStopSharing, { title: shortLabel(undo.label) })
          : undo.kind === "watch"
            ? fill(copy.buttonStopWatch, { label: shortLabel(undo.label) })
            : fill(copy.buttonPauseAutomation, {
                label: shortLabel(undo.label),
              }),
      value: recapUndoKey(undo),
    },
  ]);
  return {
    text,
    buttons: buttons.length === 0 ? undefined : buttons,
    empty: false,
  };
}
