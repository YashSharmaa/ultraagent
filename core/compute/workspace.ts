/**
 * A person's workspace (decisions HX160 to HX169): one per person in their market's cell, shared
 * across every channel of theirs, and a layer over the stores that already hold the bytes. It is
 * never a second store: its index says where each file of theirs already lives and when it was
 * last used, and nothing else.
 *
 * - `in/` the files they sent, byte for byte (`core/media/originals.ts`, HX14);
 * - `out/` what we made for them, versioned by name (made files, HX17);
 * - `projects/<name>/` a code job's working folder, kept in their sealed project (HX61);
 * - `jobs/` the progress and results of their long jobs (`run_job`, HX95).
 *
 * A file they sent is kept 7 days after it arrived, however lately it was used (finding 111), and
 * any other 7 days after its last use; the reaper removes it then; forgetting,
 * "delete everything" and disconnecting remove it at once. What a model is shown of it is
 * metadata only (a name of ours or theirs, a kind, a size and dates), never anything read from
 * inside a file. Pure.
 */
import { z } from "zod";
import { originalKinds, sizeWords } from "../media/originals";
import type { OriginalKind } from "../media/originals";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;
const mib = 1024 * 1024;
const gib = 1024 * mib;

/** The dedicated places inside a workspace, in the order a listing shows them. */
export const workspacePlaces = ["in", "out", "projects", "jobs"] as const;
export type WorkspacePlace = (typeof workspacePlaces)[number];

/** What an entry is: a file by what its bytes are, a project's folder, or a long job's record. */
const workspaceKinds = [...originalKinds, "folder", "job"] as const;
export type WorkspaceKind = (typeof workspaceKinds)[number];

export const workspaceLimits = {
  /** A file is kept this long after its last use (HX161). */
  keptDays: 7,
  /** A waiting job's file that would go sooner than this gets a dated line first (HX161). */
  noticeHours: 24,
  /** The most entries one listing hands a model. */
  maxListed: 40,
  /**
   * A used file's bytes are written onto themselves at most this often: the bucket's own rule
   * counts from creation, so a file used every day would otherwise age out under it (SR8).
   */
  refreshEveryMs: dayMs,
  /** A long job's card moves at least this often while it runs (HX165). */
  progressEveryMs: minuteMs,
  /** A long job's project is saved at least this often while it runs, so a lost machine loses less. */
  checkpointEveryMs: 10 * minuteMs,
  /** How long a long job that lost its machine can be picked up again: its files' own days. */
  resumableDays: 7,
} as const;

/** When an entry goes: 7 days after its last use, or later where its own store keeps it longer. */
export function keptUntilOf(lastUsedAt: number, floor = 0) {
  return Math.max(lastUsedAt + workspaceLimits.keptDays * dayMs, floor);
}

// Quotas ----------------------------------------------------------------------------------------

export interface WorkspaceQuota {
  /** Bytes kept across every place. */
  readonly bytes: number;
  /** Entries kept across every place. */
  readonly files: number;
  /** Long jobs running at once. */
  readonly jobsAtOnce: number;
}

/**
 * Per plan, by how far a market has opened. A quota protects the cell's bucket and its runner, so
 * like a machine's caps it holds at every status, `internal` included (HX21): the founders' own
 * numbers are only larger. They follow `decideMachine`'s project sizes and machines at once.
 */
const quotas = {
  internal: { bytes: 20 * gib, files: 5000, jobsAtOnce: 6 },
  beta: { bytes: 2 * gib, files: 1000, jobsAtOnce: 2 },
  live: { bytes: 1 * gib, files: 500, jobsAtOnce: 1 },
  /** A paid plan where a market is live. Until billing exists nobody is on one (BK13). */
  paidLive: { bytes: 20 * gib, files: 5000, jobsAtOnce: 4 },
} as const satisfies Record<string, WorkspaceQuota>;

