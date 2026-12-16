/**
 * What a person can say about work under way with no model reading it, and what they are told. A
 * whole message only: anything longer is a sentence, and a model has tools for it.
 */
import type { TaskStatus } from "./task";

const statusAsks =
  /^(?:(?:what'?s the |whats the |task |errands? )?status|any (?:news|updates?)|updates?|how'?s it going|hows it going|how far along|kya hua|kitna hua|kahan tak pahuncha|status batao|what are you (?:working on|doing for me|up to for me)|what(?:'s| is) (?:running|on the go|in progress|pending)|whats (?:running|on the go|in progress|pending)|anything running|(?:show |list )?(?:my |all my )?errands|what are my errands|kya chal raha hai|स्टेटस|स्थिति|क्या चल रहा है|क्या हुआ|कहाँ तक पहुँचा|कितना हुआ)[\s?!.।]*$/iu;

const cancelAsks =
  /^(?:cancel(?: (?:that|it|this|the task|the job|the search|that one|this one|everything|all|all of (?:it|them)))?|stop (?:that|it|this|the task|the job|the search|the research|looking|searching|that one|this one|working on (?:that|it))|cancel kar(?:o| do)?|band kar(?:o| do)?)[\s.!]*$/iu;

/** Words that could be about anything, so they only stop work when it is plainly what they mean. */
const vagueCancelAsks =
  /^(?:never ?mind|nvm|forget (?:that|it)|drop (?:that|it)|rehne do|chhod do)[\s.!]*$/iu;

const everything = /\b(?:everything|all)\b/iu;

export type TaskCommand =
  | { readonly kind: "status" }
  | {
      readonly kind: "cancel";
      readonly all: boolean;
      /** "nvm" and the like, which stop work only in reply to it or right after it spoke. */
      readonly vague: boolean;
    };

export function readTaskCommand(text: string): TaskCommand | undefined {
  const said = text.trim();
  if (statusAsks.test(said)) return { kind: "status" };
  if (cancelAsks.test(said)) {
    return { kind: "cancel", all: everything.test(said), vague: false };
  }
  if (vagueCancelAsks.test(said)) {
    return { kind: "cancel", all: false, vague: true };
  }
  return undefined;
}

/** Whether the last thing we said was about background work: its first line, status or result. */
export function lastSaidWasAboutWork(key: string | undefined) {
  return (
    key !== undefined &&
    (key.includes(":reply:task-") ||
      key.startsWith("task:") ||
      key.startsWith("result:") ||
      key.startsWith("task-words:"))
  );
}

export interface OpenTaskLine {
  readonly id: string;
  readonly label: string;
  readonly status: TaskStatus;
  /** Epoch ms. */
  readonly createdAt: number;
  readonly sourcesRead?: number | undefined;
  /** It is waiting on them, and this is what it asked. */
  readonly question?: string | undefined;
  /**
   * What it has found so far, as code kept it (SXSY3-7): each store's own page's price, or its
   * options, as the job's card says them. Left out where nothing is kept.
   */
  readonly found?: string | undefined;
}

export interface TaskCopy {
  readonly statusQueued: string;
  readonly statusRunning: string;
  readonly statusAsking: string;
  readonly statusChecking: string;
  readonly statusMore: string;
  readonly silence: string;
  /** The silence line with what was found so far (SXSY3-7); without it, the line names none. */
  readonly silenceFound?: string | undefined;
}

function fill(template: string, values: Readonly<Record<string, string>>) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/gu,
    (whole, name: string) => values[name] ?? whole
  );
}

function elapsedWords(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 90
    ? `${String(seconds)}s`
    : `${String(Math.round(seconds / 60))} min`;
}

function statusLine(task: OpenTaskLine, now: number, copy: TaskCopy) {
  const values = {
    label: task.label,
    elapsed: elapsedWords(now - task.createdAt),
    sources: String(task.sourcesRead ?? 0),
    question: task.question ?? "",
  };
  switch (task.status) {
    case "queued":
      return fill(copy.statusQueued, values);
    case "waiting_approval":
      return fill(copy.statusAsking, values);
    case "judging":
      return fill(copy.statusChecking, values);
    default:
      return fill(copy.statusRunning, values);
  }
}

const mostStatusLines = 5;

/** At most five lines, newest work first, and the last says how many it left out. */
export function statusLines(
  tasks: readonly OpenTaskLine[],
  now: number,
  copy: TaskCopy
): readonly string[] {
  const newest = tasks.toSorted((a, b) => b.createdAt - a.createdAt);
  if (newest.length <= mostStatusLines) {
    return newest.map((task) => statusLine(task, now, copy));
  }
  const shown = newest.slice(0, mostStatusLines - 1);
  return [
    ...shown.map((task) => statusLine(task, now, copy)),
    fill(copy.statusMore, { count: String(newest.length - shown.length) }),
  ];
}

/**
 * One concrete line after a silence: which job, how long, and how far it has got, with what it has
 * found so far where code kept any (SXSY3-7), such as the prices read so far and what comes next.
 */
export function silenceLine(
  task: OpenTaskLine,
  now: number,
  copy: Pick<TaskCopy, "silence" | "silenceFound">
) {
  const found = task.found?.trim();
  return fill(
    found === undefined || found === "" || copy.silenceFound === undefined
      ? copy.silence
      : copy.silenceFound,
    {
      label: task.label,
      elapsed: elapsedWords(now - task.createdAt),
      sources: String(task.sourcesRead ?? 0),
      found: found ?? "",
    }
  );
}

const bareAcknowledgement =
  /^(?:ok(?:ay)?|sure|on it|got it|will do|working on it|looking into it|one sec(?:ond)?|give me a (?:sec(?:ond)?|minute)|let me (?:check|look)(?: into it)?|checking|hang on)[\s.!]*$/iu;

/**
 * The first line says what will actually be checked. A model that only acknowledges gets the
 * label said back in its place, because "on it" tells nobody what is going on, with what a job
 * of its kind checks where the copy names that (CV-5, decision KB6).
 */
export function firstLineOf(
  written: string | undefined,
  label: string,
  copy: {
    readonly starting: string;
    readonly startingChecking?: string | undefined;
    readonly checks?: Readonly<Record<string, string>> | undefined;
  },
  kind?: string
) {
  const line = written?.trim().replaceAll(/\s*\n\s*/gu, " ") ?? "";
  if (line !== "" && !bareAcknowledgement.test(line)) return line;
  const checks =
    kind !== undefined &&
    copy.checks !== undefined &&
    Object.hasOwn(copy.checks, kind)
      ? copy.checks[kind]
      : undefined;
  return checks === undefined || copy.startingChecking === undefined
    ? fill(copy.starting, { label })
    : fill(copy.startingChecking, { label, checks });
}
