/**
 * The doctor's region check says what is true (decisions RBB3, RBB4): a host no metadata service
 * places is named as not established beside what the cell claims, which stops nothing while every
 * market stands at `internal` or below (the founders' own bot) and stops above it unless the host's
 * place is attested; and a backup target must declare a country every serving market allows.
 */
import controlPlane from "@config/control-plane";
import { controlPlaneSchema } from "@core/control-plane/types";
import type { ControlPlane, MarketStatus } from "@core/control-plane/types";
import { describe, expect, it } from "vitest";
import {
  hostPlaceAttestation,
  regionItems,
} from "../../scripts/ctl/observability-checks";

const now = Date.parse("2026-11-18T06:00:00Z");

/** The file's plane with the US market at a status, as the founders' deployment sets it. */
function planeAt(status: MarketStatus, change: Partial<ControlPlane> = {}) {
  const us = controlPlane.markets.us;
  if (!us) throw new Error("the plane has no US market");
  return {
    ...controlPlane,
    markets: { ...controlPlane.markets, us: { ...us, status } },
    ...change,
  } satisfies ControlPlane;
}

function attested(value: string, at: string): Partial<ControlPlane> {
  return {
    attestations: {
      ...controlPlane.attestations,
      [hostPlaceAttestation]: {
        checked: "Where this host's disks are, from its provider's own page",
        value,
        by: "A founder",
        at,
      },
    },
  };
}

/** Every way a host that is not a droplet answers the metadata address. */
const offDroplet: readonly [string, typeof fetch][] = [
  ["nothing listens", () => Promise.reject(new TypeError("fetch failed"))],
  [
    "another provider says no",
    () => Promise.resolve(new Response("", { status: 404 })),
  ],
  [
    "another provider answers in its own words",
    () => Promise.resolve(new Response("<html>ewr</html>", { status: 200 })),
  ],
];

const nothingListens: typeof fetch = () =>
  Promise.reject(new TypeError("fetch failed"));

const droplet =
  (region: string): typeof fetch =>
  () =>
    Promise.resolve(new Response(region, { status: 200 }));

describe("a host no metadata service places", () => {
  it.each(offDroplet)(
    "is named plainly, and never stops a live bot at internal (%s)",
    async (_, fetchImpl) => {
      const runs = await Promise.all(
        (["internal", "waitlist", "off"] as const).map((status) =>
          regionItems({ plane: planeAt(status), fetch: fetchImpl, now })
        )
      );
      for (const items of runs) {
        expect(items).toHaveLength(1);
        expect(items[0]?.stops).toBe(false);
        expect(items[0]?.detail).toContain(
          "This cell says its data rests in US; this host's place is not established"
        );
      }
    }
  );

  it("never stops the file's own plane either, whatever the host answers", async () => {
    const runs = await Promise.all(
      offDroplet.map(([, fetchImpl]) =>
        regionItems({ plane: controlPlane, fetch: fetchImpl, now })
      )
    );
    expect(runs.flat().some((item) => item.stops)).toBe(false);
    expect(runs.flat()).toHaveLength(offDroplet.length);
  });

  it.each(offDroplet)(
    "stops above internal with no attestation of the host's place (%s)",
    async (_, fetchImpl) => {
      const runs = await Promise.all(
        (["beta", "live"] as const).map((status) =>
          regionItems({ plane: planeAt(status), fetch: fetchImpl, now })
        )
      );
      for (const items of runs) {
        expect(items).toHaveLength(1);
        expect(items[0]?.stops).toBe(true);
        expect(items[0]?.detail).toContain(`attestations["host-place"]`);
      }
    }
  );

  it("passes above internal on a dated attestation that names the cell's own place", async () => {
    const plane = planeAt("beta", attested("US", "2026-11-10"));
    const runs = await Promise.all(
      offDroplet.map(([, fetchImpl]) =>
        regionItems({ plane, fetch: fetchImpl, now })
      )
    );
    expect(runs).toEqual(offDroplet.map(() => []));
  });

  it("does not take a lapsed, future-dated or other place's attestation", async () => {
    const cases = [
      ["US", "2026-07-01", "older than 90 days"],
      ["US", "2026-12-01", "in the future"],
      [
        "country:IN",
        "2026-11-10",
        "attested on 2026-11-10 that it is in country:IN",
      ],
    ] as const;
    const runs = await Promise.all(
      cases.flatMap(([value, at, said]) =>
        (["beta", "internal"] as const).map(async (status) => ({
          status,
          said,
          items: await regionItems({
            plane: planeAt(status, attested(value, at)),
            fetch: nothingListens,
            now,
          }),
        }))
      )
    );
    for (const { status, said, items } of runs) {
      expect(items[0]?.stops).toBe(status === "beta");
      expect(items[0]?.detail).toContain(said);
    }
  });

  it("leaves what the cell says alone", async () => {
    const plane = planeAt("internal");
    await regionItems({ plane, fetch: nothingListens, now });
    expect(plane.cell).toEqual(controlPlane.cell);
  });

  // PT3: the founders' run states its own host (`localOverrides`), which the public record says in
  // place of the cell's place, so the doctor's line names it too. Words alone: what stops is as it was.
  it("names the run's own host where the run states one, and stops nothing it did not", async () => {
    const own = { host: { kind: "own_machine", country: "IN" } } as const;
    const runs = await Promise.all(
      (["internal", "beta"] as const).map((status) =>
        regionItems({ plane: planeAt(status, own), fetch: nothingListens, now })
      )
    );
    expect(runs.map((items) => items.map((item) => item.stops))).toEqual([
      [false],
      [true],
    ]);
    for (const items of runs) {
      expect(items[0]?.detail).toContain(
        "This cell says its data rests in US; this host's place is not established"
      );
      expect(items[0]?.detail).toContain(
        "This run states its own host (`host`): a founder's own computer, in IN, which the public record says in place of the cell's place."
      );
    }
    const cellRun = await regionItems({
      plane: planeAt("internal"),
      fetch: nothingListens,
      now,
    });
    expect(cellRun[0]?.detail).not.toContain("This run states its own host");
  });
});