/** The quota for a person, or undefined where no workspace exists (a market not open). */
export function workspaceQuotaFor(input: {
  readonly status: string;
  readonly plan?: "free" | "paid" | undefined;
}): WorkspaceQuota | undefined {
  if (input.status === "internal") return quotas.internal;
  if (input.status === "beta") return quotas.beta;
  if (input.status === "live") {
    return input.plan === "paid" ? quotas.paidLive : quotas.live;
  }
  return undefined;
}

export type QuotaRoom =
  | { readonly fits: true }
  | { readonly fits: false; readonly over: "bytes" | "files" | "jobs" };

/** Whether something more fits under a quota, given what is kept now. */
export function quotaRoom(
  quota: WorkspaceQuota,
  usage: {
    readonly bytes: number;
    readonly files: number;
    readonly jobsRunning?: number | undefined;
  },
  adding: {
    readonly bytes?: number | undefined;
    readonly files?: number | undefined;
    readonly jobs?: number | undefined;
  }
): QuotaRoom {
  if (usage.bytes + (adding.bytes ?? 0) > quota.bytes) {
    return { fits: false, over: "bytes" };
  }
  if (usage.files + (adding.files ?? 0) > quota.files) {
    return { fits: false, over: "files" };
  }
  if ((usage.jobsRunning ?? 0) + (adding.jobs ?? 0) > quota.jobsAtOnce) {
    return { fits: false, over: "jobs" };
  }
  return { fits: true };
}

/** Said when a quota is full, in fixed words: what to do, never a number about anyone else. */
export function quotaWords(
  over: "bytes" | "files" | "jobs",
  quota: WorkspaceQuota
) {
  if (over === "jobs") {
    return `They already have ${String(quota.jobsAtOnce)} long ${quota.jobsAtOnce === 1 ? "job" : "jobs"} running, the most at once. Say this one can start when one of those ends.`;
  }
  return over === "bytes"
    ? `Their workspace is full (${sizeWords(quota.bytes)}). Older files go on their own: one they sent 7 days after it came in, a made one 7 days after its last use. Or they can ask to forget some now.`
    : `Their workspace holds the most files it can (${String(quota.files)}). Older files go on their own: one they sent 7 days after it came in, a made one 7 days after its last use. Or they can ask to forget some now.`;
}

// What a made file is, by its format ------------------------------------------------------------

const formatKinds = {
  pdf: "pdf",
  xlsx: "sheet",
  xlsm: "sheet",
  xls: "sheet",
  csv: "sheet",
  tsv: "sheet",
  ods: "sheet",
  numbers: "sheet",
  docx: "document",
  doc: "document",
  odt: "document",
  rtf: "document",
  epub: "document",
  pptx: "deck",
  odp: "deck",
  txt: "text",
  md: "text",
  json: "text",
  html: "text",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  svg: "image",
  heic: "image",
  mp3: "audio",
  m4a: "audio",
  wav: "audio",
  ogg: "audio",
  opus: "audio",
  mp4: "video",
  mov: "video",
  webm: "video",
  zip: "archive",
} as const satisfies Readonly<Record<string, OriginalKind>>;

function isKnownFormat(format: string): format is keyof typeof formatKinds {
  return Object.hasOwn(formatKinds, format);
}

/** What a made file is, from its format, else its media type's family. */
export function kindOfFormat(format: string, mediaType = ""): OriginalKind {
  const lower = format.trim().toLowerCase();
  if (isKnownFormat(lower)) return formatKinds[lower];
  const family = mediaType.split("/")[0] ?? "";
  if (family === "image" || family === "audio" || family === "video") {
    return family;
  }
  if (family === "text") return "text";
  return "other";
}

// Refs ------------------------------------------------------------------------------------------

/**
 * How a model names an entry: `ws_` and 32 hex digits of a keyed hash of where it lives, nothing
 * about the file itself. A ref is only a pointer: every use is looked up in the workspace of the
 * person our code says the turn or job is for, so another person's ref finds nothing.
 */
const refPattern = /^ws_[0-9a-f]{32}$/u;

export function workspaceRefOf(keyedHex: string) {
  return `ws_${keyedHex.toLowerCase().slice(0, 32)}`;
}

