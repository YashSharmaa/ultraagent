import {
  buildCatalogue,
  catalogueFileTexts,
  mergedCatalogue,
} from "@adapters/apps/composio/snapshot";
import type { Catalogue } from "@adapters/apps/composio/snapshot";
import { storedCatalogue } from "@adapters/apps/composio/stored";
import { ComposioWire } from "@adapters/apps/composio/wire";
import { appCatalogue } from "@config/settings";

/** Every app the snapshot holds, in the settings' order: offered, at `internal`, then ours. */
function listedApps(): readonly {
  readonly app: string;
  readonly ours?: string | undefined;
}[] {
  return [
    ...appCatalogue.offered.map((app) => ({ app })),
    ...appCatalogue.offeredAtInternal.map((app) => ({ app })),
    ...Object.entries(appCatalogue.ownAppsAtInternal).map(([app, ours]) => ({
      app,
      ours,
    })),
  ];
}

/**
 * The apps catalogue's snapshot, for `pnpm apps:catalogue` (the apps plan 3.2; DCAT2): every app
 * on `offered`, `offeredAtInternal` and `ownAppsAtInternal`, never one on `never`, read from the
 * service and checked against the snapshot's schema, with every slug on `barredActions` withheld
 * (DCAT3). `only` reads just those apps again and keeps every other app as the kept snapshot has
 * it. Reads only; it names no person, and nothing of anyone's goes in. It returns the files the
 * snapshot is kept in, by path under the adapter's folder, for the script to write.
 */
export async function refreshAppCatalogue(options: {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly readOn: string;
  readonly signal: AbortSignal;
  readonly only?: readonly string[] | undefined;
}): Promise<{
  readonly catalogue: Catalogue;
  readonly files: readonly { readonly path: string; readonly text: string }[];
}> {
  const listed = listedApps();
  const fresh = await buildCatalogue(
    // One page of tools with their schemas may be large: the refresh's own cap (RLY10).
    new ComposioWire(
      options.apiKey,
      options.fetch,
      appCatalogue.pageAnswerBytes
    ),
    {
      apps: listed.filter(
        (entry) =>
          options.only === undefined || options.only.includes(entry.app)
      ),
      never: appCatalogue.never,
      barred: appCatalogue.barredActions,
      readOn: options.readOn,
    },
    options.signal
  );
  const catalogue =
    options.only === undefined
      ? fresh
      : mergedCatalogue({
          kept: await storedCatalogue(),
          fresh,
          listed: listed.map((entry) => entry.app),
          barred: appCatalogue.barredActions,
        });
  return { catalogue, files: catalogueFileTexts(catalogue) };
}
