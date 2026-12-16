/**
 * The reaper (decision HX64; SR13, S-COST-5): one per cell, under a lease in Postgres, every
 * minute, on whichever replica holds it. An app crash, a deploy or a sleeping laptop can never
 * leave a billable machine running: each runner also has its own dead-man switch, and this is the
 * app's half.
 *
 * Every minute it reconciles both ways. A machine the app ended that a runner still has is
 * destroyed, one past its deadline is destroyed whoever holds it, and a claim whose machine no
 * runner has is marked gone. A name the app never recorded is its runner's to end, by its deadline.
 * Every hour it ends what has had its time: a project unused for 7 days (its sealed copies and its
 * key), a project's older copies past the newest two and a branch past its days, kept originals
 * past theirs, and rows of machines long ended. A project still in use has its newest copy copied
 * onto itself before the bucket's own rule, which counts from creation, could take it (SR8). A
 * legal hold keeps whatever it covers.
 *
 * Each minute it also watches every open code job's long jobs (HX165, `workspace/watch.ts`): their
 * cards move with their progress, a change they sent is handed in, and their project is saved at
 * least every 10 minutes while they run. Each hour it keeps a person's workspace to its days
 * (HX161, `workspace/retention.ts`): a file they sent 7 days after it arrived, however lately it
 * was used (finding 111), a made file 7 days after its last use, the long jobs' records with them,
 * and the bytes of what is still kept written onto themselves before the bucket's rule.
 *
 * It reads ids, times and states, and counts each machine it ends itself on `compute.kill` with
 * kind `reaper`. Machines by state and a runner's own kills come from the runner's health sampler
 * (`compose/gated-ports/compute.ts`), so nothing is counted twice.
 */
import { hostname } from "node:os";
import { productionComposition } from "@compose/production";
import { projectKeptDays } from "@core/compute/project-format";
import { reconcileMachines } from "@core/compute/reconcile";
import { originalLimits } from "@core/media/originals";
import type { ListedMachine } from "@core/compute/reconcile";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import type { ComputePort } from "@core/ports/compute";
import { db } from "@db";
import {
  claimExpiryPass,
  deleteSnapshotRows,
  forgetProjects,
  machinesEndedSince,
  markRefreshed,
  noteMachineEnded,
  noteMachinesSeen,
  openMachines,
  projectsUnusedSince,
  projectsUsedSince,
  purgeEndedMachines,
  snapshotsPastKeeping,
  snapshotsToRefresh,
  takeReaperLease,
} from "@db/services/compute-projects";
import { heldAttachmentOwners } from "@db/services/retention";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { originalsPrefixOf } from "@agent/lib/media/originals";
import { placeJobStep } from "@agent/lib/orchestration/status";
import { heldFilePrefixes } from "@agent/lib/rights/retention-hooks";
import { jobsPrefixOf, projectPrefixOf, workspacePrefixesOf } from "./snapshot";
import { lastUsesIn } from "./workspace/places";
import {
  arrivalOf,
  expireJobRecords,
  forgetAccountMarks,
  refreshUsedMadeFiles,
  refreshUsedOriginals,
} from "./workspace/retention";
import { watchLongJobs } from "./workspace/watch";
import type { PlaceJobStep } from "./workspace/watch";

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;
/** A project's days after its last use, as the published schedule says them (HX61). */
const workspaceKeptDays = projectKeptDays;
/** Longer than a minute's sweep, so a holder keeps the cell while it lives and loses it when it dies. */
const leaseMs = 90_000;
/** A claim in flight: its machine can be on the runner a moment before its row, or the reverse. */
const graceMs = 2 * minuteMs;
/** How far past its deadline a machine may run before this ends it. The runner's own switch is first. */
const marginMs = 5 * minuteMs;
/** A copy refreshed through this process is held in memory once, so only a small one is. */
const refreshMaxBytes = 64 * 1024 * 1024;
const batch = 200;

function stackOf(market: string) {
  return productionComposition.stackFor(market, { asDeployment: true });
}

/** What the reaper reaches in each market: its runner, through the gate, and its bucket. */
export interface ReaperReach {
  computeFor(
    market: string
  ):
    | Pick<
        ComputePort,
        "list" | "destroy" | "find" | "exec" | "read" | "write" | "saveProject"
      >
    | undefined;
  storeFor(
    market: string
  ): Pick<
    BlobPort,
    "list" | "get" | "put" | "delete" | "deletePrefix" | "copy"
  >;
}

function controlFor(market: string): Ctl {
  return { market, signal: AbortSignal.timeout(30_000) };
}

