/**
 * Which catalogue apps a person may be offered (CMB10, with the plan's deny-by-default list), and
 * the opaque id the connection service knows them by (plan 1.3). Pure functions, the real
 * settings file.
 */
import { describe, expect, it } from "vitest";
import { appCatalogue, appConnections } from "@config/settings";
import type { AppEntry } from "@core/ports/apps";
import { appOwnerRefPattern } from "@core/ports/apps";
import { appsOfferedHere } from "@agent/lib/apps/connection/offer";
import { appOwnerRefOf } from "@agent/lib/apps/connection/owner";
import { storedIndex } from "@adapters/apps/composio/stored";
import type { CatalogueIndex } from "@adapters/apps/composio/snapshot";
import { madeUpSnapshot } from "@tests/helpers/made-up-catalogue";

const noneAtInternal: readonly string[] = [];

/** The internal list as the settings ship it. */
const wider = new Set<string>(appCatalogue.offeredAtInternal);
const everyInternal = [...wider].toSorted();

const rules = {
  offered: ["airtable", "jira"],
  offeredAtInternal: noneAtInternal,
  ownAppsWhileUnavailableAt: appConnections.ownAppsWhileUnavailableAt,
  neverOffered: appConnections.neverOffered,
};

function entry(app: string, ours?: string): AppEntry {
  const made: AppEntry = { app, name: app, connect: ["key"] };
  return ours === undefined ? made : { ...made, ours };
}

const offered = (input: {
  readonly catalogue: readonly AppEntry[];
  readonly status: string;
  readonly ours?: readonly string[];
  readonly listed?: readonly string[];
}) =>
  appsOfferedHere({
    catalogue: input.catalogue,
    rules: { ...rules, offered: input.listed ?? rules.offered },
    status: input.status,
    ownConnectable: (provider) => (input.ours ?? []).includes(provider),
    ways: { keyPage: true, sharedApps: input.status === "internal" },
  }).map((one) => one.app);

describe("which catalogue apps are offered", () => {
  it("offers a listed app at every status, and an unlisted one at none", () => {
    for (const status of ["internal", "beta", "live"]) {
      expect(
        offered({ catalogue: [entry("airtable"), entry("asana")], status })
      ).toEqual(["airtable"]);
    }
  });

  it("offers an app we have our own adapter for only at internal, and only while ours is unavailable", () => {
    const catalogue = [
      entry("hubspot", "hubspot"),
      entry("salesforce", "salesforce"),
    ];
    expect(offered({ catalogue, status: "internal" })).toEqual([
      "hubspot",
      "salesforce",
    ]);
    expect(
      offered({ catalogue, status: "internal", ours: ["hubspot"] })
    ).toEqual(["salesforce"]);
    for (const status of ["beta", "live", "waitlist"]) {
      expect(offered({ catalogue, status })).toEqual([]);
    }
    // Being on the reviewed list does not bring one in where ours is available.
    expect(
      offered({
        catalogue,
        status: "live",
        listed: ["hubspot"],
        ours: ["hubspot"],
      })
    ).toEqual([]);
  });

  it("never offers a Google app, whatever lists it and at any status", () => {
    const google = appConnections.neverOffered.map((app) => entry(app));
    const googleAsOurs = appConnections.neverOffered.map((app) =>
      entry(app, "google")
    );
    for (const status of ["internal", "beta", "live"]) {
      expect(
        offered({
          catalogue: [...google, ...googleAsOurs],
          status,
          listed: appConnections.neverOffered,
        })
      ).toEqual([]);
    }
    for (const app of [
      "gmail",
      "googlecalendar",
      "googledrive",
      "googledocs",
      "googlesheets",
      "googleslides",
      "googletasks",
      "googlesuper",
    ]) {
      expect(appConnections.neverOffered).toContain(app);
    }
  });

  it("has no app on the reviewed list that is also never offered", () => {
    const never = new Set<string>(appConnections.neverOffered);
    const listed: readonly string[] = [
      ...appCatalogue.offered,
      ...appCatalogue.offeredAtInternal,
    ];
    expect(listed.filter((app) => never.has(app))).toEqual([]);
    expect(
      listed.filter(
        (app) =>
          app.startsWith("google") ||
          app.startsWith("youtube") ||
          app === "gmail" ||
          app === "stripe"
      )
    ).toEqual([]);
  });

  // DCAT1: the wider list is the founders' own testing alone.
  it("offers an app on the internal list at internal only", () => {
    const catalogue = [entry("airtable"), entry("asana"), entry("zendesk")];
    const at = (status: string) =>
      appsOfferedHere({
        catalogue,
        rules: { ...rules, offeredAtInternal: ["asana", "zendesk"] },
        status,
        ownConnectable: () => false,
        ways: { keyPage: true, sharedApps: true },
      }).map((one) => one.app);
    expect(at("internal")).toEqual(["airtable", "asana", "zendesk"]);
    for (const status of ["beta", "live", "waitlist", "unknown"]) {
      expect(at(status)).toEqual(["airtable"]);
    }
  });

  /**
   * The internal list as one snapshot's index offers it: at internal behind our own TLS and behind
   * a vendor's tunnel, and above internal.
   */
  function internalListOffered(index: CatalogueIndex) {
    const catalogue = index.toolkits.map((toolkit): AppEntry =>
      toolkit.ours === undefined
        ? { app: toolkit.app, name: toolkit.name, connect: toolkit.connect }
        : {
            app: toolkit.app,
            name: toolkit.name,
            connect: toolkit.connect,
            ours: toolkit.ours,
          }
    );
    const real = {
      offered: appCatalogue.offered,
      offeredAtInternal: appCatalogue.offeredAtInternal,
      ownAppsWhileUnavailableAt: appConnections.ownAppsWhileUnavailableAt,
      neverOffered: appConnections.neverOffered,
    };
    const offeredAt = (status: string, keyPage: boolean) =>
      appsOfferedHere({
        catalogue,
        rules: real,
        status,
        ownConnectable: () => true,
        ways: { keyPage, sharedApps: status === "internal" },
      })
        .map((one) => one.app)
        .filter((app) => wider.has(app));
    return {
      // Behind our own TLS every one of them; behind a vendor's tunnel every one too, a key-only
      // app with its key first (app-find says it cannot be connected there).
      atInternal: [true, false].map((keyPage) =>
        offeredAt("internal", keyPage).toSorted()
      ),
      above: ["beta", "live", "waitlist"].flatMap((status) =>
        offeredAt(status, true)
      ),
    };
  }

  // The repository ships the snapshot empty: a made-up one of every listed app, and the shipped
  // one as well once an operator has read it with `pnpm apps:catalogue`.
  it("offers every app on the real internal list, from a made-up snapshot, at internal and none above it", async () => {
    const { atInternal, above } = internalListOffered(
      (await madeUpSnapshot()).index
    );
    expect(atInternal).toEqual([everyInternal, everyInternal]);
    expect(above).toEqual([]);
  });

  it.runIf(storedIndex().toolkits.length > 0)(
    "offers every app on the real internal list, from the shipped snapshot, at internal and none above it",
    () => {
      const { atInternal, above } = internalListOffered(storedIndex());
      expect(atInternal).toEqual([everyInternal, everyInternal]);
      expect(above).toEqual([]);
    }
  );

  it("offers nothing an entry gives no way to connect", () => {
    expect(
      offered({
        catalogue: [{ app: "airtable", name: "Airtable", connect: [] }],
        status: "internal",
      })
    ).toEqual([]);
  });
});

