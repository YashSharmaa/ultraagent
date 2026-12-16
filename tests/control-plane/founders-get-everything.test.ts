/**
 * Buying and booking in hand-back mode, against the real config and declarations: the person pays
 * on their own device in the US, Canada and India, nothing that moves money through a payment
 * rail runs anywhere, `internal` included, until `pnpm ctl payment-rails on` names the market and
 * the status, and card and balance modes stay off everywhere (decisions BK10 and BK13).
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { resolveChain } from "@core/control-plane/chain";
import { buildAdapterCatalog, decide } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { policyVersionOf } from "@core/control-plane/version";
import { everySignoff } from "@tests/helpers/compliance";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const now = Date.parse("2026-11-10T12:00:00Z");
const declarations = adapterRegistry.map((definition) => definition.handling);

function worldOf(plane: ControlPlane): PolicyWorld {
  return {
    plane,
    policyVersion: policyVersionOf(plane, declarations),
    catalog: buildAdapterCatalog(adapterRegistry),
    now,
    production: true,
    signoffs: everySignoff,
  };
}

function planeWith(entries: Readonly<Record<string, JsonValue>>) {
  const effective = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "db",
        entries: Object.entries(entries).map(([path, value]) => ({
          path,
          value,
        })),
      },
    ],
  });
  expect(effective.rejected).toEqual([]);
  return effective.plane;
}

const founders = planeWith({
  "markets.us.status": "internal",
  "markets.ca.status": "internal",
  "markets.in.status": "internal",
  "markets.au.status": "internal",
});

function toolCodes(plane: ControlPlane, market: string, tool: string) {
  const entry = plane.tools[tool];
  if (!entry) throw new Error(`No ${tool} in the tools table.`);
  return decide(worldOf(plane), {
    market,
    tool,
    effectClass: entry.effectClass,
    port: entry.port,
    features: entry.feature ? [entry.feature] : undefined,
    internalSubject: true,
    betaAllowlisted: true,
  });
}

const atBeta = planeWith({
  "markets.us.status": "beta",
  "markets.in.status": "beta",
  "markets.au.status": "beta",
});

describe("making a picture, for the founders only (decision FD1)", () => {
  it.each(["us", "in", "au"])("is on at internal in %s", (market) => {
    const codes = toolCodes(founders, market, "make_image").reasons.map(
      ({ code }) => code
    );
    expect(codes).not.toContain("toggle.feature_off");
  });

  // Pictures went on at beta in Australia with the beta set, each marked as made by AI, and stay
  // off in India; the US's beta set is decided with its cell (N15, decision SS6).
  it.each(["us", "in"])("stays off at beta in %s", (market) => {
    const codes = toolCodes(atBeta, market, "make_image").reasons.map(
      ({ code }) => code
    );
    expect(codes).toContain("toggle.feature_off");
  });

  it("is on at beta in au, with the beta set (N15)", () => {
    const codes = toolCodes(atBeta, "au", "make_image").reasons.map(
      ({ code }) => code
    );
    expect(codes).not.toContain("toggle.feature_off");
  });

  it.each(["us", "in", "au"])(
    "reaches the image adapter at internal in %s",
    (market) => {
      const { chain } = resolveChain(worldOf(founders), market, "image", {
        internalSubject: true,
        features: ["imageGeneration"],
      });
      expect(chain.map((entry) => entry.adapter)).toContain("openai-image");
    }
  );
});

const notCapabilities: ReadonlySet<string> = new Set([
  // No payment processor's key is on the server (EON8).
  "paymentRails",
  "storedCards",
  "rateLimit",
  "abuseGuard",
  "actionMonitor",
  // The full chat check held and reran the founders' replies in ten lane runs of the v0.33.39 gate
  // (EON9, superseding EON1 for this switch).
  "judgeChatReplies",
  // Built, not yet shown working end to end: no passing lane or test takes their branch with the
  // switch on (EON10, superseding EON1 for these four).
  "judgeCompaction",
  "noticeOwnBubble",
  "momentEveningTrial",
  "eqNeedWords",
  // On, the reaction beside their words lands only after the reply (EON1).
  "replyAtTriage",
  "firstBubbleEarly",
  // Beta one's early bubble, on for the founders only once measured (BOB10, BOB12).
  "chatFirstBubbleEarly",
  "bookingFromBalance",
  // N21 is not confirmed, and our own LinkedIn app is not set up: LinkedIn's API and co-browse
  // stay off for the founders too (8G, EON8).
  "linkedinConnector",
  "linkedinCobrowse", // gitleaks:allow -- a switch's name, not a secret.
  // Field round 2: Granola's MCP route has no redirect URI and an assumed answer's shape (CDT5).
  // Call digests are on for the founders since drive.file is on the consent screen (AF2).
  "granolaMcpConnector",
  // x402 is plumbing until the founders give the product a wallet (AGP11 as changed, AGB-p6-p7-5).
  "x402Payments",
]);

describe("founders get every feature at internal (decision FD1)", () => {
  it.each(["us", "in", "au"])("turns on every capability in %s", (market) => {
    const features = founders.markets[market]?.features ?? {};
    const off = Object.entries(features)
      .filter(([name, on]) => !on && !notCapabilities.has(name))
      .map(([name]) => name);
    expect(off).toEqual([]);
  });

  it.each(["us", "in", "au"])("changes nothing at beta in %s", (market) => {
    expect(atBeta.markets[market]?.features).toEqual(
      controlPlane.markets[market]?.features
    );
  });

  it("counts usage for the founders at internal, and in no market a file turns it on in (OV8, J5)", () => {
    for (const market of ["us", "in", "au"]) {
      expect(founders.markets[market]?.features.usageCounts).toBe(true);
      expect(controlPlane.markets[market]?.features.usageCounts).toBe(false);
    }
  });

  it("gives the founders a code machine at internal, and lets a row turn it or the counts off, and only the counts on, with their notice (HX30, J5, KB4)", () => {
    for (const market of ["us", "in", "au"]) {
      expect(founders.markets[market]?.features.codeExecution).toBe(true);
      expect(controlPlane.markets[market]?.features.codeExecution).toBe(false);
      expect(atBeta.markets[market]?.features.codeExecution).toBe(false);
    }
    const rows = (entries: Readonly<Record<string, JsonValue>>) =>
      buildEffectiveControlPlane({
        file: controlPlane,
        declarations,
        layers: [
          {
            source: "db",
            entries: Object.entries(entries).map(([path, value]) => ({
              path,
              value,
            })),
          },
        ],
      });
    // The usage counts left this list once the notice before counting testers shipped (KB4): a
    // row turns them on at beta only with the notice written, as `usage-notice.test.ts` and the
    // ctl's beta test show. A code machine stays the file's alone.
    const counted = rows({
      "markets.us.status": "beta",
      "markets.us.features.usageCounts": true,
    });
    expect(counted.plane.copy.beta.usageNotice).toBeTruthy();
    expect(counted.plane.markets.us?.features.usageCounts).toBe(true);
    // The code machine stays file-only at beta, whatever a row says.
    const codeOn = rows({
      "markets.us.status": "beta",
      "markets.us.features.codeExecution": true,
    });
    expect(codeOn.rejected.flatMap(({ paths }) => paths)).toContain(
      "markets.us.features.codeExecution"
    );
    expect(codeOn.plane.markets.us?.features.codeExecution).toBe(false);
    for (const feature of ["codeExecution", "usageCounts"]) {
      const off = rows({
        "markets.us.status": "internal",
        [`markets.us.features.${feature}`]: false,
      });
      expect(off.rejected).toEqual([]);
      expect(off.plane.markets.us?.features[feature]).toBe(false);
    }
  });

  it("turns the sentinel hand-over on for the founders and keeps the early bubble off, and both off in the file (BOB10, BOB12, BOV9, EON1)", () => {
    for (const market of ["us", "in", "au"]) {
      expect(founders.markets[market]?.features.chatSentinelHandOver).toBe(
        true
      );
      expect(founders.markets[market]?.features.chatFirstBubbleEarly).toBe(
        false
      );
      for (const feature of ["chatSentinelHandOver", "chatFirstBubbleEarly"]) {
        expect(controlPlane.markets[market]?.features[feature]).toBe(false);
      }
    }
  });

  it("queues page reads for the guard's slots for the founders once the bench read it, and nowhere a market opens (BOD10, R4, G7G1)", () => {
    for (const market of ["us", "in", "au"]) {
      expect(founders.markets[market]?.features.screenQueue).toBe(true);
      expect(controlPlane.markets[market]?.features.screenQueue).toBe(false);
      expect(atBeta.markets[market]?.features.screenQueue).toBe(false);
    }
  });

  it("never turns on real money", () => {
    const features = founders.markets.us?.features ?? {};
    expect(features.paymentRails).toBe(false);
    expect(features.bookingFromBalance).toBe(false);
  });

  // The money last mile opens the person's own app or hands them a copy, and needs no key, so it
  // is on for them (EON3).
  it("turns the money last mile on for the founders, and nowhere a market opens (EON3)", () => {
    for (const market of ["us", "in", "au"]) {
      expect(founders.markets[market]?.features.moneyLastMile).toBe(true);
      expect(atBeta.markets[market]?.features.moneyLastMile).toBe(false);
    }
  });
});

describe("a founder's day at internal is sized for testing (decision SC7)", () => {
  // $30 a day since 2026-11-21 (decision LL10; $10 by the founders' ruling N11 of 2026-11-10),
  // which a chain's errand budget asks within above $2.
  it.each(["us", "in", "au"])("raises the ceiling to $30 in %s", (market) => {
    expect(founders.markets[market]?.spend?.ceilingMicros).toBe(30_000_000);
  });

  // $0.60 since N11 (decision SS6); it was $0.25, which could not pay for one research job.
  it("keeps India's beta ceiling at beta, and every market's own above internal", () => {
    expect(atBeta.markets.in?.spend?.ceilingMicros).toBe(600_000);
    expect(atBeta.markets.us?.spend?.ceilingMicros).toBe(1_000_000);
  });

  it("leaves a spend a row set as it was set", () => {
    const lowered = planeWith({
      "markets.in.status": "internal",
      "markets.in.spend.ceilingMicros": 100_000,
    });
    expect(lowered.markets.in?.spend?.ceilingMicros).toBe(100_000);
  });

  it.each(["us", "in", "au"])(
    "applies the founders' own ceiling that a row lowered with ctl, in %s (TC1, H0)",
    (market) => {
      const lowered = buildEffectiveControlPlane({
        file: controlPlane,
        declarations,
        layers: [
          {
            source: "db",
            entries: ["us", "in", "au"].flatMap((id) => [
              { path: `markets.${id}.status`, value: "internal" },
              {
                path: `markets.${id}.spend.internalCeilingMicros`,
                value: 3_000_000,
              },
            ]),
          },
        ],
      });
      expect(lowered.rejected).toEqual([]);
      // The ceiling the meter and the alert both read: $3, not the market's public one.
      expect(lowered.plane.markets[market]?.spend?.ceilingMicros).toBe(
        3_000_000
      );
    }
  );

  it("never lets a row raise the founders' ceiling: only a deploy can", () => {
    const effective = buildEffectiveControlPlane({
      file: controlPlane,
      declarations,
      layers: [
        {
          source: "db",
          entries: [
            {
              path: "markets.in.spend.internalCeilingMicros",
              value: 50_000_000,
            },
          ],
        },
      ],
    });
    expect(effective.rejected.flatMap(({ paths }) => paths)).toContain(
      "markets.in.spend.internalCeilingMicros"
    );
  });
});

// Replaced (esc, EX7): EI1's exception to FD1 kept escalation off for the founders too, until a
// redesign on positive proof passed its own checks. The redesign on provable silence takes it off
// FD1's list: on for the founders at `internal` in every market, off in the file and at beta, and a
// database row still never turns it on anywhere.
describe("an errand's escalation, on for the founders at internal only (esc, EX7)", () => {
  it("is off in the file and at beta, and on for the founders at internal, in every market", () => {
    for (const plane of [controlPlane, atBeta]) {
      for (const [id, market] of Object.entries(plane.markets)) {
        expect(
          [id, market.features.errandEscalation],
          `${id} at ${market.status}`
        ).toEqual([id, false]);
      }
    }
    for (const id of ["us", "in", "au"]) {
      const market = founders.markets[id];
      expect(market?.status).toBe("internal");
      expect([id, market?.features.errandEscalation]).toEqual([id, true]);
    }
  });

  it("is never turned on by a row: only a reviewed deploy turns it on outside internal", () => {
    const effective = buildEffectiveControlPlane({
      file: controlPlane,
      declarations,
      layers: [
        {
          source: "db",
          entries: [
            { path: "markets.au.status", value: "beta" },
            { path: "markets.au.features.errandEscalation", value: true },
          ],
        },
      ],
    });
    expect(effective.rejected.flatMap(({ paths }) => paths)).toContain(
      "markets.au.features.errandEscalation"
    );
    expect(effective.plane.markets.au?.status).toBe("beta");
    expect(effective.plane.markets.au?.features.errandEscalation).toBe(false);
  });
});
