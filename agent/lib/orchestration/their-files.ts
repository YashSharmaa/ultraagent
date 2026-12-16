/**
 * Their own files, as evidence for the job they started (OC-1). A worker sees no file they sent, and
 * a code job's evidence held only what its machine printed, so a true claim about their agreement
 * ("net 30", "60 an hour") had nothing to stand on unless the code agent happened to bring the file
 * in. At a job's start, code copies what our page reader already transcribed for the coordinator,
 * file by file, into each worker's evidence as `their_file`: written by code, never by a model, from
 * what the person sent and nothing a tool or a page returned. The judge reads it as it reads a page,
 * steering check and all, so a planted line in a file still backs nothing.
 */
import type { defineTool } from "eve/tools";
import { z } from "zod";
import { documentFrameClose, documentFrameOpen } from "@core/media/notes";
import { keptNamesInNote } from "@core/media/originals";
import { asSenderLabel } from "@core/safety/untrusted";
import { evidenceIdOf, theirWordsSource } from "@core/orchestration/report";
import type { EvidenceItem } from "@core/orchestration/report";
import { db } from "@db";
import { saveEvidence } from "@db/services/tasks";
import { logFailure } from "../messaging/trace";

/** The source a their-file item carries, so nothing else's evidence reads as one. */
const theirFilesSource = "their_files";

/** The most of their own words a job keeps as evidence: a long paste stays a file's size. */
const mostTheirWords = 20_000;

/** The newest of their files a job gets, so one job's evidence stays the size of what it is about. */
const mostTheirFiles = 3;

/** What the coordinator was sent this turn, as a tool's context carries it. */
export type SentToCoordinator = Parameters<
  Parameters<typeof defineTool>[0]["execute"]
>[1]["messages"];

/** Each message's role and its text, read loosely at this boundary: only text counts. */
const sentSchema = z.array(
  z.object({
    role: z.string(),
    content: z.union([
      z.string().transform((text) => [text]),
      z
        .array(z.object({ type: z.string(), text: z.string().optional() }))
        .transform((parts) =>
          parts.flatMap((part) =>
            part.type === "text" && part.text !== undefined ? [part.text] : []
          )
        ),
    ]),
  })
);

/** How the note `documentContext` writes before a file's frame begins. */
const attachedLead = "They attached ";

/** The name `documentContext` gave a file, in the words just before its frame. */
const attachedName = /They attached [^.\n]*? called "(.{1,200}?)"\./gu;

/** Each framed file in one text, with the name its note gave it. */
function framedIn(text: string) {
  const found: { readonly name: string | undefined; readonly text: string }[] =
    [];
  let from = 0;
  for (;;) {
    const start = text.indexOf(documentFrameOpen, from);
    if (start === -1) return found;
    const end = text.indexOf(documentFrameClose, start);
    if (end === -1) return found;
    const words = text.slice(start + documentFrameOpen.length, end).trim();
    const lead = text.slice(from, start);
    const name = [...lead.matchAll(attachedName)].at(-1)?.[1];
    // A frame is one our reader wrote only with the note `documentContext` puts before it.
    if (words !== "" && lead.includes(attachedLead)) {
      found.push({ name, text: words });
    }
    from = end + documentFrameClose.length;
  }
}

/** One text without what is inside its frames: only our own notes, never a file's words. */
function outsideFrames(text: string) {
  let outside = "";
  let from = 0;
  for (;;) {
    const start = text.indexOf(documentFrameOpen, from);
    const end = start === -1 ? -1 : text.indexOf(documentFrameClose, start);
    if (start === -1 || end === -1) return outside + text.slice(from);
    outside += `${text.slice(from, start)}\n`;
    from = end + documentFrameClose.length;
  }
}