export function isWorkspaceRef(ref: string) {
  return refPattern.test(ref.trim().toLowerCase());
}

export const workspaceRefSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(refPattern, "A workspace ref looks like ws_ and 32 hex digits.");

// Finding ---------------------------------------------------------------------------------------

/** A day as `YYYY-MM-DD`, read in the person's own zone. */
const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

/**
 * What a finder may be asked, with no words of its own: `core/` reads no registry, so what each
 * field means to a model is its one reader's seed's (`config/prompts/tool/workspace-files.md`),
 * given where `workspace_files` reads this schema (decision PRG183).
 */
export const workspaceFindSchema = z.object({
  place: z.enum(workspacePlaces).optional(),
  kind: z.enum(workspaceKinds).optional(),
  name: z.string().trim().min(1).max(80).optional(),
  from_day: daySchema.optional(),
  to_day: daySchema.optional(),
  larger_than_mb: z.number().nonnegative().max(100_000).optional(),
  smaller_than_mb: z.number().positive().max(100_000).optional(),
});
export type WorkspaceFind = z.infer<typeof workspaceFindSchema>;

/** What a finder reads of an entry. */
export interface FindableEntry {
  readonly place: WorkspacePlace;
  readonly kind: WorkspaceKind;
  readonly name: string;
  readonly bytes: number;
  /** When it came into the workspace, epoch ms. */
  readonly createdAt: number;
}