// CMX5: behind a vendor's tunnel our key page cannot open (IV3), so a key-first app that also
// signs in at its vendor is connected that way, and only where the shared one-tap app may be used.
describe("how an offered app connects here", () => {
  const airtable: AppEntry = {
    app: "airtable",
    name: "Airtable",
    connect: ["key", "oauth-managed"],
  };
  const pipedrive: AppEntry = {
    app: "pipedrive",
    name: "Pipedrive",
    connect: ["key"],
  };
  const ways = (status: string, keyPage: boolean) =>
    appsOfferedHere({
      catalogue: [airtable, pipedrive],
      rules: { ...rules, offered: ["airtable", "pipedrive"] },
      status,
      ownConnectable: () => false,
      ways: { keyPage, sharedApps: status === "internal" },
    }).map((one) => [one.app, one.connect]);

  // The round-2 diagnosis's y4 fold-in (SXSF-12): a sign-in at the vendor before a key, also where
  // our key page opens, as it does on the single host: every app with both ways had been
  // offered by key there, and the acceptance run's 35 got Notion's "API Key" field.
  it("puts a sign-in at the vendor first wherever it can be used, and leaves a key-only app's key where nothing else can", () => {
    expect(ways("internal", false)).toEqual([
      ["airtable", ["oauth-managed", "key"]],
      ["pipedrive", ["key"]],
    ]);
    expect(ways("internal", true)).toEqual([
      ["airtable", ["oauth-managed", "key"]],
      ["pipedrive", ["key"]],
    ]);
  });

  it("never offers the shared one-tap app where calls need the proof", () => {
    for (const keyPage of [true, false]) {
      expect(ways("beta", keyPage)).toEqual([
        ["airtable", ["key"]],
        ["pipedrive", ["key"]],
      ]);
    }
    expect(
      appsOfferedHere({
        catalogue: [{ app: "jira", name: "Jira", connect: ["oauth-managed"] }],
        rules,
        status: "beta",
        ownConnectable: () => false,
        ways: { keyPage: false, sharedApps: false },
      })
    ).toEqual([]);
  });
});

describe("the owner id the service sees", () => {
  it("is stable, opaque and of the port's shape, and differs between people", () => {
    const one = appOwnerRefOf("user-1");
    expect(appOwnerRefOf("user-1")).toBe(one);
    expect(one).toMatch(appOwnerRefPattern);
    expect(one).not.toContain("user-1");
    expect(appOwnerRefOf("user-2")).not.toBe(one);
  });
});
