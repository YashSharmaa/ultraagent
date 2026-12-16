/**
 * The writer's closed lists and the reader's can never disagree (AL8, 2026-11-30). Every code the
 * telemetry hub and the rollups let through, on every span dimension and on every label a served
 * metric carries, is one the operator API shows: a code of ours read back as suspected content
 * paged AL8 with nothing wrong ("tool-calls", the framework's finish reason, against the port's
 * "tool_calls"; an attestation the host adds; `telegram.*` failure tags). And the canary keeps its
 * purpose: a value that could be a person's words is still hidden and still counted.
 *
 * Made-up values only.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { tools } from "@config/tools";
import { closedListsFor, vendorCodeNamespaces } from "@compose/observability";
import { adapterRegistry } from "@compose/registry";
import {
  checkCode,
  seriesDimensions,
  servedMetrics,
  spanDimensions,
} from "@app/ops/api/v1/answers/codes";
import type { ControlPlane } from "@core/control-plane/types";
import { codeNamespaces } from "@core/telemetry/labels";
import type { CodeList, SpanRollupDimension } from "@core/telemetry/rollup";
import { CodeTally } from "@app/ops/api/v1/answers/codes";

const lists = closedListsFor({
  plane: controlPlane,
  registry: adapterRegistry,
});

/** The values a writer's list holds, where it is a list and not a form. */
function valuesOf(list: CodeList | undefined): readonly string[] {
  // The writer's lists of codes are sets of strings; a form is only a `has`.
  return list instanceof Set ? Array.from<unknown, string>(list, String) : [];
}

/** Whether a set of lists keeps an attestation's id on its days-left point. */
function keepsAttestation(from: ReturnType<typeof closedListsFor>, id: string) {
  return from.label("attestation.days_left", "id")?.has(id);
}

/** The reader's name for a span dimension, as the rollups name their columns. */
const rollupName: Readonly<
  Record<(typeof spanDimensions)[number], SpanRollupDimension>
> = {
  market: "market",
  channel: "channel",
  port: "port",
  adapter: "adapter",
  model: "model",
  route: "route",
  work: "work",
  population: "population",
  tool_name: "toolName",
  effect_class: "effectClass",
  outcome: "outcome",
  error_tag: "errorTag",
  finish_reason: "finishReason",
};

/** Whether the reader would hide a code the writer let through, and page AL8 for it. */
function hiddenByReader(dimension: string, value: string) {
  const verdict = checkCode(dimension, value, controlPlane);
  return verdict !== undefined && "hidden" in verdict;
}

describe("the reader's lists hold every code the writer's let through", () => {
  it.each(spanDimensions)("span dimension %s", (dimension) => {
    const written = valuesOf(lists.dimension(rollupName[dimension]));
    const offTheReader = written.filter((value) =>
      hiddenByReader(dimension, value)
    );
    expect(offTheReader).toEqual([]);
  });

  it("every tool name the writer takes, a prefix row's own tools among them", () => {
    const toolList = lists.dimension("toolName");
    const names = Object.keys(tools).map((name) =>
      name.endsWith("*") ? `${name.slice(0, -1)}open` : name
    );
    for (const name of names) {
      expect(toolList?.has(name)).toBe(true);
      expect(hiddenByReader("tool_name", name)).toBe(false);
    }
  });

  it.each(seriesDimensions)("every served metric's %s label", (dimension) => {
    const offTheReader = servedMetrics.flatMap((metric) =>
      valuesOf(lists.label(metric, dimension))
        .filter((value) => hiddenByReader(dimension, value))
        .map((value) => `${metric} ${value}`)
    );
    expect(offTheReader).toEqual([]);
  });

  it("the framework's finish reasons, which the writer stores as they come", () => {
    const tally = new CodeTally();
    for (const reason of ["tool-calls", "content-filter", "stop", "length"]) {
      expect(tally.shown("finish_reason", reason, controlPlane)).toBe(reason);
    }
    expect(tally.canary).toBe(0);
  });
});

describe("the canary keeps its purpose", () => {
  it.each([...spanDimensions, ...seriesDimensions])(
    "a one-word message on %s is hidden, and counted unless that list is partial",
    (dimension) => {
      const tally = new CodeTally();
      const shown = tally.shown(dimension, "hello", controlPlane);
      expect(shown === null || shown === "other").toBe(true);
      expect(tally.suppressed).toBe(1);
    }
  );

  it("a value with a space, an address or a phone number pages wherever it appears", () => {
    for (const value of ["my wife", "jo@example.com", "+61400000000"]) {
      for (const dimension of ["market", "outcome", "finish_reason", "route"]) {
        const tally = new CodeTally();
        expect(tally.shown(dimension, value, controlPlane)).toBeNull();
        expect(tally.canary).toBe(1);
      }
    }
  });
});

describe("the writer's own lists hold what is running", () => {
  /** The running plane as the host's derived layer leaves it: one attestation more. */
  const running: ControlPlane = {
    ...controlPlane,
    attestations: {
      ...controlPlane.attestations,
      "blob-bucket-in-cell": {
        checked: "made-up",
        value: "Yes",
        by: "made-up",
        at: "2026-11-23",
      },
    },
  };

  it("an attestation the running plane adds keeps its id, and an unknown one is still dropped", () => {
    const fileOnly = closedListsFor({
      plane: controlPlane,
      registry: adapterRegistry,
    });
    const withRunning = closedListsFor({
      plane: controlPlane,
      registry: adapterRegistry,
      running: () => running,
    });
    expect(keepsAttestation(fileOnly, "blob-bucket-in-cell")).toBe(false);
    expect(keepsAttestation(withRunning, "blob-bucket-in-cell")).toBe(true);
    expect(keepsAttestation(withRunning, "hello")).toBe(false);
  });

  it("a channel adapter's own failure tag is one a failure's tag may be", () => {
    const tags = lists.dimension("errorTag");
    expect(tags?.has("telegram.aborted")).toBe(true);
    expect(
      lists.label("ops.failure", "error_tag")?.has("telegram.aborted")
    ).toBe(true);
    expect(lists.label("delivery.say", "error_tag")).toBeUndefined();
    expect(tags?.has("john.smith")).toBe(false);
  });

  it("every code an adapter builds from a template starts with a namespace a tag may have", () => {
    const spaces = new Set<string>([
      ...codeNamespaces,
      ...vendorCodeNamespaces,
    ]);
    const found = new Set<string>();
    const walk = (folder: string) => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith(".ts") && !entry.name.includes("test")) {
          const text = readFileSync(path, "utf8");
          for (const match of text.matchAll(
            /(?:super|new [A-Za-z]*Error)\(\s*`(?<space>[a-z][a-z0-9_]*)\.\$\{/gu
          )) {
            const space = match.groups?.space;
            if (space !== undefined) found.add(space);
          }
        }
      }
    };
    walk("adapters");
    expect(found.size).toBeGreaterThan(0);
    expect([...found].filter((space) => !spaces.has(space))).toEqual([]);
  });
});