/**
 * Their files among what the coordinator was sent, the newest last, each once. Only what came in
 * their messages, or in the notes our own code put beside them, counts: never an answer of ours and
 * never what a tool handed back, where a page could write a frame of its own. And only the files the
 * job is about (OX2): those of the burst that started it, the messages of theirs since our last
 * word, or where that burst holds none, those of the last message of theirs that carried any. Our
 * last word is words of ours to them: a step that only called a tool says nothing, so the files of
 * messages that steered it are the burst's too (SXS2-P1-9). An older file, another supplier's
 * invoice from last week, is this job's evidence only where it is named: by its file name in the
 * job's own assignment (QC1), or as a file of a message the job's record or context holds, which is
 * how 39's agreement, answered in words before the PO and the question came, reaches the job
 * (SXS2-P1-12; `jobFileNamesOf` joins the two).
 *
 * Each comes with `kept`: our names of the kept files of the send it was framed in, as the
 * `keptForCodeNote` line beside it gives them (SF24), which the record links the job to before its
 * words go in. The message that framed it, where that message holds such a line; otherwise every
 * such line of the run it came in (a note our code put beside it in a message of its own). None
 * where nothing of that send was kept.
 */
export function theirFilesIn(
  messages: SentToCoordinator | undefined,
  /**
   * Words that name files: the job's own assignment, as the coordinator wrote it (QC1), and the
   * names of the files of the messages its record holds (SXS2-P1-12). An earlier file of theirs
   * named there by the file's own name is this job's too, as a signed agreement sent a minute
   * before the question about it is. A name only ever adds that file; it never takes one away.
   */
  named = ""
) {
  const { namedEarlier, newest } = filesBySend(messages, named);
  const files = [...namedEarlier, ...newest];
  const seen = new Set<string>();
  const once = files
    .toReversed()
    .filter((file) => {
      if (seen.has(file.text)) return false;
      seen.add(file.text);
      return true;
    })
    .slice(0, mostTheirFiles);
  return once.toReversed();
}

/**
 * The words of every file they sent in these messages, each once, in any send and however many:
 * what a file we make may stand on, where a figure of theirs from last week's bill is as much theirs
 * as today's (MFF2). Unlike `theirFilesIn`, no scoping to a job's newest send and no cap; still
 * only their messages and our notes beside them, never a tool's result.
 */
export function everyTheirFileIn(messages: SentToCoordinator | undefined) {
  const sent = sentSchema.safeParse(messages);
  if (!sent.success) return [];
  return [
    ...new Set(
      sent.data
        .filter(({ role }) => role === "user" || role === "system")
        .flatMap(({ content }) => content.flatMap(framedIn))
        .map((file) => file.text)
    ),
  ];
}

/** A file theirFilesIn hands a job: its name, its words, and the kept files of its send. */
export type HandedFile = ReturnType<typeof theirFilesIn>[number];

/**
 * The words that name a job's files, for `theirFilesIn`: its assignment (QC1), and the names the
 * files of its record's and context's messages came with, each as the reader's note shows a name
 * (SXS2-P1-12). The start's link (SF24) and the evidence read the same words, so a file the record
 * names is linked before its words go in, as every file a job is handed is.
 */
export function jobFileNamesOf(
  assignment: string | undefined,
  fileNames: readonly string[] | undefined
) {
  return [
    assignment ?? "",
    ...(fileNames ?? []).map((name) => asSenderLabel(name)),
  ].join("\n");
}

/** The framed files of the newest send that held any, and the earlier ones `named` names. */
function filesBySend(messages: SentToCoordinator | undefined, named: string) {
  const sent = sentSchema.safeParse(messages);
  if (!sent.success) return { namedEarlier: [], newest: [] };
  // Their messages in runs, each run what they sent between two of our words, message by message.
  const runs: (readonly string[])[][] = [];
  let open = false;
  for (const { role, content } of sent.data) {
    if (role === "user" || role === "system") {
      if (!open) runs.push([]);
      open = true;
      runs.at(-1)?.push(content);
    } else if (
      role === "assistant" &&
      content.some((text) => text.trim() !== "")
    ) {
      open = false;
    }
  }
  const perRun = runs.map((run) => {
    const keptOf = run.map((texts) =>
      texts.flatMap((text) => keptNamesInNote(outsideFrames(text)))
    );
    const keptInRun = [...new Set(keptOf.flat())];
    return run.flatMap((texts, at) => {
      const own = keptOf[at] ?? [];
      const kept: readonly string[] = own.length > 0 ? own : keptInRun;
      return texts
        .flatMap(framedIn)
        .map((file) => ({ name: file.name, text: file.text, kept }));
    });
  });
  const newest = perRun.findLastIndex((found) => found.length > 0);
  const lower = named.toLowerCase();
  const namedEarlier = perRun
    .slice(0, Math.max(0, newest))
    .flat()
    .filter(
      (file) =>
        file.name !== undefined &&
        file.name.length >= 5 &&
        lower.includes(file.name.toLowerCase())
    );
  return { namedEarlier, newest: perRun[newest] ?? [] };
}

