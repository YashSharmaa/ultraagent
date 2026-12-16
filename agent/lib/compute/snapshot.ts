/**
 * A person's project around each code job (decisions AD10, HX24, HX61 to HX63, HX162): what a
 * machine starts from, what becomes of what it saves, and the forget that ends it all.
 *
 * - **One project per person**, in their market, shared by every channel of theirs (HX162): the
 *   oldest project of their direct conversations, made with a key pair of its own the first time a
 *   code job runs. A group's conversation keeps a project of its own, since a room's files are not
 *   the owner's alone. It lasts 7 days after its last use (the reaper ends it), and each job's use
 *   starts those days again.
 * - **A machine starts from a sealed copy**: the job's own last save, else the copy the job it
 *   `continues` left, else the project's newest. The private key goes to the runner for that one
 *   restore, in the claim, and nowhere else. A quarantined project is never put back.
 * - **A save is offered, not imposed**: it becomes the project's newest only from the copy its
 *   machine started from, or the job's own latest copy once a long job has saved while running
 *   (HX165). A racing one is kept as a branch, and one from a machine that should have been
 *   restored but started empty waits for the person's yes, so nothing is overwritten in silence.
 * - **Forget ends it**: every machine of theirs is destroyed with its kernel and scratch, the sealed
 *   copies, kept originals and long jobs' records go from the bucket, and the private key is
 *   shredded before its rows, so a copy anywhere else can never be opened.
 *
 * Only keyed names, counts and durations reach a log or a metric.
 */
import { z } from "zod";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import type { MachineProject } from "@core/ports/compute";
import { db } from "@db";
import { productionComposition } from "@compose/production";
import {
  SavedAfterForgetError,
  codeJobsStartedIn,
  commitSnapshot,
  conversationsOfCodeJobsAbout,
  copiesOfJobsSince,
  finishJob,
  forgetCopies,
  forgetJobFiles,
  forgetProjects,
  identityForRestore,
  inheritJobFiles,
  jobsHoldingFiles,
  machinesOfConversations,
  machinesOfTasks,
  markJobsForgotten,
  noteMachineEnded,
  openProject,
  projectsOf,
  snapshotById,
  startJob,
  touchProject,
  unrecordedDescendantsOf,
  unrecordedJobsRunningSince,
} from "@db/services/compute-projects";
import { forgetRecipeRunsHolding } from "@db/services/code-recipes";
import { madeFilesByIds, madeFilesOfTreesSince } from "@db/services/files";
import { eraseJobTrees } from "@db/services/tasks";
import { endMadeFiles } from "./job-files";
import type { CommitOutcome } from "@db/services/compute-projects";
import {
  directConversationsOf,
  homeProjectOf,
  latestOwnCopyOf,
  noteJobCheckpoint,
  personOfConversation,
} from "@db/services/workspace";
import { subjectHash } from "@shared/identity/subject-hash";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import {
  keptFoldersOf,
  keptRecordingsOf,
  OriginalUnreadError,
  originalsPrefixOf,
  readOriginal,
} from "@agent/lib/media/originals";
import type { KeptFolder } from "@agent/lib/media/originals";
import { mentionsTerms } from "@core/memory/edits";
import { readOrHold } from "@core/safety/read-or-hold";

/** A conversation's project, by the keyed name the bucket and a runner know it by. */
export function projectRefOf(conversationId: string) {
  return subjectHash("compute", conversationId);
}

/** Every sealed copy of a conversation's project, for a deletion that has to find them. */
export function projectPrefixOf(conversationId: string) {
  return `compute/${projectRefOf(conversationId)}`;
}

/**
 * Where a conversation's long jobs keep their records, and its marks of what came in from an
 * account (HX165, HX167): progress, state and the copy to pick up from, never a word of output.
 */
export function jobsPrefixOf(conversationId: string) {
  return `jobs/${subjectHash("jobs", conversationId)}`;
}

/**
 * The conversation whose project a job in this conversation works in (HX162): the person's oldest
 * project among their direct conversations in the market, else this conversation's own. A group's
 * conversation is always its own.
 */
async function projectConversationOf(input: {
  readonly conversationId: string;
  readonly market: string;
}) {
  const person = await personOfConversation(db, input.conversationId);
  if (!person || person.inGroup) return input.conversationId;
  const home = await homeProjectOf(db, {
    userId: person.userId,
    market: input.market,
  });
  return home?.conversationId ?? input.conversationId;
}

/** What a job's machine is given about its project, and what its save is checked against. */
export interface JobProject {
  /** For the machine's spec (`MachineSpec.project`). */
  readonly spec: MachineProject;
  readonly projectId: string;
  /** The copy the machine starts from, the compare-and-swap's key. Null for a project with none. */
  readonly baseSnapshotId: string | null;
  /** The sealed copy's SHA-256 as recorded, for the runner to check before it trusts a byte. */
  readonly baseSha256: string | undefined;
}

/**
 * What a code job's machine starts from. Undefined for a quarantined project: that machine runs
 * with nothing put back and nothing saved, and the job says so.
 */
