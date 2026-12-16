/**
 * The plan: from a change to what must run. Every changed TypeScript declaration is traced to the
 * surfaces it can reach and so to the lanes that exercise them; every other file goes by its rule;
 * the unit tests are vitest's own related set plus what the rules name. Anything the selector
 * cannot place makes the change wide, and wide is the whole system (aff-select, AFG1 onward).
 */
import ts from "typescript";
import type { FileChange } from "./git";
import type { ClosedList } from "./keyed";
import { changedEntries, closedLists } from "./keyed";
import type { LaneEntry } from "./lane-map";
import { lanesFor } from "./lane-map";
import type { Rule } from "./rules";
import { ruleFor } from "./rules";
import { standingLanes } from "./standing";
import { placeUnit, surfaceCensus } from "./surfaces";
import type { Start, StartResult, TraceLimits } from "./trace";
import type { Tracer } from "./trace";
import { createTracer, isSpecFile } from "./trace";
import type { UnitChange } from "./units";
import { changedUnits, parse, parseErrors, rebound, unitsOf } from "./units";

const defaultLimits: TraceLimits = {
  depth: 40,
  units: 12_000,
  visit: 3000,
  ms: 15 * 60_000,
  share: 0.4,
};

const smokeLanes = ["gate", "telegram"] as const;

/** Run by every release gate beside the related tests: cheap, and they read the tree as a whole. */
const censusTests = ["tests/source", "tests/docs", "tests/registry"] as const;

interface LaneReason {
  /** The changed declaration (`file#key`) or the file a rule placed. */
  readonly from: string;
  /** From the declaration to the surface's unit. */
  readonly chain: readonly string[];
  readonly surface: string;
}

export interface Plan {
  readonly base: string;
  readonly head: string;
  readonly wide: boolean;
  readonly wideReasons: readonly string[];
  readonly changed: {
    readonly files: readonly {
      readonly path: string;
      readonly status: string;
      readonly kind: string;
    }[];
    readonly declarations: readonly (UnitChange & { readonly file: string })[];
  };
  readonly round: {
    readonly tests: readonly string[];
    readonly lint: readonly string[];
  };
  readonly release: {
    readonly typeCheck: true;
    readonly build: true;
    readonly lint: readonly string[];
    readonly tests: readonly string[];
    readonly censusTests: readonly string[];
    readonly lanes: readonly {
      readonly lane: string;
      readonly reasons: readonly LaneReason[];
    }[];
    readonly smoke: readonly string[];
  };
  readonly whole: boolean;
  readonly surfaces: {
    readonly total: number;
    readonly reached: readonly {
      readonly surface: string;
      readonly from: string;
      readonly chain: readonly string[];
    }[];
    readonly uncovered: readonly string[];
  };
  readonly notSelected: {
    readonly lanes: readonly string[];
    readonly count: number;
  };
  readonly tests: {
    readonly mode: string;
    readonly related: number;
    readonly declarationLevel: number;
  };
  readonly trace: {
    readonly starts: number;
    readonly unitsAsked: number;
    /** Members the walk met that nothing names through any type, so reached through their container. */
    readonly unreferenced: readonly string[];
    readonly ms: number;
    /** The trace alone, from loading the program to the last start, without vitest's related tests. */
    readonly walkMs: number;
    readonly peakRssMb: number;
    readonly perStart: readonly {
      readonly start: string;
      readonly surfaces: number;
      /** Lanes its own surfaces and lane files pick (GTM43), before the free-scenario lanes. */
      readonly lanes: number;
      readonly visited: number;
      readonly wide: string | undefined;
    }[];
  };
}

export interface SelectInput {
  readonly root: string;
  readonly base: string;
  readonly head: string;
  readonly changes: readonly FileChange[];
  readonly laneMap: {
    readonly entries: readonly LaneEntry[];
    readonly problem?: string;
  };
  /**
   * For a file, the lanes whose own harness it is (`readLaneHarness`): a change to it, or a trace
   * that reaches it, picks them. A missing harness list is a `problem`, which makes the change wide.
   */
  readonly harness?: {
    readonly files: ReadonlyMap<string, readonly string[]>;
    readonly problem?: string;
  };
  /** A tracer already loaded for this root, kept across plans (the backtest); made here otherwise. */
  readonly tracer?: Tracer;
  /** Every lane the tree has, by name. */
  readonly lanes: readonly string[];
  readonly limits?: TraceLimits;
  /** vitest's related test files for these source files, or a stand-in in a fixture. */
  readonly related: (files: readonly string[]) => Promise<readonly string[]>;
  /** Trace even once the change is wide, to explain what it reaches. */
  readonly explain?: boolean;
}

