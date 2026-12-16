/**
 * CPU and memory of what a stress run started, by what each process is, read off the host's own
 * process table with the browser supervisor's readers. A Chromium (any process with a profile
 * folder or a process type in its command line) counts as `chromium`, whatever started it. Nothing
 * from a command line goes further than this file: a sample is a group's name and numbers.
 */
import type {
  ProcessRow,
  hostProcessTable,
} from "../../compose/browser-service.ts";

export type Group = "server" | "browser-service" | "chromium" | "postgres";

/** What a run starts itself. A Chromium is found under one of them. */
const startedGroups = ["server", "browser-service", "postgres"] as const;

export interface GroupSample {
  readonly kind: "process";
  readonly at: number;
  readonly group: Group;
  readonly processes: number;
  readonly memoryBytes: number;
  readonly cpuPercent: number;
}

function isChromium(row: ProcessRow) {
  return /--user-data-dir=|--type=/u.test(row.args);
}

/** The root and everything under it. */
function treeOf(root: number, rows: readonly ProcessRow[]) {
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) {
    const siblings = children.get(row.ppid) ?? [];
    siblings.push(row);
    children.set(row.ppid, siblings);
  }
  const found: ProcessRow[] = [];
  const self = rows.find((row) => row.pid === root);
  const queue = self ? [self] : [];
  const seen = new Set<number>();
  while (queue.length > 0) {
    const row = queue.shift();
    if (!row || seen.has(row.pid)) continue;
    seen.add(row.pid);
    found.push(row);
    queue.push(...(children.get(row.pid) ?? []));
  }
  return found;
}

export function createSampler(input: {
  readonly readProcesses: ReturnType<typeof hostProcessTable>;
  readonly now: () => number;
  /** The root process of each thing the run started. */
  readonly roots: () => Readonly<
    Partial<Record<(typeof startedGroups)[number], number>>
  >;
}) {
  const lastCpu = new Map<
    Group,
    { readonly at: number; readonly cpuMs: number }
  >();
  return async (): Promise<GroupSample[]> => {
    const at = input.now();
    const rows = await input.readProcesses();
    const byGroup = new Map<Group, ProcessRow[]>();
    const add = (group: Group, row: ProcessRow) => {
      const list = byGroup.get(group) ?? [];
      list.push(row);
      byGroup.set(group, list);
    };
    const roots = input.roots();
    for (const group of startedGroups) {
      const root = roots[group];
      if (root === undefined) continue;
      for (const row of treeOf(root, rows)) {
        add(isChromium(row) ? "chromium" : group, row);
      }
    }
    const samples: GroupSample[] = [];
    for (const [group, members] of byGroup) {
      const cpuMs = members.reduce((sum, row) => sum + row.cpuMs, 0);
      const before = lastCpu.get(group);
      lastCpu.set(group, { at, cpuMs });
      samples.push({
        kind: "process",
        at,
        group,
        processes: members.length,
        memoryBytes: members.reduce((sum, row) => sum + row.memoryBytes, 0),
        cpuPercent:
          before && at > before.at
            ? Math.round(
                (Math.max(0, cpuMs - before.cpuMs) / (at - before.at)) * 1000
              ) / 10
            : 0,
      });
    }
    return samples;
  };
}