export async function projectForJob(input: {
  readonly conversationId: string;
  readonly market: string;
  /** The job's own task: our row, never anything a model wrote. */
  readonly taskId?: string | undefined;
  readonly now?: number | undefined;
}): Promise<JobProject | undefined> {
  const now = input.now ?? Date.now();
  const home = await projectConversationOf(input);
  const project = await openProject(db, {
    conversationId: home,
    ref: projectRefOf(home),
    market: input.market,
    now,
  });
  if (project.quarantinedAt || !project.sealedIdentity) return undefined;
  await touchProject(db, { projectId: project.id, at: now });
  const { base } =
    input.taskId === undefined
      ? { base: undefined }
      : await startJob(db, {
          taskId: input.taskId,
          // The job's own conversation: what it continues is checked against it (HX63).
          conversationId: input.conversationId,
          projectId: project.id,
          at: now,
        });
  const head =
    base ??
    (project.headSnapshotId === null
      ? undefined
      : await snapshotById(db, project.headSnapshotId));
  // The copy it starts from holds whatever file the job that saved it held by then: this job
  // holds it from now, on the record before the machine is given the copy (SF19). A copy of a job
  // not on the record, or of no job we know, leaves this one off it too (SF25).
  if (input.taskId !== undefined && head !== undefined) {
    await inheritJobFiles(db, {
      taskId: input.taskId,
      fromTaskId: head.taskId ?? undefined,
      savedAt: head.createdAt,
      at: now,
    });
  }
  const openWith = head ? await identityForRestore(db, project.id) : undefined;
  const spec: MachineProject = {
    id: project.ref,
    generation: head?.generation ?? 0,
    sealTo: project.recipient,
  };
  if (!head || !openWith) {
    return {
      spec,
      projectId: project.id,
      baseSnapshotId: null,
      baseSha256: undefined,
    };
  }
  return {
    // The private key rides in the claim for this one restore, and nowhere else.
    spec: { ...spec, snapshot: head.objectKey, openWith },
    projectId: project.id,
    baseSnapshotId: head.id,
    baseSha256: head.sha256 ?? undefined,
  };
}

/**
 * The copy a save is offered against: the job's own latest copy once a machine of it saved while
 * it ran (HX165), else the copy its machine started from.
 */
async function baseForSave(job: JobProject, taskId: string | undefined) {
  if (taskId === undefined) return job.baseSnapshotId;
  const own = await latestOwnCopyOf(db, taskId);
  return own?.resultSnapshotId ?? job.baseSnapshotId;
}

/**
 * What the machine saved at a quiet point, offered to the project. `restored` says whether the
 * machine really started from its base: one that should have but started empty saves an unsynced
 * copy, held until the person says yes. A save while the job still runs (`final: false`, HX165) is
 * the job's copy to pick up from and leaves the job open. A save of a job a forget has reached
 * (FGT2) is refused: its bytes go from the store, nothing becomes a copy or the job's result, and
 * undefined comes back.
 */
export async function recordProjectSave(input: {
  readonly job: JobProject;
  readonly saved: {
    readonly generation: number;
    readonly snapshot: string;
    readonly bytes: number;
    readonly sha256?: string | undefined;
  };
  readonly restored: boolean;
  readonly market: string;
  readonly taskId?: string | undefined;
  readonly approved?: boolean | undefined;
  readonly final?: boolean | undefined;
  readonly now?: number | undefined;
}): Promise<CommitOutcome | undefined> {
  const now = input.now ?? Date.now();
  const base = input.restored
    ? await baseForSave(input.job, input.taskId)
    : null;
  const outcome = await commitSnapshot(db, {
    projectId: input.job.projectId,
    baseSnapshotId: base,
    generation: input.saved.generation,
    objectKey: input.saved.snapshot,
    bytes: input.saved.bytes,
    sha256: input.saved.sha256,
    taskId: input.taskId,
    unsynced: input.job.baseSnapshotId !== null && !input.restored,
    approved: input.approved,
    at: now,
  }).catch((cause: unknown) => {
    if (cause instanceof SavedAfterForgetError) return undefined;
    throw cause;
  });
  if (outcome === undefined) {
    // Its machine saved after a forget reached the job: what it sealed holds what went (FGT2). No
    // row names the bytes, so no machine is ever given them, whether or not they go now.
    const { stack, ctl } = reachFor(input.market);
    await stack.blobForDeletion
      .delete(input.saved.snapshot, ctl)
      .catch((cause: unknown) => {
        logFailure("refused save forget", cause);
      });
    return undefined;
  }
  if (input.taskId !== undefined) {
    await (input.final === false
      ? noteJobCheckpoint(db, {
          taskId: input.taskId,
          snapshotId: outcome.snapshotId,
        })
      : finishJob(db, {
          taskId: input.taskId,
          resultSnapshotId: outcome.snapshotId,
          at: now,
        }));
  }
  traceMetric("compute.snapshot_bytes", input.saved.bytes, {
    market: input.market,
  });
  return outcome;
}

/**
 * Every machine these conversations still hold, destroyed: its kernel, its scratch in `/tmp` and
 * anything it was running go with it (HX22, S-LEAK-2). One that could not be destroyed is counted
 * apart, and the runner's own deadline still ends it.
 */
export async function endMachinesOf(input: {
  readonly conversationIds: readonly string[];
  readonly destroyMachine: (name: string) => Promise<void>;
  readonly now?: number | undefined;
}) {
  return endMachines({
    machines: await machinesOfConversations(db, input.conversationIds),
    destroyMachine: input.destroyMachine,
    now: input.now,
  });
}

/** These machines, destroyed, as `endMachinesOf` ends a conversation's (SF20: a job's alone). */
async function endMachines(input: {
  readonly machines: readonly { readonly name: string }[];
  readonly destroyMachine: (name: string) => Promise<void>;
  readonly now?: number | undefined;
}) {
  const now = input.now ?? Date.now();
  const outcomes = await Promise.all(
    input.machines.map(async (machine) => {
      try {
        await input.destroyMachine(machine.name);
        await noteMachineEnded(db, {
          name: machine.name,
          reason: "forget",
          at: now,
        });
        return true;
      } catch (cause) {
        logFailure("workspace machine forget", cause);
        return false;
      }
    })
  );
  return {
    ended: outcomes.filter(Boolean).length,
    failed: outcomes.filter((ended) => !ended).length,
  };
}

/** The projects' private keys, shredded, then their rows: no copy of them anywhere opens again. */
export async function shredProjectsOf(conversationIds: readonly string[]) {
  const projects = await projectsOf(db, conversationIds);
  return forgetProjects(
    db,
    projects.map((project) => project.id)
  );
}

/**
 * Where a conversation's workspace keeps bytes: its project's sealed copies, the originals kept for
 * code, and its long jobs' records (HX165). A legal hold and "delete everything" read the same list.
 */
export function workspacePrefixesOf(conversationId: string) {
  return [
    projectPrefixOf(conversationId),
    originalsPrefixOf(conversationId),
    jobsPrefixOf(conversationId),
  ];
}