/** The calendar day an instant falls on in a zone, as `YYYY-MM-DD`. Unknown zones read as UTC. */
export function dayIn(at: number, timeZone: string | undefined) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timeZone ?? "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(at);
    const part = (type: string) =>
      parts.find((item) => item.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}`;
  } catch {
    return new Date(at).toISOString().slice(0, 10);
  }
}

function plain(text: string) {
  return text
    .toLowerCase()
    .replaceAll(/[\s_.-]+/gu, " ")
    .trim();
}

/** Whether an entry answers a find. Every given part has to hold. */
export function matchesFind(
  entry: FindableEntry,
  find: WorkspaceFind,
  timeZone?: string
) {
  if (find.place !== undefined && entry.place !== find.place) return false;
  if (find.kind !== undefined && entry.kind !== find.kind) return false;
  if (
    find.name !== undefined &&
    !plain(entry.name).includes(plain(find.name))
  ) {
    return false;
  }
  const day = dayIn(entry.createdAt, timeZone);
  if (find.from_day !== undefined && day < find.from_day) return false;
  if (find.to_day !== undefined && day > find.to_day) return false;
  if (
    find.larger_than_mb !== undefined &&
    entry.bytes <= find.larger_than_mb * mib
  ) {
    return false;
  }
  if (
    find.smaller_than_mb !== undefined &&
    entry.bytes >= find.smaller_than_mb * mib
  ) {
    return false;
  }
  return true;
}

// Words -----------------------------------------------------------------------------------------

/** "Mon 10 Nov", or with the time, in their zone. Unknown zones read as UTC. */
export function dayWords(
  at: number,
  timeZone: string | undefined,
  withTime = false
) {
  const options: Intl.DateTimeFormatOptions = {
    timeZone: timeZone ?? "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  };
  if (withTime) {
    options.hour = "2-digit";
    options.minute = "2-digit";
    options.hourCycle = "h23";
  }
  try {
    return new Intl.DateTimeFormat("en-GB", options)
      .format(at)
      .replaceAll(",", "");
  } catch {
    return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" })
      .format(at)
      .replaceAll(",", "");
  }
}

/** How a place reads in a listing, as a folder. */
export function placeFolder(place: WorkspacePlace, name?: string) {
  return place === "projects" && name !== undefined
    ? `projects/${name}/`
    : `${place}/`;
}

/** A project's folder name from a job's own label: lower case, plain characters, short. */
export function projectFolderName(label: string, taskId: string) {
  const words = label
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 32)
    .replaceAll(/-+$/gu, "");
  const tail = taskId.replaceAll("-", "").slice(0, 6);
  return `${words === "" ? "job" : words}-${tail}`;
}

// Long jobs' progress ----------------------------------------------------------------------------

/** How far a long job says it got, as numbers only: never a word it printed. */
export interface JobProgress {
  readonly done?: number | undefined;
  readonly total?: number | undefined;
  readonly percent?: number | undefined;
}

const pairPattern = /(?<done>\d[\d,]*)\s*(?:\/|of)\s*(?<total>\d[\d,]*)/u;
const percentPattern = /(?<percent>\d{1,3}(?:\.\d+)?)\s*%/u;

function wholeNumber(text: string | undefined) {
  if (text === undefined) return undefined;
  const value = Number(text.replaceAll(",", ""));
  return Number.isFinite(value) && value >= 0 && value <= 1e12
    ? Math.floor(value)
    : undefined;
}

/**
 * The last thing a job wrote to its `progress` file, read as "340/1000", "340 of 1000" or "42%".
 * Anything else is no progress at all: what its code printed is never shown to anyone.
 */
export function readProgress(text: string): JobProgress | undefined {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const last = lines.at(-1);
  if (last === undefined) return undefined;
  const pair = pairPattern.exec(last)?.groups;
  if (pair) {
    const done = wholeNumber(pair.done);
    const total = wholeNumber(pair.total);
    if (
      done !== undefined &&
      total !== undefined &&
      total > 0 &&
      done <= total
    ) {
      return { done, total, percent: Math.floor((done / total) * 100) };
    }
  }
  const percent = Number(percentPattern.exec(last)?.groups?.percent ?? "x");
  if (Number.isFinite(percent) && percent >= 0 && percent <= 100) {
    return { percent: Math.floor(percent) };
  }
  return undefined;
}

const counted = new Intl.NumberFormat("en-GB");

/** A long job's step line for its card, in our own fixed words with its numbers (LM5). */
export function progressStage(progress: JobProgress | undefined) {
  if (progress?.done !== undefined && progress.total !== undefined) {
    return `Running the longer part of it: ${counted.format(progress.done)} of ${counted.format(progress.total)} done.`;
  }
  if (progress?.percent !== undefined) {
    return `Running the longer part of it: ${String(progress.percent)}% done.`;
  }
  return "Running the longer part of it.";
}

/** Said on a long job's card once its machine was lost, with the day it can be picked up until. */
export function resumableStage(until: number, timeZone: string | undefined) {
  return `Paused: its machine stopped. It can pick up where it got to until ${dayWords(until, timeZone)}.`;
}

/**
 * How a long job's record stands (`jobs/`, HX165): running; lost with its machine, to be picked up
 * from its last copy; ended done or failed by its own exit; stopped by us; or stopped because they
 * changed the job while it ran (HX166). A closed list, so it can be a telemetry label.
 */
export const jobRecordStates = [
  "running",
  "lost",
  "done",
  "failed",
  "stopped",
  "changed",
] as const;
export type JobRecordState = (typeof jobRecordStates)[number];

// Counts, for telemetry ---------------------------------------------------------------------------

/** One person's workspace as counts only: never a name, a path or anything inside a file. */
export interface WorkspaceCounts {
  readonly files: Readonly<Record<WorkspacePlace, number>>;
  readonly bytes: Readonly<Record<WorkspacePlace, number>>;
  readonly jobsRunning: number;
}

export function emptyCounts(): WorkspaceCounts {
  return {
    files: { in: 0, out: 0, projects: 0, jobs: 0 },
    bytes: { in: 0, out: 0, projects: 0, jobs: 0 },
    jobsRunning: 0,
  };
}

/** Whether a dated line is owed: the entry goes within the notice window and nobody was told. */
export function noticeOwed(input: {
  readonly keptUntil: number;
  readonly now: number;
  readonly noticedAt?: number | undefined;
}) {
  return (
    input.keptUntil > input.now &&
    input.keptUntil - input.now <= workspaceLimits.noticeHours * hourMs &&
    input.noticedAt === undefined
  );
}
