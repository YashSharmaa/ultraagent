/**
 * A made-up app catalogue snapshot for tests: read by the snapshot's own code (`buildCatalogue`,
 * then `catalogueFileTexts`) from the made-up toolkits and tools the fake service serves
 * (`fake-composio-tools.ts`), for every app the settings list, with the settings' own barred list
 * applied. The repository ships the snapshot empty, so a test that needs apps and actions is given
 * this one in its place:
 *
 *   vi.mock("@adapters/apps/composio/catalogue/index.json", async () =>
 *     (await import("@tests/helpers/made-up-catalogue")).madeUpIndexModule()
 *   );
 *   vi.mock("@adapters/apps/composio/catalogue/files", async () =>
 *     (await import("@tests/helpers/made-up-catalogue")).madeUpFilesModule()
 *   );
 *
 * It never imports the stored snapshot, so it can stand in for it.
 */
import {
  buildCatalogue,
  catalogueAppFileSchema,
  catalogueFileTexts,
  catalogueIndexSchema,
} from "@adapters/apps/composio/snapshot";
import type {
  Catalogue,
  CatalogueAppFile,
  CatalogueIndex,
} from "@adapters/apps/composio/snapshot";
import { ComposioWire } from "@adapters/apps/composio/wire";
import { vi } from "vitest";
import type * as Settings from "@config/settings";
import { FakeComposio } from "./fake-composio";

/** The day the made-up snapshot says it was read. */
const madeUpReadOn = "2026-01-01";

/**
 * Every app the snapshot holds, in the settings' order, as `pnpm apps:catalogue` lists them, from
 * the settings as they ship, whatever a test's own mock of them says.
 */
async function shippedLists() {
  const { appCatalogue } =
    await vi.importActual<typeof Settings>("@config/settings");
  return {
    apps: [
      ...appCatalogue.offered.map((app) => ({ app })),
      ...appCatalogue.offeredAtInternal.map((app) => ({ app })),
      ...Object.entries(appCatalogue.ownAppsAtInternal).map(([app, ours]) => ({
        app,
        ours,
      })),
    ],
    never: appCatalogue.never,
    barred: appCatalogue.barredActions,
    pageAnswerBytes: appCatalogue.pageAnswerBytes,
  };
}

let reading: Promise<Catalogue> | undefined;

/** The made-up snapshot, whole, read once per test file. */
export function madeUpCatalogue(): Promise<Catalogue> {
  reading ??= (async () => {
    const lists = await shippedLists();
    const key = ["cmp", "test", "x".repeat(16)].join("_");
    const fake = new FakeComposio({ main: key });
    return buildCatalogue(
      new ComposioWire(key, fake.fetch, lists.pageAnswerBytes),
      {
        apps: lists.apps,
        never: lists.never,
        barred: lists.barred,
        readOn: madeUpReadOn,
      },
      new AbortController().signal
    );
  })();
  return reading;
}

/** The made-up snapshot as the files it is kept in: its index and each app's own file. */
export async function madeUpSnapshot(): Promise<{
  readonly index: CatalogueIndex;
  readonly apps: ReadonlyMap<string, CatalogueAppFile>;
}> {
  const files = catalogueFileTexts(await madeUpCatalogue());
  const parsed = (path: string) => {
    const file = files.find((one) => one.path === path);
    if (file === undefined) throw new Error(`No ${path} was written.`);
    const value: unknown = JSON.parse(file.text);
    return value;
  };
  const index = catalogueIndexSchema.parse(parsed("catalogue/index.json"));
  return {
    index,
    apps: new Map(
      index.toolkits.map((entry) => [
        entry.app,
        catalogueAppFileSchema.parse(parsed(`catalogue/${entry.app}.json`)),
      ])
    ),
  };
}

/** What `catalogue/index.json` holds, as a module, for `vi.mock`. */
export async function madeUpIndexModule() {
  return { default: (await madeUpSnapshot()).index };
}

/** What `catalogue/files.ts` exports, as a module, for `vi.mock`: one loader per app. */
export async function madeUpFilesModule() {
  const { apps } = await madeUpSnapshot();
  return {
    catalogueAppFiles: Object.fromEntries(
      [...apps].map(([app, file]) => [
        app,
        () => Promise.resolve({ default: file }),
      ])
    ),
  };
}