/** The changed entries of the generated seed manifest, by seed path. */
function manifestEntries(text: string | undefined) {
  const out = new Map<string, string>();
  if (text === undefined) {
    return out;
  }
  const file = parse("manifest.ts", text);
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const path = node.properties.find(
        (property) =>
          ts.isPropertyAssignment(property) &&
          property.name.getText(file) === "path"
      );
      if (
        path !== undefined &&
        ts.isPropertyAssignment(path) &&
        ts.isStringLiteral(path.initializer)
      ) {
        out.set(path.initializer.text, node.getText(file));
        return;
      }
    }
    node.forEachChild(visit);
  };
  visit(file);
  return out;
}

export async function selectAffected(input: SelectInput): Promise<Plan> {
  const began = Date.now();
  const limits = input.limits ?? defaultLimits;
  const wideReasons: string[] = [];
  const declarations: (UnitChange & { file: string })[] = [];
  const files: { path: string; status: string; kind: string }[] = [];
  const starts: Start[] = [];
  const direct: { surface: string; from: string }[] = [];
  const laneReasons = new Map<string, LaneReason[]>();
  const ruleTests = new Set<string>();
  const literalRules: { path: string; rule: Rule }[] = [];
  const listChanges: { list: ClosedList; entries: readonly string[] }[] = [];
  const reexports: { path: string; name: string }[] = [];
  const pathCensus: string[] = [];
  const relatedSources: string[] = [];
  const changedSeeds = new Set(
    input.changes
      .filter((change) => /^config\/prompts\/.+\.md$/u.test(change.path))
      .map((change) => change.path.slice("config/prompts/".length))
  );

  const pickLane = (lane: string, reason: LaneReason) => {
    laneReasons.set(lane, [...(laneReasons.get(lane) ?? []), reason]);
  };

  const harness = input.harness?.files ?? new Map<string, readonly string[]>();
  for (const change of input.changes) {
    const rule = ruleFor(change);
    files.push({ path: change.path, status: change.status, kind: rule.kind });
    for (const lane of harness.get(change.path) ?? []) {
      pickLane(lane, {
        from: change.path,
        chain: [change.path],
        surface: `lane:${lane} (its own harness)`,
      });
    }
    if (rule.wide !== undefined) {
      wideReasons.push(rule.wide);
    }
    for (const surface of rule.surfaces ?? []) {
      direct.push({ surface, from: change.path });
    }
    for (const lane of rule.lanes ?? []) {
      pickLane(lane.lane, {
        from: change.path,
        chain: [change.path],
        surface: `lane:${lane.lane}`,
      });
    }
    for (const test of rule.tests ?? []) {
      ruleTests.add(test);
    }
    if (rule.literals !== undefined) {
      literalRules.push({ path: change.path, rule });
    }
    if (rule.unplaced !== undefined || rule.literals !== undefined) {
      pathCensus.push(change.path);
    }
    if (!rule.typescript) {
      for (const lane of standingLanes(change.path, [])) {
        pickLane(lane.lane, {
          from: change.path,
          chain: [change.path],
          surface: `lane:${lane.lane} (${lane.why})`,
        });
      }
      continue;
    }
    const before = change.before();
    const after = change.after();
    const old = before === undefined ? undefined : parse(change.path, before);
    const now = after === undefined ? undefined : parse(change.path, after);
    if (
      (before !== undefined && parseErrors(change.path, before) > 0) ||
      (after !== undefined && parseErrors(change.path, after) > 0)
    ) {
      wideReasons.push(`${change.path} does not parse`);
      continue;
    }
    const oldUnits = old === undefined ? [] : unitsOf(old);
    const newUnits = now === undefined ? [] : unitsOf(now);
    let changed = changedUnits(oldUnits, newUnits);
    // An import or re-export that now names something else moved no unit's text (GTM20): each unit
    // using a re-bound import is changed, and a re-bound export is placed and traced from its users.
    const moved = rebound(old, now);
    if (moved.stars.length > 0) {
      wideReasons.push(
        `${change.path} adds or removes an \`export * from\` (${moved.stars.join(", ")})`
      );
    }
    for (const local of moved.imports) {
      const word = new RegExp(
        `(?<![\\w$])${local.replaceAll("$", "\\$")}(?![\\w$])`,
        "u"
      );
      for (const unit of newUnits) {
        if (word.test(unit.text) && !changed.some((c) => c.key === unit.key)) {
          changed.push({
            key: unit.key,
            change: "changed",
            kind: unit.kind,
            parent: unit.parent,
          });
        }
      }
    }
    for (const name of moved.exports) {
      reexports.push({ path: change.path, name });
      const placed = placeUnit(change.path, name, after ?? "");
      for (const surface of placed.surfaces) {
        direct.push({ surface, from: `${change.path}#${name}` });
      }
      if (placed.lane !== undefined) {
        pickLane(placed.lane, {
          from: change.path,
          chain: [change.path],
          surface: `lane:${placed.lane}`,
        });
      }
      if (placed.wide !== undefined) {
        wideReasons.push(placed.wide);
      }
      if (!isSpecFile(change.path) && after !== undefined) {
        relatedSources.push(change.path);
      }
    }
    if (change.path === "config/prompts/manifest.ts") {
      const was = manifestEntries(before);
      const is = manifestEntries(after);
      const entries = new Set(
        [...was.keys(), ...is.keys()].filter(
          (key) => was.get(key) !== is.get(key)
        )
      );
      const unexplained = [...entries].filter(
        (entry) => !changedSeeds.has(entry)
      );
      if (unexplained.length > 0) {
        wideReasons.push(
          `the seed manifest differs from its seeds at ${unexplained.slice(0, 3).join(", ")}`
        );
      }
      // Its entries are the seeds, placed by their own rule; its id union follows them.
      changed = changed.filter(
        (unit) => !/^(?:promptSeedFiles|ArtifactId)(?:\.|$)/u.test(unit.key)
      );
    }
    for (const unit of changed) {
      declarations.push({ ...unit, file: change.path });
    }
    if (changed.length > 0) {
      for (const lane of standingLanes(
        change.path,
        changed.map((unit) => unit.key)
      )) {
        pickLane(lane.lane, {
          from: change.path,
          chain: [change.path],
          surface: `lane:${lane.lane} (${lane.why})`,
        });
      }
    }
    for (const unit of changed) {
      const [list, text] =
        unit.change === "removed" ? [oldUnits, before] : [newUnits, after];
      const spans =
        list.find((candidate) => candidate.key === unit.key)?.spans ?? [];
      const own = spans
        .map(([start, end]) => (text ?? "").slice(start, end))
        .join("\n");
      const placed = placeUnit(change.path, unit.key, own);
      for (const surface of placed.surfaces) {
        direct.push({ surface, from: `${change.path}#${unit.key}` });
      }
      if (placed.lane !== undefined) {
        pickLane(placed.lane, {
          from: change.path,
          chain: [change.path],
          surface: `lane:${placed.lane}`,
        });
      }
      if (placed.wide !== undefined) {
        wideReasons.push(placed.wide);
      }
    }
    if (changed.length > 0) {
      if (!isSpecFile(change.path) && after !== undefined) {
        relatedSources.push(change.path);
      }
      if (isSpecFile(change.path) && after !== undefined) {
        ruleTests.add(change.path);
      }
    }
    const keys = new Set(newUnits.map((unit) => unit.key));
    for (const unit of changed) {
      // A closed list's entries alone: traced from where each entry is written (GTM12).
      const list = closedLists.find(
        (candidate) =>
          candidate.file === change.path && candidate.container === unit.key
      );
      const entries =
        list === undefined || unit.change !== "changed"
          ? undefined
          : changedEntries(list, before, after);
      if (list !== undefined && entries !== undefined) {
        listChanges.push({ list, entries });
        for (const test of list.tests) {
          ruleTests.add(test);
        }
        continue;
      }
      if (unit.change !== "removed") {
        starts.push({
          file: change.path,
          key: unit.key,
          why: `${unit.change} ${unit.key}`,
          change: unit.change,
        });
      } else if (unit.parent !== undefined && keys.has(unit.parent)) {
        starts.push({
          file: change.path,
          key: unit.parent,
          why: `removed ${unit.key}`,
        });
      }
    }
  }

  if (input.laneMap.problem !== undefined) {
    wideReasons.push(input.laneMap.problem);
  }
  if (input.harness === undefined) {
    wideReasons.push("no lane harness list was read");
  } else if (input.harness.problem !== undefined) {
    wideReasons.push(input.harness.problem);
  }

  let results: StartResult[] = [];
  let unitsAsked = 0;
  let census = new Set<string>();
  let unreferenced: string[] = [];
  let total = 0;
  let declarationTests: string[] = [];
  const needTrace =
    starts.length > 0 ||
    literalRules.length > 0 ||
    listChanges.length > 0 ||
    reexports.length > 0;
  const traceNow =
    needTrace && (wideReasons.length === 0 || input.explain === true);
  const censusFound = new Set<string>();
  const walkBegan = Date.now();
  let walkMs = 0;
  if (traceNow) {
    const tracer = input.tracer ?? createTracer(input.root, harness);
    const askedBefore = tracer.asked();
    census = surfaceCensus(tracer.paths, tracer.text);
    total = census.size;
    for (const { path, rule } of literalRules) {
      const held = (rule.literals ?? []).flatMap((literal) =>
        tracer.literalUnits(
          literal,
          (candidate) =>
            candidate === "config/prompts/manifest.ts" || candidate === path
        )
      );
      if (held.length === 0) {
        if (rule.unplaced === "wide") {
          wideReasons.push(
            `no TypeScript names ${path} (${(rule.literals ?? []).join(", ")})`
          );
        }
        continue;
      }
      for (const id of held) {
        const hash = id.lastIndexOf("#");
        starts.push({
          file: id.slice(0, hash),
          key: id.slice(hash + 1),
          why: `holds ${(rule.literals ?? []).join(", ")} for ${path}`,
        });
      }
    }
    for (const { list, entries } of listChanges) {
      // A list read whole as well (GTM42): every reader not proved to answer per name is reached.
      if (list.perName !== undefined) {
        for (const id of tracer.listReaders(list.file, list.container)) {
          if (list.perName.includes(id)) {
            continue;
          }
          const hash = id.lastIndexOf("#");
          starts.push({
            file: id.slice(0, hash),
            key: id.slice(hash + 1),
            why: `reads ${list.container} whole`,
          });
        }
      }
      for (const entry of entries) {
        for (const id of tracer.literalSites(entry, list.file, list.builtIn)) {
          const hash = id.lastIndexOf("#");
          starts.push({
            file: id.slice(0, hash),
            key: id.slice(hash + 1),
            why: `writes "${entry}", an entry of ${list.container}`,
          });
        }
      }
    }
    for (const { path, name } of reexports) {
      for (const id of tracer.exportUsers(path, name)) {
        const hash = id.lastIndexOf("#");
        starts.push({
          file: id.slice(0, hash),
          key: id.slice(hash + 1),
          why: `uses ${name}, re-exported by ${path} from elsewhere now`,
        });
      }
    }
    for (const start of starts) {
      if (!tracer.inProgram(start.file) && !start.file.startsWith("evals/")) {
        wideReasons.push(`${start.file} is outside the TypeScript program`);
      }
    }
    const unique = [
      ...new Map(
        starts.map((start) => [`${start.file}#${start.key}`, start])
      ).values(),
    ];
    results = tracer.trace(unique, limits, census, input.explain !== true);
    unitsAsked = tracer.asked() - askedBefore;
    unreferenced = tracer.unreferenced();
    for (const path of pathCensus) {
      const needles = [
        path,
        ...(/\.[a-z0-9]+$/u.test(path) &&
        (path.split("/").at(-1) ?? "").length >= 8
          ? [path.split("/").at(-1) ?? ""]
          : []),
      ];
      for (const candidate of tracer.paths) {
        if (
          isSpecFile(candidate) &&
          needles.some((needle) => tracer.text(candidate).includes(needle))
        ) {
          censusFound.add(candidate);
        }
      }
    }
    declarationTests = [...new Set(results.flatMap((result) => result.tests))];
    walkMs = Date.now() - walkBegan;
  } else if (needTrace) {
    results = starts.map((start) => ({
      start,
      surfaces: [],
      lanes: [],
      tests: [],
      visited: 0,
      wide: undefined,
    }));
  }
  for (const result of results) {
    if (result.wide !== undefined) {
      wideReasons.push(result.wide);
    }
  }

  const reached = new Map<
    string,
    { surface: string; from: string; chain: readonly string[] }
  >();
  for (const { surface, from } of direct) {
    if (!reached.has(surface)) {
      reached.set(surface, { surface, from, chain: [from] });
    }
  }
  for (const result of results) {
    const from = `${result.start.file}#${result.start.key}`;
    for (const hit of result.surfaces) {
      if (!reached.has(hit.surface)) {
        reached.set(hit.surface, {
          surface: hit.surface,
          from,
          chain: hit.chain,
        });
      }
    }
    for (const hit of result.lanes) {
      const lane = hit.surface.slice("lane:".length);
      pickLane(lane, { from, chain: hit.chain, surface: hit.surface });
    }
  }
  const uncovered: string[] = [];
  for (const hit of reached.values()) {
    const lanes = lanesFor(hit.surface, input.laneMap.entries);
    // A registered tool's own id is another name for its file's tool: only the file's counts.
    const alias =
      hit.surface.startsWith("tool:") &&
      census.size > 0 &&
      !census.has(hit.surface);
    if (lanes.length === 0 && !alias) {
      uncovered.push(hit.surface);
    }
    for (const lane of lanes) {
      pickLane(lane, {
        from: hit.from,
        chain: hit.chain,
        surface: hit.surface,
      });
    }
  }
  // A lane whose script drives a free scenario lists `unknown:<why>`: it is picked whenever the
  // change reaches a surface no lane lists, since it may be the one that exercises it.
  const firstUncovered = reached.get(uncovered[0] ?? "");
  if (firstUncovered !== undefined) {
    for (const entry of input.laneMap.entries) {
      if (entry.surfaces.some((surface) => surface.startsWith("unknown:"))) {
        pickLane(entry.lane, {
          from: firstUncovered.from,
          chain: firstUncovered.chain,
          surface: `${firstUncovered.surface}, which no lane lists (this lane's scenario is free)`,
        });
      }
    }
  }
  // A lane whose script hands the turn to a live model (`unknown:live-model`) runs whatever tools
  // the model picks, on its chats: it is picked whenever the change reaches any tool or channel,
  // not only one no lane lists (AFG32). A measured entry from a whole-system run narrows nothing
  // here; the map's owner drops the marker once the lane's tools are pinned.
  const modelFacing = [...reached.values()].find((hit) =>
    /^(?:tool|channel):/u.test(hit.surface)
  );
  if (modelFacing !== undefined) {
    for (const entry of input.laneMap.entries) {
      if (entry.surfaces.includes("unknown:live-model")) {
        pickLane(entry.lane, {
          from: modelFacing.from,
          chain: modelFacing.chain,
          surface: `${modelFacing.surface}, which this lane's live model may call on any turn`,
        });
      }
    }
  }

  const wide = wideReasons.length > 0;
  const related =
    relatedSources.length > 0 ? await input.related(relatedSources) : [];
  const testFiles = [
    ...new Set([...related, ...declarationTests, ...ruleTests, ...censusFound]),
  ].toSorted();
  const lint = input.changes
    .filter(
      (change) =>
        change.status !== "deleted" &&
        /\.(?:ts|tsx|js|mjs|cjs)$/u.test(change.path)
    )
    .map((change) => change.path)
    .toSorted();
  const smoke: string[] = [...smokeLanes];
  const picked = wide
    ? input.lanes.filter((lane) => !smoke.includes(lane))
    : [...laneReasons.keys()]
        .filter((lane) => !smoke.includes(lane))
        .toSorted();
  const lanes = picked.map((lane) => ({
    lane,
    reasons: laneReasons.get(lane) ?? [
      { from: "wide", chain: [], surface: "the whole system" },
    ],
  }));
  const chosen = new Set([...picked, ...smoke]);
  const notSelected = input.lanes.filter((lane) => !chosen.has(lane));
  return {
    base: input.base,
    head: input.head,
    wide,
    wideReasons: [...new Set(wideReasons)],
    changed: { files, declarations },
    round: { tests: testFiles, lint },
    release: {
      typeCheck: true,
      build: true,
      lint,
      tests: testFiles,
      censusTests: [...censusTests],
      lanes,
      smoke,
    },
    whole: wide,
    surfaces: {
      total,
      reached: [...reached.values()],
      uncovered: uncovered.toSorted(),
    },
    notSelected: { lanes: notSelected, count: notSelected.length },
    tests: {
      mode: "vitest related",
      related: related.length,
      declarationLevel: declarationTests.length,
    },
    trace: {
      starts: results.length,
      unitsAsked,
      unreferenced,
      ms: Date.now() - began,
      walkMs,
      peakRssMb: Math.round(process.memoryUsage().rss / 1e6),
      perStart: results.map((result) => ({
        start: `${result.start.file}#${result.start.key}`,
        surfaces: result.surfaces.length,
        lanes: new Set([
          ...result.lanes.map((hit) => hit.surface.slice("lane:".length)),
          ...result.surfaces.flatMap((hit) =>
            lanesFor(hit.surface, input.laneMap.entries)
          ),
        ]).size,
        visited: result.visited,
        wide: result.wide,
      })),
    },
  };
}

