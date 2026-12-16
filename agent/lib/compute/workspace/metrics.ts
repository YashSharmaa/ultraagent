/**
 * A person's workspace as counts, from day one (decision HX172; observability plan 6.4): each time
 * one is read whole, one point per place for its files and its bytes, and one per long job's state.
 * A point is a person's count with nothing about them: never a ref, a name, a path, a kind of file
 * or anything inside one. Labels come from closed lists (`workspacePlaces`, `jobRecordStates`).
 *
 * The names are reserved in `core/ports/telemetry.ts` and closed in `core/telemetry/compute.ts`;
 * until both hold them nothing is emitted, rather than a name the hub would drop.
 */
import { metricNames } from "@core/ports/telemetry";
import type { MetricName } from "@core/ports/telemetry";
import {
  emptyCounts,
  jobRecordStates,
  workspacePlaces,
} from "@core/compute/workspace";
import type {
  JobRecordState,
  WorkspaceCounts,
  WorkspacePlace,
} from "@core/compute/workspace";
import { traceMetric } from "@agent/lib/messaging/trace";

const reserved: ReadonlySet<string> = new Set(metricNames);

function isReserved(name: string): name is MetricName {
  return reserved.has(name);
}

/** What a workspace holds, as counts, from what a read found. */
export function countsOf(
  entries: readonly {
    readonly place: WorkspacePlace;
    readonly bytes: number;
    readonly state?: JobRecordState | undefined;
  }[]
): WorkspaceCounts & {
  readonly jobs: Readonly<Record<JobRecordState, number>>;
} {
  const counts = emptyCounts();
  const files = { ...counts.files };
  const bytes = { ...counts.bytes };
  const jobs: Record<JobRecordState, number> = {
    running: 0,
    lost: 0,
    done: 0,
    failed: 0,
    stopped: 0,
    changed: 0,
  };
  for (const entry of entries) {
    files[entry.place] += 1;
    bytes[entry.place] += entry.bytes;
    if (entry.place === "jobs" && entry.state !== undefined)
      jobs[entry.state] += 1;
  }
  return { files, bytes, jobsRunning: jobs.running, jobs };
}

/** One person's workspace, as points: counts only, labelled by place and state. */
export function noteWorkspaceCounts(
  market: string,
  counts: ReturnType<typeof countsOf>
) {
  const files = "workspace.files";
  const bytes = "workspace.bytes";
  const jobs = "workspace.jobs";
  for (const place of workspacePlaces) {
    if (isReserved(files))
      traceMetric(files, counts.files[place], { market, kind: place });
    if (isReserved(bytes))
      traceMetric(bytes, counts.bytes[place], { market, kind: place });
  }
  for (const state of jobRecordStates) {
    if (counts.jobs[state] > 0 && isReserved(jobs)) {
      traceMetric(jobs, counts.jobs[state], { market, state });
    }
  }
}
