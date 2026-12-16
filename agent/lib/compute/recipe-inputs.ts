/**
 * What a recipe run reads, brought in by our code and never by the recipe (workspace round, HX-F;
 * decisions HX82 and AD9). Their file comes from the originals kept beside the recipe's own
 * conversation (HX14), byte for byte and checked against the hash it was kept under, and only from
 * that conversation, never one a name or a model's words point at (S-LEAK-5). Connector data comes
 * only through the fixed bring step the code agent uses (`bring_connector_data`, HX-E), with the
 * request the recipe was kept with, read-only and with no key in the machine; where that step is not
 * wired, the input is refused and the run says so. Each kept file a run reads is on the record first
 * (`code_recipe_run_files`, SF24), so a forget of it reaches the run and what it made.
 */
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import { recipeLimits } from "@core/compute/recipes";
import type { RecipeFileType, RecipeInput } from "@core/compute/recipes";
import {
  OriginalUnreadError,
  listOriginals,
  readOriginal,
} from "@agent/lib/media/originals";
import type { KeptOriginal } from "@agent/lib/media/originals";
import { logFailure } from "@agent/lib/messaging/trace";
import { db } from "@db";
import { noteRecipeRunFile } from "@db/services/code-recipes";
import type { Brought } from "./recipe-run";

const dayMs = 86_400_000;
/** The most of one file a recipe run brings in; a bigger one is a chain's code job (HX19). */
const mostInputBytes = 256 * 1024 * 1024;

/** The extensions a kept original carries, for each kind of file a recipe may read. */
const extensionsOf: Readonly<Record<RecipeFileType, readonly string[]>> = {
  pdf: ["pdf"],
  csv: ["csv"],
  xlsx: ["xlsx"],
  xls: ["xls"],
  docx: ["docx"],
  pptx: ["pptx"],
  json: ["json"],
  txt: ["txt"],
  jpeg: ["jpg", "jpeg"],
  png: ["png"],
  heic: ["heic", "heif"],
  zip: ["zip"],
};

/** A connector's fixed bring step, as HX-E's `bring_connector_data` pages through it, or none. */
export type ConnectorBring = (input: {
  readonly request: Extract<RecipeInput, { kind: "connector" }>["request"];
  readonly conversationId: string;
  readonly ctl: Ctl;
}) => Promise<Brought>;

/** The newest kept file of these kinds, or the one with this hash, from this conversation only. */
function pick(
  kept: readonly KeptOriginal[],
  input: Extract<RecipeInput, { kind: "newest_file" | "same_file" }>,
  now: number
) {
  if (input.kind === "same_file") {
    return kept.find((found) => found.sha256 === input.sha256);
  }
  const wanted = new Set(input.types.flatMap((type) => extensionsOf[type]));
  const since = now - recipeLimits.newestFileDays * dayMs;
  // Newest first, as `listOriginals` gives them.
  return kept.find(
    (found) => wanted.has(found.extension) && found.keptAt >= since
  );
}

/**
 * The bring step for one run: each input from this conversation's kept originals, or the
 * connector's bring step. The list is read once a run, so a file that arrives mid-run waits for
 * the next.
 */
export function recipeBringer(input: {
  /** The run, whose record of each file it reads is written first (SF24). */
  readonly runId: string;
  readonly conversationId: string;
  readonly store: Pick<
    BlobPort,
    "put" | "get" | "list" | "delete" | "deletePrefix"
  >;
  readonly ctl: Ctl;
  readonly now: number;
  readonly connector?: ConnectorBring | undefined;
}) {
  let listed: Promise<readonly KeptOriginal[]> | undefined;
  const kept = () => {
    listed ??= listOriginals(
      input.conversationId,
      input.store,
      input.ctl,
      input.now
    ).catch((): readonly KeptOriginal[] => []);
    return listed;
  };
  return async (wanted: RecipeInput): Promise<Brought> => {
    if (wanted.kind === "connector") {
      if (input.connector === undefined) return { outcome: "refused" };
      return input.connector({
        request: wanted.request,
        conversationId: input.conversationId,
        ctl: input.ctl,
      });
    }
    const found = pick(await kept(), wanted, input.now);
    if (found === undefined) return { outcome: "missing" };
    if (found.bytes > mostInputBytes) return { outcome: "refused" };
    // On the record before a byte goes in, so a forget of this file finds this run (SF24); a row
    // that cannot be written lets nothing in.
    const recorded = await noteRecipeRunFile(db, {
      runId: input.runId,
      conversationId: input.conversationId,
      folder: found.folder,
      at: Date.now(),
    }).then(
      () => true,
      (cause: unknown) => {
        logFailure("recipe run file record", cause);
        return false;
      }
    );
    if (!recorded) return { outcome: "refused" };
    try {
      const bytes = await readOriginal(found, input.store, input.ctl);
      return { outcome: "brought", bytes: new Uint8Array(bytes) };
    } catch (cause) {
      // Gone since the list, or not the bytes it was kept as: never handed to code.
      return cause instanceof OriginalUnreadError && cause.why === "gone"
        ? { outcome: "missing" }
        : { outcome: "refused" };
    }
  };
}