const n = (value: number) => String(value);

/** The plan in words, for a person. */
export function planReport(plan: Plan) {
  const lines = [
    `Affected: ${plan.base.slice(0, 12)}..${plan.head}`,
    `Changed: ${n(plan.changed.files.length)} files, ${n(plan.changed.declarations.length)} declarations`,
  ];
  if (plan.wide) {
    lines.push(
      `WIDE, so the whole system runs (${n(plan.release.lanes.length + plan.release.smoke.length)} lanes):`,
      ...plan.wideReasons.slice(0, 20).map((reason) => `  - ${reason}`)
    );
    if (plan.wideReasons.length > 20) {
      lines.push(`  - and ${n(plan.wideReasons.length - 20)} more`);
    }
  }
  lines.push(
    `Unit tests: ${n(plan.release.tests.length)} files (vitest related ${n(plan.tests.related)}, by declaration ${n(plan.tests.declarationLevel)}), plus ${plan.release.censusTests.join(", ")}`,
    `Lint: ${n(plan.release.lint.length)} files`,
    `Smoke: ${plan.release.smoke.join(", ")}`
  );
  if (!plan.wide) {
    lines.push(`Lanes: ${n(plan.release.lanes.length)}`);
    for (const lane of plan.release.lanes) {
      const [first] = lane.reasons;
      const more =
        lane.reasons.length > 1
          ? ` and ${n(lane.reasons.length - 1)} more`
          : "";
      lines.push(
        `  ${lane.lane}: ${first?.surface ?? ""} from ${first?.from ?? ""} (${first?.chain.join(" -> ") ?? ""})${more}`
      );
    }
  }
  const of =
    plan.surfaces.total > 0
      ? ` of ${n(plan.surfaces.total)}`
      : " (by rule; not traced)";
  lines.push(`Surfaces reached: ${n(plan.surfaces.reached.length)}${of}`);
  if (plan.surfaces.uncovered.length > 0) {
    lines.push(`  No lane lists: ${plan.surfaces.uncovered.join(", ")}`);
  }
  const skipped =
    plan.notSelected.count > 0 ? ` (${plan.notSelected.lanes.join(", ")})` : "";
  lines.push(
    `Not selected: ${n(plan.notSelected.count)} lanes${skipped}`,
    `Trace: ${n(plan.trace.starts)} starts, ${n(plan.trace.unitsAsked)} units asked, ${n(Math.round(plan.trace.ms / 1000))} s, ${n(plan.trace.peakRssMb)} MB`
  );
  // The starts that pick the most lanes, where a narrower plan would have to start (GTM43).
  const widest = plan.trace.perStart
    .filter((start) => start.lanes > 0)
    .toSorted((a, b) => b.lanes - a.lanes || b.visited - a.visited)
    .slice(0, 5);
  if (widest.length > 0) {
    lines.push(
      `Widest starts: ${widest.map((start) => `${start.start} (${n(start.lanes)} lanes, ${n(start.visited)} declarations)`).join("; ")}`
    );
  }
  return lines.join("\n");
}

/**
 * The round's checks in words (AFG52), for `pnpm affected:round`: the unit test files a builder runs
 * for the working tree's own uncommitted change (vitest's related tests and the tests the trace
 * reached), as one command to paste, and the files to lint. No lane is in it: lanes are the release
 * gate's.
 */
export function roundReport(plan: Plan) {
  const files = plan.changed.files.length;
  if (files === 0) {
    return "Round checks: no uncommitted change.";
  }
  const lines = [
    `Round checks for the uncommitted change: ${n(files)} files, ${n(plan.changed.declarations.length)} declarations, ${n(plan.round.tests.length)} unit test files`,
  ];
  if (plan.round.tests.length === 0) {
    lines.push("No unit test reaches this change.");
  } else {
    lines.push(
      ...plan.round.tests.map((file) => `  ${file}`),
      `Run: pnpm exec vitest run --maxWorkers=2 ${plan.round.tests.join(" ")}`
    );
  }
  if (plan.round.lint.length > 0) {
    lines.push(`Lint: pnpm exec oxlint ${plan.round.lint.join(" ")}`);
  }
  if (plan.wide) {
    lines.push(
      "The change is wide for the release gate, which runs the whole system; these are the round's checks alone."
    );
  }
  return lines.join("\n");
}
