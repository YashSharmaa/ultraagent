/**
 * The shipped catalogue snapshot, read where it is kept (DCAT2): `catalogue/index.json`, every
 * app's name, ways in and counts, read when the adapter is made; and `catalogue/<app>.json`, one
 * app's actions, read through `catalogue/files.ts` only when that app's actions are first needed.
 * A server that starts, lists apps or ranks them by name loads no app's actions at all. Each file
 * is checked against its schema as it is read, and an app's file against its index line. As the
 * repository ships it the index holds no app, so nothing is offered until an operator runs
 * `pnpm apps:catalogue`.
 */
import { z } from "zod";
import { catalogueAppFiles } from "./catalogue/files";
import indexFile from "./catalogue/index.json";
import {
  catalogueAppFileSchema,
  catalogueIndexSchema,
  catalogueSchema,
  joinedToolkit,
} from "./snapshot";
import type {
  Catalogue,
  CatalogueAppFile,
  CatalogueIndex,
  CatalogueToolkit,
} from "./snapshot";

const moduleSchema = z.looseObject({ default: z.json() });

/** The index, checked. */
export function storedIndex(): CatalogueIndex {
  return catalogueIndexSchema.parse(indexFile);
}

/** One app's own file, checked, or undefined for an app the snapshot has no file for. */
async function storedAppFile(
  app: string
): Promise<CatalogueAppFile | undefined> {
  // Widened here, so an empty snapshot's `{}` still types its loaders.
  const files: Readonly<Record<string, () => Promise<object>>> =
    catalogueAppFiles;
  const load = Object.entries(files).find(([name]) => name === app)?.[1];
  if (load === undefined) return undefined;
  return catalogueAppFileSchema.parse(moduleSchema.parse(await load()).default);
}

/** One app's whole entry from the index line given, checked against its own file. */
export async function storedToolkit(
  entry: CatalogueIndex["toolkits"][number]
): Promise<CatalogueToolkit> {
  const file = await storedAppFile(entry.app);
  if (file === undefined) {
    throw new Error(`The catalogue has no file for ${entry.app}.`);
  }
  return joinedToolkit(entry, file);
}

/** The whole snapshot, every app's file read: for the operator's refresh and the tests, never a turn. */
export async function storedCatalogue(): Promise<Catalogue> {
  const index = storedIndex();
  const toolkits = await Promise.all(index.toolkits.map(storedToolkit));
  return catalogueSchema.parse({
    readOn: index.readOn,
    source: index.source,
    rateLimitPerMinute: index.rateLimitPerMinute,
    toolkits,
    absent: index.absent,
  });
}
