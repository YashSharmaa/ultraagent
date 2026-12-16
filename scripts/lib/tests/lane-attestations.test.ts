/**
 * The made-up attestations a real-stack lane hands its own server. The shipped file holds none, so
 * these are what lets a lane's raised market reach the adapters its fakes stand in for. Read with
 * the shipped file itself (`vi.importActual`), not the unit tests' own overlay.
 */
import { describe, expect, it, vi } from "vitest";
import { adapterRegistry } from "@compose/registry";
import type * as PlaneModule from "@config/control-plane";
import { attestationProblems } from "@core/control-plane/decide";
import {
  buildEffectiveControlPlane,
  parseEnvOverrides,
} from "@core/control-plane/overrides";
import { madeUpAttestations } from "@tests/helpers/made-up-attestations";
import { laneAttestations } from "../lane-attestations.ts";

const now = Date.parse("2026-12-16T12:00:00Z");

describe("a lane's own attestations", () => {
  it("are one override entry per made-up row, by the made-up operator, dated the day it runs", () => {
    const entries = laneAttestations(new Date(now));
    expect(Object.keys(entries).toSorted()).toEqual(
      Object.keys(madeUpAttestations)
        .map((id) => `attestations.${id}`)
        .toSorted()
    );
    for (const row of Object.values(entries)) {
      expect(row).toMatchObject({
        by: "A made-up operator, for a test lane",
        at: "2026-12-16",
      });
    }
  });

  it("are taken by the lane server's env layer over the shipped file, and clear the adapters they cover", async () => {
    const { default: file } = await vi.importActual<typeof PlaneModule>(
      "@config/control-plane"
    );
    const effective = buildEffectiveControlPlane({
      file,
      layers: [
        parseEnvOverrides(
          JSON.stringify({
            ...laneAttestations(new Date(now)),
            "markets.us.status": "internal",
          })
        ),
      ],
      declarations: adapterRegistry.map((definition) => definition.handling),
    });
    expect(effective.rejected).toEqual([]);
    const covered = adapterRegistry.filter(
      ({ handling }) =>
        handling.requiredAttestations.length > 0 &&
        handling.requiredAttestations.every((required) =>
          Object.hasOwn(madeUpAttestations, required.id)
        )
    );
    expect(covered.length).toBeGreaterThan(3);
    for (const { handling } of covered) {
      expect(
        attestationProblems(handling, effective.plane.attestations, now)
      ).toEqual([]);
    }
  });
});
