/**
 * Field round 1's live switches (FDX5, then FON1). They shipped off for the round's live gate on the
 * founders' own accounts; the founders then asked for them on (2026-11-15: "Me and Dhruv should
 * obviously have all the features"). Every market serves only the founders at `internal` today, so
 * on means on for the two of them. Before a market opens to testers, the founders decide again.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import {
  beforeMoments,
  designVerify,
  fileStores,
  precallNudge,
} from "@config/settings";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";

describe("field round 1's live switches (FON1)", () => {
  it("are on for the founders at internal, as they asked, and off at every other status", () => {
    // Before a market opens to testers, the founders decide again (cold audit control-plane-2).
    expect({
      precall: precallNudge.enabled,
      beforeMoments: beforeMoments.enabled,
    }).toEqual({
      precall: { internal: true, otherwise: false },
      beforeMoments: { internal: true, otherwise: false },
    });
    // The page look is gated by each market's own policy, not by status (triage step 3).
    expect(designVerify.look.enabled).toBe(true);
  });
});

/**
 * Field round 2 ships off as well (F2X2): a Microsoft store waits for Files.ReadWrite, every Drive
 * piece reads `drive.file` from the grant (WA2; on the consent screen since AF1), and the round's
 * market switches are off where a market opens. At `internal` the founders get the teams and the
 * two key connectors (FD1); Granola's MCP route stays off for them, and call digests are on (AF2).
 */
describe("field round 2's switches (F2X2)", () => {
  const round = [
    "teamsConnector",
    "fathomConnector",
    "firefliesConnector",
    "granolaMcpConnector",
    "callDigests",
  ];

  it("are all off as shipped", () => {
    expect(fileStores.microsoftFiles).toBe(false);
    for (const market of ["us", "au", "in"]) {
      const features = controlPlane.markets[market]?.features ?? {};
      expect(round.map((name) => features[name])).toEqual(
        round.map(() => false)
      );
    }
  });

  it("reach the founders at internal, apart from Granola's MCP route", () => {
    const { plane } = buildEffectiveControlPlane({
      file: controlPlane,
      declarations: adapterRegistry.map((definition) => definition.handling),
      layers: [
        {
          source: "db",
          entries: [{ path: "markets.in.status", value: "internal" }],
        },
      ],
    });
    const features = plane.markets.in?.features ?? {};
    expect(
      Object.fromEntries(round.map((name) => [name, features[name]]))
    ).toEqual({
      teamsConnector: true,
      fathomConnector: true,
      firefliesConnector: true,
      granolaMcpConnector: false,
      // AF2: "drive.file and tasks are on the consent screen" (the founders' setup notes, Status
      // 2026-11-17), so the held meeting digest reaches both founders at internal (FD1).
      callDigests: true,
    });
  });
});