/**
 * Where a conversation's workspace keeps what its code jobs made (SF10): its project's sealed copies
 * and its long jobs' records, and never the originals they sent, which only a span's own reach
 * (`deleteTheirFiles`), erasure and a hold place.
 */
function workspaceCopyPrefixesOf(conversationId: string) {
  return [projectPrefixOf(conversationId), jobsPrefixOf(conversationId)];
}

/** These conversations, and the ones their people's shared projects live under (HX162). */
async function withProjectConversations(
  conversationIds: readonly string[],
  market: string
) {
  const homes = await Promise.all(
    conversationIds.map((conversationId) =>
      projectConversationOf({ conversationId, market }).catch(
        () => conversationId
      )
    )
  );
  return [...new Set([...conversationIds, ...homes])];
}

/**
 * The copies of these conversations' workspaces, gone, for a forget that is not a whole erasure
 * (HX67): the machines first, then the sealed copies and long jobs' records in the bucket, then the
 * keys with their rows. The originals they sent are not copies and are never reached here (SF10):
 * each forget places those by its own span. What could not be reached is named by a code.
 */
async function forgetWorkspaceCopies(input: {
  readonly conversationIds: readonly string[];
  readonly projectConversationIds: readonly string[];
  readonly destroyMachine: (name: string) => Promise<void>;
  readonly store: Pick<BlobPort, "deletePrefix">;
  readonly ctl: Ctl;
  /** False for copies alone (SF21): a machine nothing proves holds what went runs on. */
  readonly endMachines?: boolean | undefined;
  readonly now?: number | undefined;
}) {
  const incomplete = new Set<string>();
  const machines =
    input.endMachines === false
      ? { ended: 0, failed: 0 }
      : await endMachinesOf({
          conversationIds: input.projectConversationIds,
          destroyMachine: input.destroyMachine,
          now: input.now,
        });
  if (machines.failed > 0) incomplete.add("workspace_machine");
  const prefixes = [
    ...input.conversationIds.flatMap(workspaceCopyPrefixesOf),
    ...input.projectConversationIds.map(projectPrefixOf),
  ];
  let files = 0;
  for (const prefix of new Set(prefixes)) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One prefix at a time, on one store.
      files += await input.store.deletePrefix(prefix, input.ctl);
    } catch (cause) {
      logFailure("workspace files forget", cause);
      incomplete.add("workspace_files");
    }
  }
  const projects = await shredProjectsOf(input.projectConversationIds);
  return {
    machines: machines.ended,
    files,
    projects,
    incomplete: [...incomplete],
  };
}

function reachFor(market: string) {
  const stack = productionComposition.stackFor(market, { asDeployment: true });
  const ctl: Ctl = { market, signal: AbortSignal.timeout(60_000) };
  const destroyMachine = async (name: string) => {
    const machine = await stack.compute.find(name, ctl);
    if (machine) await stack.compute.destroy(machine.id, ctl);
  };
  return { stack, ctl, destroyMachine };
}

/**
 * A workspace that could not be read at all: it may still hold what was asked about, so it is
 * named as not finished, never read as "nothing ran" (finding 39).
 */
const unread = {
  machines: 0,
  files: 0,
  projects: 0,
  incomplete: ["workspace_unread"],
} as const;

/**
 * "Forget X" reaching code workspaces (HX67): every conversation with a code job about X loses its
 * whole workspace, since a sealed copy cannot be searched for X: its machines, its copies, its long
 * jobs' records, and its key, with the person's shared project those jobs worked in (HX162); and
 * every original kept there that is not proved not to say it (RPL5, SAF4), a group's of theirs
 * included (SF22), counted as theirs (`theirFiles`, SF10), never as a copy, with exactly the jobs
 * the record links to one (SF20). Under a legal hold the machines still end and the files stay.
 * Read before the jobs' own words are scrubbed of X, or nothing will match. Never throws; says
 * what it reached.
 */
export async function forgetWorkspacesAbout(input: {
  readonly userId: string;
  readonly terms: readonly string[];
  readonly held: boolean;
  readonly market: string;
  /** How a job still running with a file that goes is stopped (SF20); none stops none. */
  readonly stopJobs?: StopJobs | undefined;
}) {
  try {
    const conversationIds = await conversationsOfCodeJobsAbout(db, {
      userId: input.userId,
      terms: input.terms,
    });
    if (conversationIds.length === 0) return undefined;
    const projectConversationIds = await withProjectConversations(
      conversationIds,
      input.market
    );
    const { stack, ctl, destroyMachine } = reachFor(input.market);
    if (input.held) {
      const machines = await endMachinesOf({
        conversationIds: projectConversationIds,
        destroyMachine,
      });
      return {
        machines: machines.ended,
        files: 0,
        projects: 0,
        theirFiles: 0,
        theirFilesFrom: [],
        stoppedForFiles: 0,
        incomplete: machines.failed > 0 ? ["workspace_machine"] : [],
      };
    }
    // The machines end first, with the copies, so none reads an original as it goes.
    const copies = await forgetWorkspaceCopies({
      conversationIds,
      projectConversationIds,
      destroyMachine,
      store: stack.blob,
      ctl,
    });
    // A file of theirs proved not to say it stays here too (SAF4): RPL5's proof was applied to
    // `forgetTheirFiles` alone, so a chat whose code job named the topic lost every file.
    const originals = await deleteTheirFiles(
      new Set(conversationIds),
      {},
      { held: false, market: input.market, terms: input.terms }
    );
    const holding = await forgetJobsHolding({
      taken: originals.taken,
      held: false,
      market: input.market,
      stopJobs: input.stopJobs,
    });
    return {
      machines: copies.machines + holding.machines,
      files: copies.files + holding.files,
      projects: copies.projects,
      theirFiles: originals.files,
      theirFilesFrom: originals.from,
      stoppedForFiles: holding.stopped,
      incomplete: [
        ...copies.incomplete,
        ...holding.incomplete,
        ...(originals.incomplete ? (["their_files"] as const) : []),
      ],
    };
  } catch (cause) {
    logFailure("forget workspaces", cause);
    return { ...unread, theirFiles: 0, theirFilesFrom: [], stoppedForFiles: 0 };
  }
}