async function reconcileMarket(input: {
  readonly market: string;
  readonly now: number;
  readonly reach: ReaperReach;
  readonly held: Awaited<ReturnType<typeof openMachines>>;
  readonly endedNames: ReadonlySet<string>;
}) {
  const { market, now } = input;
  const compute = input.reach.computeFor(market);
  let listed: readonly ListedMachine[] | undefined;
  if (compute) {
    try {
      listed = await compute.list(controlFor(market));
    } catch (cause) {
      // A runner that did not answer is never read as one with nothing on it.
      logFailure("compute reaper list", cause);
    }
  }
  const held = input.held.filter((machine) => machine.market === market);
  const steps = reconcileMachines({
    held: held.map((machine) => ({
      name: machine.name,
      claimedAt: machine.claimedAt.getTime(),
      deadlineAt: machine.deadlineAt.getTime(),
    })),
    ended: input.endedNames,
    listed,
    now,
    graceMs,
    marginMs,
  });
  let destroyed = 0;
  let ended = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One machine at a time, so a runner is never flooded. */
  for (const step of steps) {
    if (step.kind === "destroy") {
      try {
        await compute?.destroy(step.id, controlFor(market));
        destroyed += 1;
        // The reaper's own kill: a runner's own (its deadline, idle, memory) it counts itself.
        traceMetric("compute.kill", 1, { market, kind: "reaper" });
      } catch (cause) {
        logFailure("compute reaper destroy", cause);
        continue;
      }
    }
    if (
      await noteMachineEnded(db, { name: step.name, reason: step.why, at: now })
    ) {
      ended += 1;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  if (listed) {
    const live = new Set(listed.map((machine) => machine.name));
    await noteMachinesSeen(db, {
      names: held
        .filter((machine) => live.has(machine.name))
        .map((machine) => machine.name),
      at: now,
    });
  }
  return { destroyed, ended };
}

/** Kept originals past their days, by folder, in one market's bucket, leaving what a hold keeps. */
async function expireOriginals(input: {
  readonly store: Pick<BlobPort, "list" | "get" | "deletePrefix">;
  readonly market: string;
  readonly now: number;
  readonly keep: readonly string[];
}) {
  const ctl = controlFor(input.market);
  const entries = await input.store.list("originals", ctl);
  // Each folder's last use: its manifest's write, which a use makes and a refresh never does (HX161).
  const newest = lastUsesIn(entries);
  // A kept original's days after its last use, as the published schedule says them (HX14, HX161).
  const cutoff = input.now - originalLimits.keepDays * dayMs;
  const kept = [...newest].filter(
    ([folder]) => !input.keep.some((prefix) => folder.startsWith(prefix))
  );
  const unused = kept.flatMap(([folder, at]) => (at < cutoff ? [folder] : []));
  // And never past 7 days after it arrived, as the published schedule says, however lately it was
  // used (finding 111): its manifest's keptAt is its arrival, which a use never moves.
  const arrivedLongAgo = await Promise.all(
    kept
      .filter(([, at]) => at >= cutoff)
      .map(async ([folder]) => {
        const arrived = await arrivalOf(input.store, folder, ctl);
        return arrived !== undefined && arrived < cutoff ? [folder] : [];
      })
  );
  const old = [...unused, ...arrivedLongAgo.flat()];
  await Promise.all(old.map((folder) => input.store.deletePrefix(folder, ctl)));
  return old.length;
}

/** A kept original's arrival, from its manifest; undefined where it cannot be read. */

/** Where a hold's copies are kept, under the original's own key: no lifecycle rule names it. */
const heldCopyPrefix = "held";

/** Held bytes are written onto themselves once they are this old, two days before the rule. */
const heldRefreshAfterMs = 5 * dayMs;

/**
 * What a legal hold keeps, kept from the bucket's 7-day rule two ways (findings 146 and 38, C3A5).
 * Every object under a held prefix gets one copy under `held/<key>`, made by the store itself
 * whatever its size, which the bucket's lifecycle rules never expire, and which the retention
 * schedule lets go once no standing hold covers it. And a small one whose last write is five days
 * old or more is written onto itself (the copy `refreshUsedOriginals` makes), as before.
 */
async function refreshHeldFiles(input: {
  readonly reach: ReaperReach;
  readonly markets: readonly string[];
  readonly now: number;
  readonly prefixes: readonly string[];
}) {
  let refreshed = 0;
  let copied = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One object at a time, in memory once. */
  for (const market of input.markets) {
    const store = input.reach.storeFor(market);
    const ctl = controlFor(market);
    for (const prefix of new Set(input.prefixes)) {
      try {
        // Unread, every copy is made again: the store overwrites, and nothing is lost by it.
        const copies = await store
          .list(`${heldCopyPrefix}/${prefix}`, ctl)
          .catch((cause: unknown) => {
            logFailure("compute reaper held copies", cause);
            return [];
          });
        const made = new Set(copies.map(({ key }) => key));
        for (const entry of await store.list(prefix, ctl)) {
          const copy = `${heldCopyPrefix}/${entry.key}`;
          // A store that cannot copy still has the rewrite below for what is small.
          if (!made.has(copy)) {
            const done = await Promise.resolve()
              .then(() => store.copy(entry.key, copy, ctl))
              .then(
                () => true,
                (cause: unknown) => {
                  logFailure("compute reaper held copy", cause);
                  return false;
                }
              );
            if (done) copied += 1;
          }
          if (
            input.now - entry.modifiedAt < heldRefreshAfterMs ||
            entry.bytes > refreshMaxBytes
          ) {
            continue;
          }
          const bytes = await store.get(entry.key, ctl);
          if (bytes === undefined) continue;
          await store.put(
            entry.key,
            bytes,
            { mediaType: "application/octet-stream" },
            ctl
          );
          refreshed += 1;
        }
      } catch (cause) {
        logFailure("compute reaper held files", cause);
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { refreshed, copied };
}

/** The hourly pass: what has had its time goes, and what is still used is kept from the bucket's rule. */
async function expire(input: {
  readonly now: number;
  readonly markets: readonly string[];
  readonly reach: ReaperReach;
  readonly heldConversations: readonly string[];
  readonly heldFiles: readonly string[];
  readonly place?: PlaceJobStep | undefined;
}) {
  const { now, reach } = input;
  const held = new Set(input.heldConversations);
  let projects = 0;
  const unused = await projectsUnusedSince(db, {
    before: now - workspaceKeptDays * dayMs,
    limit: batch,
  });
  /* oxlint-disable eslint/no-await-in-loop -- One project at a time: its bytes, then its key and rows. */
  for (const project of unused) {
    if (held.has(project.conversationId)) continue;
    try {
      await reach
        .storeFor(project.market)
        .deletePrefix(
          projectPrefixOf(project.conversationId),
          controlFor(project.market)
        );
      // Its account marks go with it, so a later project there starts unmarked (HX167).
      await forgetAccountMarks({
        store: reach.storeFor(project.market),
        conversationId: project.conversationId,
        ctl: controlFor(project.market),
      });
      projects += await forgetProjects(db, [project.id]);
    } catch (cause) {
      logFailure("compute reaper project", cause);
    }
  }
  let pruned = 0;
  for (const project of await projectsUsedSince(db, {
    since: now - (workspaceKeptDays + 1) * dayMs,
    limit: batch,
  })) {
    // A legal hold keeps every copy of a project it covers, not only one nobody uses (finding 38).
    if (held.has(project.conversationId)) continue;
    const old = await snapshotsPastKeeping(db, {
      projectId: project.id,
      branchesBefore: now - workspaceKeptDays * dayMs,
    });
    const store = reach.storeFor(project.market);
    const gone: string[] = [];
    for (const snapshot of old) {
      try {
        await store.delete(snapshot.objectKey, controlFor(project.market));
        gone.push(snapshot.id);
      } catch (cause) {
        logFailure("compute reaper snapshot", cause);
      }
    }
    pruned += await deleteSnapshotRows(db, gone);
  }
  let refreshed = 0;
  const due = await snapshotsToRefresh(db, {
    refreshedBefore: now - dayMs,
    usedSince: now - workspaceKeptDays * dayMs,
    limit: 50,
  });
  for (const { snapshot, market } of due) {
    // A large copy is copied by the runner's own store, never through this process's memory.
    if (snapshot.bytes > refreshMaxBytes) continue;
    try {
      const store = reach.storeFor(market);
      const bytes = await store.get(snapshot.objectKey, controlFor(market));
      if (!bytes) continue;
      await store.put(
        snapshot.objectKey,
        bytes,
        { mediaType: "application/octet-stream" },
        controlFor(market)
      );
      await markRefreshed(db, { id: snapshot.id, at: now });
      refreshed += 1;
    } catch (cause) {
      logFailure("compute reaper refresh", cause);
    }
  }
  let originals = 0;
  const keep = input.heldConversations.map((id) => originalsPrefixOf(id));
  const keepJobs = input.heldConversations.map((id) => jobsPrefixOf(id));
  const workspace = { records: 0, noticed: 0, refreshed: 0 };
  for (const market of input.markets) {
    try {
      originals += await expireOriginals({
        store: reach.storeFor(market),
        market,
        now,
        keep,
      });
    } catch (cause) {
      logFailure("compute reaper originals", cause);
    }
    try {
      const records = await expireJobRecords({
        store: reach.storeFor(market),
        market,
        now,
        keep: keepJobs,
        place: input.place,
      });
      workspace.records += records.expired;
      workspace.noticed += records.noticed;
      workspace.refreshed += await refreshUsedOriginals({
        store: reach.storeFor(market),
        market,
        now,
      });
    } catch (cause) {
      logFailure("compute reaper workspace", cause);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // What a legal hold keeps, written onto itself before the bucket's own rule, which counts from
  // creation, could take it: a held chat's uploads and attachments, and its workspace's copies and
  // kept originals, whether or not anyone uses them (findings 146 and 38).
  const keptFromTheRule = await refreshHeldFiles({
    reach,
    markets: input.markets,
    now,
    prefixes: [
      ...input.heldFiles,
      ...input.heldConversations.flatMap((id) => workspacePrefixesOf(id)),
    ],
  });
  workspace.refreshed += keptFromTheRule.refreshed;
  workspace.refreshed += await refreshUsedMadeFiles({
    storeFor: (market) => reach.storeFor(market),
    now,
  }).catch((cause: unknown) => {
    logFailure("compute reaper made files", cause);
    return 0;
  });
  const machines = await purgeEndedMachines(db, { before: now - dayMs });
  return {
    projects,
    pruned,
    refreshed,
    originals,
    machines,
    workspace,
    // Copies a hold keeps under `held/`, made this pass (C3A5).
    heldCopies: keptFromTheRule.copied,
  };
}

/**
 * One sweep of the cell, if this holder has the lease. Safe to run on every replica every minute:
 * only the holder does anything, and a holder that died is replaced once its lease runs out.
 */
export async function sweepCompute(input: {
  readonly cell: string;
  readonly holder: string;
  readonly now: number;
  readonly markets: readonly string[];
  readonly reach: ReaperReach;
  /** Conversations a legal hold covers: nothing of theirs is expired. */
  readonly heldConversations: () => Promise<readonly string[]>;
  /**
   * The uploads' and attachments' prefixes a legal hold covers, written onto themselves before the
   * bucket's rule could take them (finding 146). Left out, none.
   */
  readonly heldFiles?: (() => Promise<readonly string[]>) | undefined;
  /** A job's step line on its card, for the long jobs' watch (`placeJobStep`). */
  readonly place?: PlaceJobStep | undefined;
}) {
  const { cell, holder, now } = input;
  if (!(await takeReaperLease(db, { cell, holder, now, leaseMs }))) {
    return { swept: false as const };
  }
  const held = await openMachines(db, { limit: 1000 });
  const endedNames = new Set(
    (await machinesEndedSince(db, { since: now - dayMs, limit: 5000 })).map(
      (machine) => machine.name
    )
  );
  const markets = [
    ...new Set([...input.markets, ...held.map((machine) => machine.market)]),
  ];
  let destroyed = 0;
  let ended = 0;
  /* oxlint-disable eslint/no-await-in-loop -- One market at a time, each its own runner. */
  for (const market of markets) {
    const done = await reconcileMarket({
      market,
      now,
      reach: input.reach,
      held,
      endedNames,
    });
    destroyed += done.destroyed;
    ended += done.ended;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  const watched = input.place
    ? await watchLongJobs({
        now,
        reach: input.reach,
        place: input.place,
      }).catch((cause: unknown) => {
        logFailure("compute reaper watch", cause);
        return undefined;
      })
    : undefined;
  const expired = (await claimExpiryPass(db, {
    cell,
    holder,
    now,
    everyMs: hourMs,
  }))
    ? await expire({
        now,
        markets,
        reach: input.reach,
        heldConversations: await input.heldConversations(),
        heldFiles: (await input.heldFiles?.()) ?? [],
        place: input.place,
      })
    : undefined;
  return { swept: true as const, destroyed, ended, watched, expired };
}

/** The sweep in production: this cell, every market where code runs, through the gated ports. */
export async function runComputeReaper(now = Date.now()) {
  const { plane } = await productionComposition.source.effective();
  const markets = Object.entries(plane.markets).flatMap(([id, market]) =>
    !id.startsWith("__") &&
    ["internal", "beta", "live"].includes(market.status) &&
    market.features.codeExecution === true
      ? [id]
      : []
  );
  return sweepCompute({
    cell: plane.cell.id,
    holder: `${hostname()}:${String(process.pid)}`,
    now,
    markets,
    reach: {
      computeFor: (market) => stackOf(market).compute,
      storeFor: (market) => stackOf(market).blob,
    },
    heldConversations: async () =>
      (await heldAttachmentOwners(db)).conversations,
    heldFiles: heldFilePrefixes,
    place: async (taskId, line) => {
      await placeJobStep(taskId, line);
    },
  });
}
