/**
 * The sound round's verifier, check 6 (SNY): `/trust` says that made sound and music stay at the
 * audio vendor until we clear them by hand, wherever a market makes them. On the real config, the
 * real declarations and the real component. In the file alone every market is on the waitlist, so
 * no one is made sound and the row is not there; a market raised to `internal`, as the founders'
 * own bot runs one, gets the founders' overlay, which turns sound on, and the page shows the row
 * among that market's differences, in the words a person reads.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { publicPages } from "@config/public-pages";
import { publicStatement } from "@core/compliance/public-record";
import { buildAdapterCatalog } from "@core/control-plane/decide";
import { buildEffectiveControlPlane } from "@core/control-plane/overrides";
import type { JsonValue } from "@core/control-plane/types";
import { TrustStatement } from "@web/components/trust/statement";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const declarations = adapterRegistry.map((definition) => definition.handling);
const catalog = buildAdapterCatalog(adapterRegistry);

function statementWith(overrides: Readonly<Record<string, JsonValue>>) {
  const effective = buildEffectiveControlPlane({
    file: controlPlane,
    declarations,
    layers: [
      {
        source: "env",
        entries: Object.entries(overrides).map(([path, value]) => ({
          path,
          value,
        })),
      },
    ],
  });
  expect(effective.rejected).toEqual([]);
  return publicStatement({
    plane: effective.plane,
    policyVersion: effective.version,
    catalog,
    now: Date.parse("2026-11-18T12:00:00Z"),
    production: true,
    envFor: (adapter) =>
      Object.fromEntries(adapter.requiredEnv.map((name) => [name, "a-key"])),
  });
}

function words(overrides: Readonly<Record<string, JsonValue>>) {
  return renderToStaticMarkup(
    <TrustStatement statement={statementWith(overrides)} />
  )
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll(/\s+/gu, " ");
}

const kept = "kept by our audio vendor until we clear them by hand";

describe("the made-audio row on /trust (SNY, check 6)", () => {
  it("is absent while no market makes sound", () => {
    const statement = statementWith({});
    const rows = [
      ...statement.retention.schedule,
      ...statement.retention.differences.flatMap((entry) => entry.rows),
    ];
    expect(rows.some((row) => row.class === "made_audio_at_vendor")).toBe(
      false
    );
    expect(words({})).not.toContain(kept);
  });

  it("is shown, by hand, for a market at internal, where the founders' overlay turns sound on", () => {
    const statement = statementWith({ "markets.au.status": "internal" });
    const au = statement.retention.differences.find(
      (entry) => entry.market === "au"
    );
    expect(au?.rows).toContainEqual(
      expect.objectContaining({
        class: "made_audio_at_vendor",
        enforcedBy: "by_hand",
        onErasure: "kept_to_its_end",
      })
    );
    const page = words({ "markets.au.status": "internal" });
    expect(page).toContain(kept);
    expect(page).toContain(publicPages.enforcementWords.by_hand);
    expect(page).toContain(publicPages.ports.sound.sees);
  });

  it("is gone again when the founders turn sound, cleaning and narration off for that market", () => {
    const statement = statementWith({
      "markets.au.status": "internal",
      "markets.au.features.soundMaking": false,
      "markets.au.features.audioCleanup": false,
      "markets.au.features.narration": false,
    });
    const rows = statement.retention.differences.flatMap((entry) => entry.rows);
    expect(rows.some((row) => row.class === "made_audio_at_vendor")).toBe(
      false
    );
  });
});