/**
 * A forget stopping the jobs still open that the record links to a file it takes (SF20), through
 * the runner's own stop path (`cancelTasks`), by their roots. Says how many it stopped.
 */
export type StopJobs = (rootIds: readonly string[]) => Promise<number>;

/** A kept file a forget took (or, under a hold, would have): what places it, and what names it. */
interface FileTaken {
  readonly conversationId: string;
  readonly folder: string;
  /** Epoch ms, where its manifest reads. */
  readonly keptAt: number | undefined;
  /** Whether a manifest object was there for any job to have seen (SF17). */
  readonly listed: boolean;
  /** Its name as kept, and its SHA-256, which `bring_file`'s evidence line names it by. */
  readonly name: string | undefined;
  readonly sha256: string | undefined;
}

/**
 * Exactly the code jobs the record links to these files (SF20): each one still open is stopped,
 * by its own task's status (a retry on its second try included), through the runner's stop path;
 * its machines are destroyed; and then, outside a hold, its sealed copies from when it first held
 * one of them (and every copy built on one, whose job the record links too, `restored`), its long
 * jobs' records, what it made from then (a byte-identical hand-back included), every word of its
 * tree (all its evidence, its request, assignment and report: SF24), and the record's own rows go.
 * The recipe runs that read one (`code_recipe_run_files`, SF24) stop if still going, and what a
 * finished one made, and its figures, go. The project and its other copies stay: a job the record
 * does not link is not touched. Only jobs of the forget's market: a workspace never reads another
 * market's files. Under a legal hold the stops and the machines' ends still happen, and what the
 * jobs made only stops opening.
 */