/** One file as the judge reads it: what it is, and its words as our reader gave them. */
function itemOf(jobId: string, file: HandedFile): EvidenceItem {
  const named = file.name === undefined ? "" : ` "${file.name}"`;
  return {
    id: evidenceIdOf(
      `${theirFilesSource}:${jobId}:${file.name ?? ""}:${file.text}`
    ),
    kind: "their_file",
    source: theirFilesSource,
    text: `Their file${named}, as they sent it and our reader read it into words:\n${file.text}`,
  };
}

/**
 * Their words without the sentences they asked as a question (QY2): a number they asked about, as
 * in "is my rent 1,400 or 1,200?", is not one they told us, so it backs no claim and goes to the
 * recompute as before. Read by the question mark ending a sentence alone, in the scripts that write
 * one, never by what the words say.
 */
function toldOnly(words: string) {
  return words
    .split(/(?<=[.!?\u061F])\s+|(?<=[\u3002\uFF01\uFF1F])|\n+/u)
    .filter((sentence) => !/[?\uFF1F\u061F]\s*$/u.test(sentence))
    .join(" ");
}

/**
 * Their own words, as code read them off their messages for the job's request: a source as their
 * file is, so a figure they gave us in a message backs a claim that restates it (QC1).
 */
function wordsItemOf(jobId: string, words: string): EvidenceItem {
  return {
    id: evidenceIdOf(`${theirWordsSource}:${jobId}:${words}`),
    kind: "their_file",
    source: theirWordsSource,
    text: `Their own words, as they wrote them to us:\n${words}`,
  };
}

/**
 * Their files from what the coordinator was sent when it started this job, into each worker's
 * evidence (OC-1). Called once a job is created, with the `messages` of the start tool's own
 * context. Never throws: a file that cannot be recorded leaves its claims to what the job's own
 * work shows, as before. Says how many it recorded.
 *
 * A code job's only (OX2): there every number a claim states must still be a figure our recompute
 * confirmed, so a file's own wrong total backs nothing, where a research, browser or connector job's
 * claims have no such hold. And never in a group, where a message of the run may be another
 * member's and not theirs.
 *
 * At a job's start the caller passes `linked`, the files of `theirFilesIn` the record linked the job
 * to first (SF24): only those go in, so a forget of one finds every job holding its words.
 */
export async function recordTheirFiles(
  created: { readonly workers: readonly { readonly id: string }[] },
  messages: SentToCoordinator | undefined,
  job: {
    readonly kind: string;
    readonly inGroup: boolean;
    /** The job's assignment, whose file names bring an earlier file of theirs in (QC1). */
    readonly assignment?: string | undefined;
    /** Their own words this turn, as code read them off their messages, never a model's (QC1). */
    readonly ownRequest?: string | undefined;
    /**
     * The names the files came with in the messages the job's record and context hold, as stored
     * (SXS2-P1-12): an earlier file of the job's, the agreement sent and answered before the PO and
     * the question (39), is its evidence as a file its assignment names is, each name shown as the
     * reader's note before a file shows one.
     */
    readonly fileNames?: readonly string[] | undefined;
    /** The files the record linked this job to, of those `theirFilesIn` hands it (SF24). */
    readonly linked?: readonly HandedFile[] | undefined;
  }
): Promise<number> {
  if (job.kind !== "code" || job.inGroup) return 0;
  const files =
    job.linked ??
    theirFilesIn(messages, jobFileNamesOf(job.assignment, job.fileNames));
  const words = toldOnly(job.ownRequest ?? "")
    .trim()
    .slice(0, mostTheirWords);
  if (files.length === 0 && words === "") return 0;
  try {
    await Promise.all(
      created.workers.map((worker) =>
        saveEvidence(db, {
          taskId: worker.id,
          items: [
            ...files.map((file) => itemOf(worker.id, file)),
            ...(words === "" ? [] : [wordsItemOf(worker.id, words)]),
          ],
        })
      )
    );
    return files.length;
  } catch (cause) {
    logFailure("their files", cause);
    return 0;
  }
}
