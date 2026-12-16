/**
 * The workspace's telemetry is closed by lists, not by the code pattern (decisions HX140, HX141):
 * a file's name, a package or a project reads as a code, so only a value on its label's list is
 * kept, at the hub, at the rollup and in the operator API; a span's error tag is a code or
 * `unexpected`. Made-up names only. Separate harness checks (R21 and R22) run the
 * same rule end to end, scripted and on the real runner.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import type { MetricPoint, SpanRecord } from "@core/ports/telemetry";
import {
  closeWorkspaceLabels,
  closeWorkspaceSpan,
  computeFileTypes,
  isWorkspaceTelemetry,
  workspaceLabelList,
} from "@core/telemetry/compute";
import { sanitizeLabels } from "@core/telemetry/sanitize";
import { closedListsFor } from "@compose/observability";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import { checkCode } from "@app/ops/api/v1/answers/codes";

const fileName = "statement_march.pdf";
const packageName = "pandas-ta";

function capturing() {
  const spans: SpanRecord[] = [];
  const points: MetricPoint[] = [];
  const composition = createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: false,
    now: Date.now,
    fetch: () => Promise.reject(new Error("no host")),
    readEnv: () => undefined,
    onObservabilityError: () => undefined,
    telemetrySink: {
      writeSpans: (written) => {
        spans.push(...written);
        return Promise.resolve();
      },
      writeMetrics: (written) => {
        points.push(...written);
        return Promise.resolve();
      },
    },
  });
  return { composition, captured: { spans, points } };
}

const counted = (points: readonly MetricPoint[], name: string) =>
  points
    .filter((point) => point.name === name)
    .reduce((sum, point) => sum + point.value, 0);

describe("the workspace's lists", () => {
  it("keep a file's name out where the pattern alone lets it through", () => {
    expect(sanitizeLabels({ type: fileName }).clean).toEqual({
      type: fileName,
    });
    expect(
      closeWorkspaceLabels("compute.files", {
        market: "in",
        kind: "hand_back",
        outcome: "refused",
        type: fileName,
      })
    ).toEqual({
      clean: { market: "in", kind: "hand_back", outcome: "refused" },
      notAllowed: 0,
      offList: 1,
    });
    for (const type of computeFileTypes) {
      expect(closeWorkspaceLabels("compute.files", { type }).clean).toEqual({
        type,
      });
    }
  });

  it("drop a label a name never carries, and close a new name in the family by default", () => {
    expect(
      closeWorkspaceLabels("compute.exec_ms", {
        outcome: "killed",
        type: packageName,
      })
    ).toEqual({ clean: { outcome: "killed" }, notAllowed: 1, offList: 0 });
    expect(
      closeWorkspaceLabels("workspace.files", {
        market: "in",
        kind: "projects",
      }).clean
    ).toEqual({ market: "in", kind: "projects" });
    expect(
      closeWorkspaceLabels("workspace.not_listed", { market: "in", kind: "in" })
    ).toEqual({ clean: { market: "in" }, notAllowed: 1, offList: 0 });
    // A name outside the family is left to the pattern and the rollup's lists.
    expect(
      closeWorkspaceLabels("ops.failure", { type: fileName }).clean
    ).toEqual({
      type: fileName,
    });
    // The family is every `compute.*` and `workspace.*` name, and nothing else.
    expect(
      ["compute.exec_ms", "workspace.jobs", "ops.failure", "computer.x"].map(
        isWorkspaceTelemetry
      )
    ).toEqual([true, true, false, false]);
  });

  it("give a workspace span's tag from its own list, or `unexpected`", () => {
    expect(
      closeWorkspaceSpan("compute.exec", { outcome: "killed" }, "timeout")
    ).toEqual({
      clean: { outcome: "killed" },
      notAllowed: 0,
      offList: 0,
      errorTag: "timeout",
    });
    expect(
      closeWorkspaceSpan(
        "compute.job",
        { step_kind: packageName },
        "PlantedClinicError"
      )
    ).toEqual({ clean: {}, notAllowed: 0, offList: 2, errorTag: "unexpected" });
  });

  it("are the rollup's lists too: an empty one for a label a name never carries", () => {
    const lists = closedListsFor({
      plane: controlPlane,
      registry: adapterRegistry,
    });
    expect(lists.label("compute.files", "type")?.has("csv_formula")).toBe(true);
    expect(lists.label("compute.files", "type")?.has(fileName)).toBe(false);
    expect(lists.label("compute.exec_ms", "error_tag")?.has("timeout")).toBe(
      false
    );
    expect(lists.label("compute.kill", "kind")?.has("reaper")).toBe(true);
    // The market is the plane's own list, as for every other name.
    expect(workspaceLabelList("compute.files", "market")).toBeUndefined();
    expect(workspaceLabelList("compute.files", "instance")).toEqual([]);
    expect(lists.label("compute.files", "market")?.has("in")).toBe(true);
  });
});

describe("the hub", () => {
  it("drops a file's name under a workspace label and counts it", async () => {
    const { composition, captured } = capturing();
    composition.telemetry.metric("compute.files", 1, {
      market: "in",
      kind: "original",
      outcome: "refused",
      type: fileName,
    });
    composition.telemetry.metric("workspace.bytes", 4096, {
      market: "in",
      kind: packageName,
    });
    await composition.flushObservability();
    expect(JSON.stringify(captured.points)).not.toContain(fileName);
    expect(JSON.stringify(captured.points)).not.toContain(packageName);
    expect(counted(captured.points, "telemetry.content_canary")).toBe(2);
    expect(
      captured.points.find((point) => point.name === "compute.files")?.labels
    ).toEqual({ market: "in", kind: "original", outcome: "refused" });
  });

  it("turns a tag that is not a code into `unexpected` on any span, and counts it", async () => {
    const { composition, captured } = capturing();
    const span = {
      traceId: "a".repeat(32),
      startedAt: Date.now(),
      durationMs: 2,
    } as const;
    composition.telemetry.span({
      ...span,
      name: "tool.execute",
      outcome: "failed",
      errorTag: `could not read in/${fileName}`,
    });
    composition.telemetry.span({
      ...span,
      name: "compute.exec",
      outcome: "failed",
      errorTag: "PlantedClinicError",
      attributes: { market: "in", outcome: "failed" },
    });
    composition.telemetry.span({
      ...span,
      name: "compute.exec",
      outcome: "failed",
      errorTag: "exit_nonzero",
      attributes: { market: "in", outcome: "failed" },
    });
    await composition.flushObservability();
    expect(captured.spans.map((each) => each.errorTag)).toEqual([
      "unexpected",
      "unexpected",
      "exit_nonzero",
    ]);
    expect(counted(captured.points, "telemetry.content_canary")).toBe(2);
  });
});

describe("the operator API", () => {
  it("shows the workspace's own outcomes and tags, and a missing label, without a canary", () => {
    for (const outcome of ["killed", "refused", "shown", "resized", "label"]) {
      expect(checkCode("outcome", outcome)).toEqual({ shown: outcome });
    }
    expect(checkCode("error_tag", "exit_nonzero")).toEqual({
      shown: "exit_nonzero",
    });
    expect(checkCode("error_tag", "PlantedClinicError")).toEqual({
      other: true,
    });
    expect(checkCode("market", "none")).toEqual({ shown: "none" });
    expect(checkCode("outcome", fileName)).toEqual({
      hidden: true,
      canary: true,
    });
  });
});