async function forgetJobsHolding(input: {
  readonly taken: readonly FileTaken[];
  readonly held: boolean;
  readonly market: string;
  readonly stopJobs?: StopJobs | undefined;
}) {
  const nothing: readonly string[] = [];
  const none = {
    jobs: 0,
    stopped: 0,
    machines: 0,
    files: 0,
    incomplete: nothing,
  };
  if (input.taken.length === 0) return none;
  const incomplete = new Set<string>();
  const folders = input.taken.map(({ folder }) => folder);
  const runs = await forgetRunsHolding({
    folders,
    held: input.held,
    market: input.market,
  });
  for (const code of runs.incomplete) incomplete.add(code);
  const jobs = await jobsHoldingFiles(db, {
    folders,
    market: input.market,
  }).catch((cause: unknown) => {
    logFailure("their files jobs", cause);
    incomplete.add("workspace_job");
    return [];
  });
  if (jobs.length === 0) {
    return {
      ...none,
      stopped: runs.stopped,
      files: runs.made,
      incomplete: [...incomplete],
    };
  }
  // Marked before anything else (FGT2): a save a machine lands from here on is refused and its
  // bytes go, and one already landing is on record before the copies are read below. Under a hold
  // the copies stay, so a last save does too.
  if (!input.held) {
    await markJobsForgotten(db, {
      taskIds: jobs.map(({ taskId }) => taskId),
      at: new Date(),
    }).catch((cause: unknown) => {
      logFailure("their files jobs mark", cause);
      incomplete.add("workspace_job");
    });
  }
  const running = [
    ...new Set(jobs.filter((job) => job.open).map((job) => job.rootId)),
  ];
  let stopped = 0;
  if (running.length > 0) {
    if (input.stopJobs === undefined) incomplete.add("workspace_job");
    else {
      stopped = await input.stopJobs(running).catch((cause: unknown) => {
        logFailure("workspace job stop", cause);
        incomplete.add("workspace_job");
        return 0;
      });
    }
  }
  const { stack, ctl, destroyMachine } = reachFor(input.market);
  const machines = await endMachines({
    machines: await machinesOfTasks(
      db,
      jobs.map(({ taskId }) => taskId)
    ),
    destroyMachine,
  });
  if (machines.failed > 0) incomplete.add("workspace_machine");
  // Each tree from when it first held one of the files: what it made from then may carry it.
  const trees = [
    ...jobs
      .reduce((earliest, job) => {
        const seen = earliest.get(job.rootId);
        if (seen === undefined || job.since < seen) {
          earliest.set(job.rootId, job.since);
        }
        return earliest;
      }, new Map<string, Date>())
      .entries(),
  ].map(([rootId, since]) => ({ rootId, since }));
  const made = await madeFilesOfTreesSince(db, trees)
    .then((rows) =>
      endMadeFiles({ rows, stack, ctl, held: input.held }).then((ended) => {
        if (ended.failed > 0) incomplete.add("workspace_files");
        return ended.ended;
      })
    )
    .catch((cause: unknown) => {
      logFailure("their files made", cause);
      incomplete.add("workspace_files");
      return 0;
    });
  if (input.held) {
    return {
      jobs: jobs.length,
      stopped: stopped + runs.stopped,
      machines: machines.ended,
      files: 0,
      incomplete: [...incomplete],
    };
  }
  // Their copies: the sealed bytes first, then the rows, and a project's newest put back.
  const copies = await copiesOfJobsSince(
    db,
    jobs.map(({ taskId, since }) => ({ taskId, since }))
  );
  const gone: string[] = [];
  for (const copy of copies) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One copy at a time, on one store.
      await stack.blob.delete(copy.objectKey, ctl);
      gone.push(copy.id);
    } catch (cause) {
      logFailure("their files copy", cause);
      incomplete.add("workspace_files");
    }
  }
  await forgetCopies(db, gone);
  let files = gone.length + made + runs.made;
  /* oxlint-disable eslint/no-await-in-loop -- One job at a time, as each holds a few files. */
  for (const job of jobs) {
    try {
      files += await deleteJobRecordsOf(job, stack.blob, ctl);
    } catch (cause) {
      logFailure("their files records", cause);
      incomplete.add("workspace_files");
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // Every word of each tree goes (SF24): its evidence, request, assignment and report, whatever
  // names the file or not, since anything it did after holding the file may carry it.
  await eraseJobTrees(db, {
    rootIds: trees.map(({ rootId }) => rootId),
    now: Date.now(),
  }).catch((cause: unknown) => {
    logFailure("their files job words", cause);
    incomplete.add("workspace_job");
  });
  await forgetJobFiles(db, folders).catch((cause: unknown) => {
    logFailure("their files record", cause);
  });
  return {
    jobs: jobs.length,
    stopped: stopped + runs.stopped,
    machines: machines.ended,
    files,
    incomplete: [...incomplete],
  };
}

/**
 * The recipe runs that read a file that went (SF24): a run still going ends as its file being gone,
 * keeping nothing; a finished one's figures go, and what it made ends (only its links stop under a
 * hold, where the figures stay too). Never throws; says how many it stopped and ended.
 */
async function forgetRunsHolding(input: {
  readonly folders: readonly string[];
  readonly held: boolean;
  readonly market: string;
}) {
  try {
    const runs = await forgetRecipeRunsHolding(db, {
      folders: input.folders,
      market: input.market,
      now: Date.now(),
      held: input.held,
    });
    if (runs.made.length === 0) {
      return { stopped: runs.stopped, made: 0, incomplete: [] };
    }
    const { stack, ctl } = reachFor(input.market);
    const rows = await madeFilesByIds(
      db,
      runs.made.map(({ id }) => id)
    );
    const ended = await endMadeFiles({ rows, stack, ctl, held: input.held });
    return {
      stopped: runs.stopped,
      made: ended.ended,
      incomplete: ended.failed > 0 ? ["workspace_files"] : [],
    };
  } catch (cause) {
    logFailure("their files recipe runs", cause);
    return { stopped: 0, made: 0, incomplete: ["workspace_job"] };
  }
}

/** Which job a long job's record is of: all a forget needs of it (`workspace/records.ts`). */
const recordOfJob = z.object({ taskId: z.string() });

/** The job a record's bytes name, or undefined where they do not read. */
function recordTaskOf(bytes: Uint8Array) {
  try {
    return recordOfJob.safeParse(JSON.parse(new TextDecoder().decode(bytes)))
      .data?.taskId;
  } catch {
    return undefined;
  }
}

/**
 * A job's long jobs' records (HX165), gone from its conversation's `jobs/` place: each names its job,
 * and only its own go. Says how many.
 */
async function deleteJobRecordsOf(
  job: { readonly taskId: string; readonly conversationId: string },
  store: Pick<BlobPort, "list" | "get" | "delete">,
  ctl: Ctl
) {
  const entries = await store.list(jobsPrefixOf(job.conversationId), ctl);
  let gone = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A job keeps a record or two. */
  for (const { key } of entries) {
    if (!key.slice(key.lastIndexOf("/") + 1).startsWith("r-")) continue;
    const bytes = await store.get(key, ctl);
    if (bytes === undefined) continue;
    if (recordTaskOf(bytes) !== job.taskId) continue;
    await store.delete(key, ctl);
    gone += 1;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return gone;
}

/**
 * How long before a stretch's start a file kept then still counts as inside it (SF6): its message is
 * on record a moment before intake keeps it, so a file is never left out by that moment.
 */
const keptSlackMs = 60_000;

/** What a forget of a stretch or a topic took of the files they sent, and of their copies (SF6). */
export interface TheirFilesForgotten {
  /** Files they sent, kept for code, that went: each kept file once, never its stored parts. */
  readonly files: number;
  /** The conversations those files went from (SF10), for the receipt to say where. */
  readonly from: readonly string[];
  /** The code workspaces' copies those files, or the stretch's own jobs, could have reached. */
  readonly code: {
    readonly projects: number;
    readonly machines: number;
    readonly files: number;
  };
  /** Jobs still running that the record links to a file that went, stopped (SF20). */
  readonly stoppedJobs: number;
  readonly incomplete: readonly ("their_files" | "code_projects")[];
}

/**
 * A forget that takes a stretch of a conversation, or a topic, reaching the files they sent there
 * for code (SF6, SF10). The originals go through the store erasure deletes from
 * (`blobForDeletion`), each placed by its own manifest, in every conversation it covers, a group of
 * theirs included, since only the owner's own messages and files ever become a group's (SF22):
 *
 * - **A stretch** (`since`, and `until` for a held window): every file kept inside it, and every
 *   file there whose manifest does not say when it came (fail closed, that file alone). One kept
 *   before it, or after a held window, stays, as does every file of a chat it does not cover.
 * - **A topic** (no `since`): every file, since what is inside a file is not in our transcript and
 *   cannot be searched for it, as a sealed copy cannot (HX67).
 *
 * Then the jobs that held one (SF20, `forgetJobsHolding`): exactly those the record links to a file
 * that went, in any chat of this market, stopped if open, their machines destroyed, and their copies
 * from when they held it, their records and the evidence lines naming it gone. A job the record
 * does not link is not touched.
 *
 * And the chat's own copies (`forgetChatCopies`): a job started inside the stretch (its words made
 * it, F48), and, fail closed, a job from before the record that was still going when a file of that
 * same chat that went came (SF21), take that chat's workspace copies whole; neither is stopped
 * without proof. That step never reaches an original. A folder with no manifest object was seen by
 * no job, so it goes alone and moves no copies (SF17).
 *
 * Under a legal hold the files stay, the jobs that hold one still stop and their machines and a
 * stretch's still end. Never throws; says what it reached, and names what it could not.
 */
export async function forgetTheirFiles(input: {
  readonly conversationIds: readonly string[];
  readonly since?: Date | undefined;
  /**
   * A topic's own words (RPL5): a file whose every word is its text, read whole and proved not to
   * say one of them, stays. Every other file of a topic still goes, as before.
   */
  readonly terms?: readonly string[] | undefined;
  /** A held window's end (finding 120): a file kept after it is not of the window. */
  readonly until?: Date | undefined;
  readonly held: boolean;
  readonly market: string;
  readonly stopJobs: StopJobs;
}): Promise<TheirFilesForgotten> {
  const incomplete = new Set<"their_files" | "code_projects">();
  const code = { projects: 0, machines: 0, files: 0 };
  const here = new Set(input.conversationIds);
  const outcome = await deleteTheirFiles(
    here,
    { since: input.since, until: input.until },
    { held: input.held, market: input.market, terms: input.terms }
  );
  if (outcome.incomplete) incomplete.add("their_files");
  const holding = await forgetJobsHolding({
    taken: outcome.taken,
    held: input.held,
    market: input.market,
    stopJobs: input.stopJobs,
  });
  code.machines += holding.machines;
  code.files += holding.files;
  if (holding.incomplete.length > 0) incomplete.add("code_projects");
  /* oxlint-disable eslint/no-await-in-loop -- One workspace at a time, as each forget takes one. */
  for (const conversationId of here) {
    const listed = outcome.taken.filter(
      (file) => file.conversationId === conversationId && file.listed
    );
    const workspace = await forgetChatCopies({
      conversationId,
      span:
        input.since === undefined
          ? undefined
          : { since: input.since, until: input.until },
      fileCame:
        listed.length === 0
          ? undefined
          : Math.min(...listed.map((file) => file.keptAt ?? 0)),
      held: input.held,
      market: input.market,
    });
    if (workspace === undefined) continue;
    code.projects += workspace.projects;
    code.machines += workspace.machines;
    code.files += workspace.files;
    if (workspace.incomplete.length > 0) incomplete.add("code_projects");
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return {
    files: outcome.files,
    from: outcome.from,
    code,
    stoppedJobs: holding.stopped,
    incomplete: [...incomplete],
  };
}

/**
 * A chat's own workspace copies, gone whole where nothing finer can place them (F48, SF6, SF21):
 * a code job of this chat started inside the stretch (its words made it), or one from before the
 * record (`unrecordedJobsRunningSince`) still going when the oldest file of this chat that went
 * came, or running on after it. A sealed copy cannot be cut back, so the chat's sealed copies,
 * long jobs' records and key go, with the person's shared project those jobs worked in, and, for a
 * job of the stretch's own, the chat's machines too (F48). Neither kind is stopped, and a job from
 * before the record keeps its machine: nothing proves it holds what went. A job of another chat is
 * read here only where it is off the record and started from a copy such a job saved after the
 * file came (SF25, `unrecordedDescendantsOf`): its chat's copies go too; otherwise the record alone
 * reaches one. Read before the span's rows go. Under a legal hold
 * a stretch job's machines still end and the copies stay. No such job: nothing is touched. Never
 * throws.
 */
async function forgetChatCopies(input: {
  readonly conversationId: string;
  readonly span?: { readonly since: Date; readonly until?: Date | undefined };
  /** When the oldest listed file of this chat that went came, epoch ms. */
  readonly fileCame?: number | undefined;
  readonly held: boolean;
  readonly market: string;
}) {
  try {
    const started =
      input.span === undefined
        ? []
        : await codeJobsStartedIn(db, {
            conversationId: input.conversationId,
            since: input.span.since,
            until: input.span.until,
          });
    const unrecorded =
      input.fileCame === undefined
        ? []
        : await unrecordedJobsRunningSince(db, {
            conversationId: input.conversationId,
            since: new Date(input.fileCame),
          });
    if (started.length === 0 && unrecorded.length === 0) return undefined;
    // A job off the record restored from such a job's copy saved after the file came, in any chat
    // of theirs, is placed the same way (SF25), read before the copies' rows go.
    const descendants =
      unrecorded.length === 0 || input.fileCame === undefined
        ? []
        : await unrecordedDescendantsOf(db, {
            taskIds: unrecorded.map(({ taskId }) => taskId),
            since: new Date(input.fileCame),
          });
    const conversationIds = [
      ...new Set([
        input.conversationId,
        ...descendants.map(({ conversationId }) => conversationId),
      ]),
    ];
    const projectConversationIds = await withProjectConversations(
      conversationIds,
      input.market
    );
    const { stack, ctl, destroyMachine } = reachFor(input.market);
    // Only a job of the stretch's own ends its chat's machines (F48); one from before the record
    // gives up its chat's copies and nothing more.
    const withMachines = started.length > 0;
    if (input.held) {
      const machines = withMachines
        ? await endMachinesOf({
            conversationIds: projectConversationIds,
            destroyMachine,
          })
        : { ended: 0, failed: 0 };
      return {
        machines: machines.ended,
        files: 0,
        projects: 0,
        incomplete: machines.failed > 0 ? ["workspace_machine"] : [],
      };
    }
    return await forgetWorkspaceCopies({
      conversationIds,
      projectConversationIds,
      destroyMachine,
      store: stack.blob,
      ctl,
      endMachines: withMachines,
    });
  } catch (cause) {
    logFailure("chat workspace forget", cause);
    return unread;
  }
}

/**
 * Every recording kept for them in these conversations (a voice note, an audio file, a video for
 * its sound: RR14, F33), gone for "delete my voice notes" and "don't keep my voice notes", and then
 * exactly the jobs the record links to one (SF20, FGT3), as a forget of the file reaches them: each
 * still open stopped, its machines destroyed, and outside a hold its copies from when it held one,
 * its records, what it made from then and every word of its tree. Each recording goes through the
 * store erasure deletes from, a released hold's copy with it; under a hold the kept original still
 * goes, as it always did, and the hold's own copy, the jobs' copies and what they made stay. A
 * listing that cannot be read throws, so a refusal never reads as none kept (finding 67).
 */
export async function forgetKeptRecordings(input: {
  readonly conversationIds: readonly string[];
  readonly held: boolean;
  readonly market: string;
  readonly stopJobs: StopJobs;
}) {
  const store = deletionStoreFor(input.market);
  if (store === undefined) {
    throw new Error("The store a deletion reads could not be opened.");
  }
  const ctl: Ctl = {
    market: input.market,
    signal: AbortSignal.timeout(60_000),
  };
  let deleted = 0;
  let failed = 0;
  const taken: FileTaken[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One chat at a time, a few at most, on one store. */
  for (const conversationId of input.conversationIds) {
    for (const folder of await keptRecordingsOf(conversationId, store, ctl)) {
      try {
        if (!input.held) await store.deletePrefix(`held/${folder}`, ctl);
        await store.deletePrefix(folder, ctl);
        deleted += 1;
        taken.push({
          conversationId,
          folder,
          keptAt: undefined,
          listed: true,
          name: undefined,
          sha256: undefined,
        });
      } catch (cause) {
        logFailure("voice notes deleted", cause);
        failed += 1;
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const holding = await forgetJobsHolding({
    taken,
    held: input.held,
    market: input.market,
    stopJobs: input.stopJobs,
  });
  return {
    deleted,
    failed,
    /** Jobs the record linked to a recording that went: stopped, cleaned or both. */
    jobs: holding.jobs,
    stoppedJobs: holding.stopped,
    /** Whether a job's copies or words could not all be reached. */
    jobsIncomplete: holding.incomplete.length > 0,
  };
}

/** The store a forget deletes their files from, as a deletion reads it, or undefined (A2G3). */
function deletionStoreFor(market: string) {
  try {
    // As a deletion reads the store: a closed market still finds what is theirs (A2G3).
    const store: Pick<BlobPort, "get" | "list" | "deletePrefix"> =
      productionComposition.stackFor(market, {
        asDeployment: true,
      }).blobForDeletion;
    return store;
  } catch (cause) {
    logFailure("their files forget", cause);
    return undefined;
  }
}

/**
 * The kept files of these conversations that a forget takes, gone: those kept inside the span
 * (from `since`, less a minute's slack, and before `until` where set), or every one with no span,
 * and every one whose manifest does not say when it came. Says how many went, from which
 * conversations, and each that went (`taken`: under a hold, each that would have, and none goes),
 * with what places and names it, read before it went; and whether any could not be reached.
 */
async function deleteTheirFiles(
  conversationIds: ReadonlySet<string>,
  span: {
    readonly since?: Date | undefined;
    readonly until?: Date | undefined;
  },
  reach: {
    readonly held: boolean;
    readonly market: string;
    readonly terms?: readonly string[] | undefined;
  }
) {
  let files = 0;
  let incomplete = false;
  const taken: FileTaken[] = [];
  const from = new Set<string>();
  const store = deletionStoreFor(reach.market);
  if (store === undefined) {
    return { files, from: [...from], taken, incomplete: true };
  }
  const ctl: Ctl = {
    market: reach.market,
    signal: AbortSignal.timeout(60_000),
  };
  /* oxlint-disable eslint/no-await-in-loop -- One folder at a time, on one store. */
  for (const conversationId of conversationIds) {
    const folders = await keptFoldersOf(conversationId, store, ctl).catch(
      (cause: unknown) => {
        logFailure("their files read", cause);
        incomplete = true;
        return [];
      }
    );
    for (const { folder, manifest, listed, unread: timeUnread } of folders) {
      // A manifest there that cannot be read says no time, so a stretch's forget holds the file
      // and names it rather than taking it as inside (SAF8, G6). Nor does it say its kind, so a
      // topic's forget holds it too rather than take it as unproved (SAF57, as SAF52 holds a text
      // file whose bytes could not be read). A forget of everything takes it, as every other.
      if (
        timeUnread &&
        (span.since !== undefined ||
          span.until !== undefined ||
          reach.terms !== undefined)
      ) {
        incomplete = true;
        continue;
      }
      if (!insideSpan(manifest?.keptAt, span)) continue;
      // A topic's forget keeps a file proved not to say it (RPL5); a stretch takes every one. A
      // text file whose bytes could not be read is held and named, never taken as unproved (SAF52).
      if (span.since === undefined && reach.terms !== undefined) {
        const proof = await provedWithout(
          { folder, manifest },
          reach.terms,
          store,
          ctl
        );
        if (proof === "unread") incomplete = true;
        if (proof !== "not proved") continue;
      }
      const file: FileTaken = {
        conversationId,
        folder,
        keptAt: manifest?.keptAt,
        listed,
        name: manifest?.name,
        sha256: manifest?.sha256,
      };
      if (reach.held) {
        taken.push(file);
        continue;
      }
      try {
        // A released hold's copy goes with it, as erasure takes one (C3A5).
        await store.deletePrefix(`held/${folder}`, ctl);
        await store.deletePrefix(folder, ctl);
        files += 1;
        from.add(conversationId);
        taken.push(file);
      } catch (cause) {
        logFailure("their files forget", cause);
        incomplete = true;
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { files, from: [...from], taken, incomplete };
}

/**
 * The kinds of file whose every word is their bytes as text: a read of one whole is all it says. A
 * PDF, a sheet of a spreadsheet program, a document or a picture can hold words a read of its text
 * does not see (a picture of words), so none of them is ever proved without a term.
 */
const wholeAsText: ReadonlySet<string> = new Set([
  "text/plain",
  "text/csv",
  "text/tab-separated-values",
  "text/markdown",
  "application/json",
  "application/x-ndjson",
]);

/**
 * Whether a kept file is proved not to say any of a topic's terms (RPL5): a file of one object, of a
 * kind whose every word is its text, read whole and checked against its manifest, that decodes as
 * UTF-8 and says none of them, by the matcher every other store of a forget reads (`mentionsTerms`).
 * A kind that can never be proved (a PDF, a sheet, a picture), bytes that are not UTF-8, or bytes
 * the store proved gone are `not proved`, and the file goes (fail closed). A read of a text file
 * that failed (a store fault, a time-out, bytes that no longer match their manifest) is `unread`:
 * the file is held and the forget named not finished (SAF52, the founder's rule of 3 December).
 */
async function provedWithout(
  kept: Pick<KeptFolder, "folder" | "manifest">,
  terms: readonly string[],
  store: Pick<BlobPort, "get">,
  ctl: Ctl
): Promise<"proved" | "not proved" | "unread"> {
  const { manifest } = kept;
  if (manifest === undefined) return "not proved";
  if (manifest.parts !== 0 || terms.length === 0) return "not proved";
  const mediaType = manifest.mediaType.split(";")[0]?.trim().toLowerCase();
  if (mediaType === undefined || !wholeAsText.has(mediaType)) {
    return "not proved";
  }
  const read = await readOrHold(async () => {
    try {
      return await readOriginal(
        { ...manifest, folder: kept.folder },
        store,
        ctl
      );
    } catch (cause) {
      // Bytes the store says are not there are a fact the read proved, not a doubt (SF17).
      if (cause instanceof OriginalUnreadError && cause.why === "gone") {
        return undefined;
      }
      throw cause;
    }
  });
  if (read.state === "unread") {
    logFailure("their files read", read.cause);
    return "unread";
  }
  if (read.state === "absent") return "not proved";
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(read.value);
    return mentionsTerms(text, terms) ? "not proved" : "proved";
  } catch {
    // Bytes that are not UTF-8 are no text to prove anything by.
    return "not proved";
  }
}

/**
 * Whether a kept file is inside a forget's span (SF10): undated goes (it cannot be placed), no span
 * takes every one, and a dated one only between its bounds.
 */
function insideSpan(
  keptAt: number | undefined,
  span: { readonly since?: Date | undefined; readonly until?: Date | undefined }
) {
  if (keptAt === undefined) return true;
  if (span.since !== undefined && keptAt < span.since.getTime() - keptSlackMs)
    return false;
  return span.until === undefined || keptAt < span.until.getTime();
}

/** The mark that an account's data came into a conversation's workspace, by the account's kind. */
function connectorMarkOf(conversationId: string, account: string) {
  return `${jobsPrefixOf(conversationId)}/c-${account}`;
}

// Stripe's payouts come in through the same bring step (9B, MO13), so its disconnect ends them too.
const connectorAccounts = new Set(["google", "microsoft", "stripe"]);

/**
 * Notes that a code job brought an account's data into its machine, and so into the person's
 * project (HX167): disconnecting that account then ends the project whole, since a sealed copy
 * cannot be searched for what came from it. Never throws. Returns false when the mark could not be
 * written; the caller then brings nothing, since a disconnect finds a project only by its mark
 * (cold audit 40).
 */
export async function noteAccountDataInProject(input: {
  readonly conversationId: string;
  readonly market: string;
  readonly account: string;
  readonly store: Pick<BlobPort, "put">;
  readonly ctl: Ctl;
}): Promise<boolean> {
  if (!connectorAccounts.has(input.account)) return true;
  try {
    const home = await projectConversationOf(input);
    await input.store.put(
      connectorMarkOf(home, input.account),
      new TextEncoder().encode(String(Date.now())),
      { mediaType: "text/plain" },
      input.ctl
    );
    return true;
  } catch (cause) {
    logFailure("workspace account mark", cause);
    return false;
  }
}

/**
 * Disconnecting an account reaching the person's code workspace (HX167): a project that holds data
 * that came from that account loses its machines, its copies and its key, and its mark; the files
 * they sent in the chat and the files made for them stay, since neither came from the account.
 * Under a legal hold the machines still end and the copies stay. Never throws; says what it reached.
 */
export async function forgetWorkspaceOfAccount(input: {
  readonly userId: string;
  readonly market: string;
  readonly account: string;
  readonly held: boolean;
  /**
   * Only a project made at or before this time (a hold's release: the request's time, S2). One
   * made since cannot hold what the account gave then, and stays. One made by then and not used
   * since ends whole, as it would have on the day. One used since stays and is named as not
   * reached (B2V2): a sealed copy cannot be searched, so ending it would take what they made after
   * the request. So does one whose mark cannot be read, on a release or an asked disconnect alike,
   * rather than being ended (SAF6).
   */
  readonly madeBy?: Date | undefined;
}) {
  try {
    const direct = await directConversationsOf(db, {
      userId: input.userId,
      market: input.market,
    });
    const home = await homeProjectOf(db, {
      userId: input.userId,
      market: input.market,
    });
    if (!home) return { machines: 0, files: 0, projects: 0, incomplete: [] };
    if (input.madeBy !== undefined && home.createdAt > input.madeBy) {
      return { machines: 0, files: 0, projects: 0, incomplete: [] };
    }
    const { stack, ctl, destroyMachine } = reachFor(input.market);
    // A store that cannot say whether the mark is there holds the project and names it as not
    // reached, on an asked disconnect as on a hold's release (B2V2, SAF6): it was ended before,
    // which took everything they made there on a store's fault.
    const marked = await readOrHold(() =>
      stack.blob.get(connectorMarkOf(home.conversationId, input.account), ctl)
    );
    if (marked.state === "unread") {
      logFailure("workspace account mark read", marked.cause);
    }
    if (marked.state === "absent") {
      return { machines: 0, files: 0, projects: 0, incomplete: [] };
    }
    if (
      marked.state === "unread" ||
      (input.madeBy !== undefined && home.lastUsedAt > input.madeBy)
    ) {
      return {
        machines: 0,
        files: 0,
        projects: 0,
        incomplete: ["workspace_files"],
      };
    }
    const conversationIds = direct.map(({ id }) => id);
    const machines = await endMachinesOf({ conversationIds, destroyMachine });
    if (input.held) {
      return {
        machines: machines.ended,
        files: 0,
        projects: 0,
        incomplete: machines.failed > 0 ? ["workspace_machine"] : [],
      };
    }
    const incomplete = machines.failed > 0 ? ["workspace_machine"] : [];
    let files = 0;
    let bytesGone = false;
    try {
      files += await stack.blob.deletePrefix(
        projectPrefixOf(home.conversationId),
        ctl
      );
      bytesGone = true;
      await stack.blob.delete(
        connectorMarkOf(home.conversationId, input.account),
        ctl
      );
    } catch (cause) {
      logFailure("workspace account forget", cause);
      incomplete.push("workspace_files");
    }
    // The project's record goes only once its files have (SAF6): before, a store's fault left the
    // files with no record that finds them, and the next disconnect could not reach them.
    const projects = bytesGone ? await forgetProjects(db, [home.projectId]) : 0;
    return { machines: machines.ended, files, projects, incomplete };
  } catch (cause) {
    logFailure("workspace account forget", cause);
    return undefined;
  }
}