describe("a droplet the metadata service places", () => {
  it("passes in the cell's own country and stops elsewhere, at every status", async () => {
    const runs = await Promise.all(
      (["internal", "beta"] as const).map(async (status) => {
        const plane = planeAt(status);
        return {
          right: await regionItems({ plane, fetch: droplet("nyc3"), now }),
          wrong: await regionItems({ plane, fetch: droplet("blr1"), now }),
        };
      })
    );
    for (const { right, wrong } of runs) {
      expect(right).toEqual([]);
      expect(wrong[0]?.stops).toBe(true);
      expect(wrong[0]?.detail).toContain("this droplet is in blr1 (IN)");
    }
  });
});

describe("a backup target's place", () => {
  const onDroplet = droplet("nyc3");

  it("stops with no declared country, or a bloc for one, at every status", async () => {
    const runs = await Promise.all(
      (["internal", "beta"] as const).flatMap((status) =>
        ([undefined, "EU", "GLOBAL", "EEA+CH"] as const).map((atRest) =>
          regionItems({
            plane: planeAt(status),
            fetch: onDroplet,
            now,
            backups: [{ id: "sftp", atRest }],
          })
        )
      )
    );
    expect(runs).toHaveLength(8);
    for (const items of runs) {
      expect(items).toHaveLength(1);
      expect(items[0]?.stops).toBe(true);
      expect(items[0]?.detail).toContain(
        'Backup target "sftp" declares no country'
      );
    }
  });

  it("never takes a made-up place as a country: the cell's line is refused before the doctor runs (RBV)", () => {
    const parsed = controlPlaneSchema.shape.cell.safeParse({
      ...controlPlane.cell,
      backups: [{ id: "sftp", atRest: "somewhere" }],
    });
    expect(parsed.success).toBe(false);
    expect(
      controlPlaneSchema.shape.cell.safeParse({
        ...controlPlane.cell,
        backups: [{ id: "sftp" }],
      }).success
    ).toBe(true);
  });

  it("stops where a serving market does not allow its country at rest", async () => {
    const items = await regionItems({
      plane: planeAt("internal"),
      fetch: onDroplet,
      now,
      backups: [{ id: "sftp", atRest: "country:AU" }],
    });
    expect(items.map((item) => [item.market, item.stops])).toEqual([
      ["us", true],
    ]);
    expect(items[0]?.detail).toContain("keeps copies in country:AU");
  });

  it("passes a declared country every serving market allows", async () => {
    const runs = await Promise.all(
      (["US", "country:US"] as const).map((atRest) =>
        regionItems({
          plane: planeAt("internal"),
          fetch: onDroplet,
          now,
          backups: [{ id: "sftp", atRest }],
        })
      )
    );
    expect(runs).toEqual([[], []]);
  });

  it("adds nothing where no backup target is declared", async () => {
    expect(
      await regionItems({ plane: planeAt("beta"), fetch: onDroplet, now })
    ).toEqual([]);
  });
});

describe("7 December's stop, kept as a guard (RBB3, CBA6)", () => {
  it("still stops a market raised to internal by a row alone, with no widening beside it", async () => {
    const gh = controlPlane.markets.gh;
    if (!gh) throw new Error("the plane has no gh market");
    const items = await regionItems({
      plane: {
        ...controlPlane,
        markets: { ...controlPlane.markets, gh: { ...gh, status: "internal" } },
      },
      fetch: nothingListens,
      now,
      backups: [{ id: "backup-machine", atRest: "country:IN" }],
    });
    expect(
      items.filter((item) => item.stops).map((item) => item.market)
    ).toEqual(["gh"]);
  });
});
