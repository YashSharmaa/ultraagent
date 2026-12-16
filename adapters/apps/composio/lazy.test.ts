/**
 * The snapshot's size kept out of start-up (DCAT2): making the adapter, listing apps and reading an
 * app's key fields load no app's actions; an app's own file is read the first time its actions are
 * needed, once, and only that app's; a read that failed is tried again rather than kept. The
 * repository ships the snapshot empty, so this runs on a made-up one with every listed app.
 */
import { describe, expect, it, vi } from "vitest";
import { strictAppCallPolicy } from "@core/ports/apps";

const loads = vi.hoisted(() => ({
  count: new Map<string, number>(),
  fail: new Set<string>(),
}));

vi.mock("./catalogue/index.json", async () =>
  (await import("@tests/helpers/made-up-catalogue")).madeUpIndexModule()
);
vi.mock("./catalogue/files", async () => {
  const madeUp = await (
    await import("@tests/helpers/made-up-catalogue")
  ).madeUpFilesModule();
  return {
    catalogueAppFiles: Object.fromEntries(
      Object.entries(madeUp.catalogueAppFiles).map(([app, load]) => [
        app,
        () => {
          loads.count.set(app, (loads.count.get(app) ?? 0) + 1);
          if (loads.fail.has(app)) {
            loads.fail.delete(app);
            return Promise.reject(new Error("could not read"));
          }
          return load();
        },
      ])
    ),
  };
});

const { composioAppsDefinition } = await import("./definition");

const key = ["cmp", "test", "x".repeat(16)].join("_");
const ctl = {
  market: "us",
  signal: new AbortController().signal,
  policy: strictAppCallPolicy,
};

function made() {
  return composioAppsDefinition.create({
    env: { COMPOSIO_API_KEY: key },
    fetch: () => Promise.reject(new Error("no call in this test")),
    now: () => Date.parse("2026-11-21T03:00:00.000Z"),
    routeFor: () => ({ model: "none" }),
  });
}

describe("loading the catalogue", () => {
  it("reads no app's actions to start, list or name key fields, and one app's file once when first needed", async () => {
    loads.count.clear();
    const port = made();
    const apps = await port.listApps(ctl);
    expect(apps.length).toBeGreaterThan(14);
    expect(await port.keyFields({ app: "freshdesk" }, ctl)).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "subdomain" })])
    );
    expect([...loads.count.keys()]).toEqual([]);

    const first = await port.actionsOf({ app: "zendesk" }, ctl);
    const again = await port.actionsOf({ app: "zendesk" }, ctl);
    expect(first.length).toBeGreaterThan(0);
    expect(again).toEqual(first);
    expect([...loads.count]).toEqual([["zendesk", 1]]);
  });

  it("tries a failed read again instead of keeping the failure", async () => {
    loads.count.clear();
    loads.fail.add("asana");
    const port = made();
    await expect(port.actionsOf({ app: "asana" }, ctl)).rejects.toThrow(
      "could not read"
    );
    expect(
      (await port.actionsOf({ app: "asana" }, ctl)).length
    ).toBeGreaterThan(0);
    expect(loads.count.get("asana")).toBe(2);
  });

  it("refuses an app that is not in the snapshot without reading anything", async () => {
    loads.count.clear();
    await expect(made().actionsOf({ app: "shopify" }, ctl)).rejects.toThrow(
      "not on the list"
    );
    expect([...loads.count.keys()]).toEqual([]);
  });
});
