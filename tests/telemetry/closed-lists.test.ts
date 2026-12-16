/**
 * What ordinary traffic writes passes the rollup's closed lists (OV19): a chat, a tools and a work
 * turn's own spans and stage spans as `closeTurnTrace` labels them, and the points a send made at
 * the door writes, with nothing counted as suspected content. Each such value would raise
 * `telemetry.content_canary`, and AL8 pages both founders on any count of it, so ordinary turns
 * paged them every minute (the sim and stress lanes, 2026-11-11). Made-up times only.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { closedListsFor } from "@compose/observability";
import { adapterRegistry } from "@compose/registry";
import { channelIdSchema } from "@core/control-plane/types";
import { cleanLabels, spanDimsOf } from "@core/telemetry/rollup";
import { stageSpansOf } from "@core/telemetry/trace";
import { turnRouteSchema } from "@core/turn/triage";

const lists = closedListsFor({
  plane: controlPlane,
  registry: adapterRegistry,
});

/** Every stage a turn marks, a few milliseconds apart, so each stage span is made. */
const stages = Object.fromEntries(
  [
    "webhook",
    "triage_started",
    "triage_race",
    "triage_done",
    "burst_started",
    "burst_closed",
    "disclosure",
    "media_ready",
    "dispatched",
    "accepted",
  ].map((stage, at) => [stage, 1_000_000 + at * 10])
);

describe("ordinary traffic against the closed lists", () => {
  it.each(turnRouteSchema.options)(
    "a %s turn's own span and its stage spans carry no suspect value",
    (route) => {
      const labels = { market: "us", channel: "telegram", route };
      const spans = [
        ...stageSpansOf(stages).map((span) => ({
          name: span.name,
          startedAt: span.startedAt,
          durationMs: span.durationMs,
          outcome: "ok",
          errorTag: null,
          attributes: { ...labels, stage: span.stage },
        })),
        {
          name: "turn",
          startedAt: 1_000_000,
          durationMs: 900,
          outcome: "ok",
          errorTag: null,
          attributes: { ...labels, message_generation: "1" },
        },
      ];
      expect(spans.length).toBeGreaterThan(4);
      for (const span of spans) {
        const { dims, suspect } = spanDimsOf(span, lists);
        expect({ span: span.name, suspect }).toEqual({
          span: span.name,
          suspect: 0,
        });
        expect(dims.route).toBe(route);
      }
    }
  );

  it("a model call's own route still passes beside the turn's", () => {
    const { dims, suspect } = spanDimsOf(
      {
        name: "model.call",
        startedAt: 0,
        durationMs: 1,
        outcome: "ok",
        errorTag: null,
        attributes: { market: "in", route: "coordinator" },
      },
      lists
    );
    expect(suspect).toBe(0);
    expect(dims.route).toBe("coordinator");
  });

  it.each(channelIdSchema.options)(
    "a send at the door on %s writes channel.outcome with no suspect label",
    (channel) => {
      // A send's outcome is its mode (`SendOutcome`): "native" is the one a send that went
      // writes. Every label is on a list now (LA6), so this is the value the door really writes.
      const { labels, suspect } = cleanLabels(
        "channel.outcome",
        { market: "door", channel, outcome: "native" },
        lists
      );
      expect(suspect).toBe(0);
      expect(labels.market).toBe("door");
    }
  );

  it("still catches words where a code belongs", () => {
    expect(
      spanDimsOf(
        {
          name: "turn",
          startedAt: 0,
          durationMs: 1,
          outcome: "ok",
          errorTag: null,
          attributes: { market: "planted sentence nobody should see" },
        },
        lists
      ).suspect
    ).toBe(1);
    expect(
      cleanLabels("channel.outcome", { market: "doors" }, lists).suspect
    ).toBe(1);
  });
});
