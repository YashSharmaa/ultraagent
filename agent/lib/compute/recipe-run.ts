/**
 * One run of a recipe, in a machine, with no model (workspace round, HX-F; decisions HX81 and
 * HX82). The recipe's own files go to `/workspace/recipe`, what it reads is brought into
 * `/workspace/in` by the caller's bring step (their file from its own conversation, or a
 * connector's fixed bring tool, AD9), the one command `recipeCommand` builds runs under the
 * recipe's wall time, and what it hands back is read off `/workspace/out` capped: named figures as
 * numbers, the files it names, and its page spec. Nothing a run prints is read: no words come out
 * of the machine but through a file our checks take, so its output reaches nobody as instructions.
 *
 * The machine is anything with Eve's sandbox I/O (`run`, `writeFiles`, `readFile`): the code
 * agent's MachineSandbox connection, or one the compute port opens for a scheduled run
 * (`recipe-machine.ts`). It is single-claim and the caller destroys it after (HX22). A run never
 * throws: every way it can end is an outcome, with its reason from a closed list.
 */
import type { SandboxSession } from "eve/sandbox";
import { codePageSpecBytes } from "@core/compute/code-page";
import {
  figureStands,
  mostTableBytes,
  recomputeFigure,
} from "@core/compute/figures";
import type { Figure } from "@core/compute/figures";
import {
  figuresOfResults,
  recipeCommand,
  recipeFolders,
  recipeLimits,
} from "@core/compute/recipes";
import type {
  RecipeFile,
  RecipeInput,
  RecipeRunFailure,
  RecipeSpec,
} from "@core/compute/recipes";

export type RecipeMachine = Pick<
  SandboxSession,
  "run" | "writeFiles" | "readFile"
>;

/** What the caller's bring step did with one input. */
export type Brought =
  | { readonly outcome: "brought"; readonly bytes: Uint8Array }
  | { readonly outcome: "missing" }
  | { readonly outcome: "refused" };

/** A made file as it came off the machine, before our checks take it. */
export interface MadeOff {
  readonly path: string;
  readonly title: string;
  readonly name: string;
  readonly bytes: Uint8Array;
}

export type RecipeRunResult =
  | {
      readonly outcome: "done";
      /** The figures that stand: every money one worked out again by our code and the same. */
      readonly figures: Readonly<Record<string, number>>;
      /** Money or health figures our own count could not confirm: held back, never said (HX20). */
      readonly held: readonly string[];
      readonly made: readonly MadeOff[];
      /** The page spec's text, for `checkCodePage`. */
      readonly page?:
        | { readonly text: string; readonly title: string }
        | undefined;
      readonly ms: number;
    }
  | {
      readonly outcome: "failed";
      readonly failure: RecipeRunFailure;
      readonly ms: number;
    };

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** The bytes of a file in the machine, or what stopped it: not there, or past its cap. */
async function readCapped(
  machine: RecipeMachine,
  path: string,
  maxBytes: number,
  signal: AbortSignal
): Promise<Uint8Array | "missing" | "too_big"> {
  const stream = await machine.readFile({ path, signal });
  if (stream === null) return "missing";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A stream is read chunk by chunk.
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- It ends the loop: one cancel, then out.
        await reader.cancel().catch(() => undefined);
        return "too_big";
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

function failed(failure: RecipeRunFailure, startedAt: number): RecipeRunResult {
  return { outcome: "failed", failure, ms: Date.now() - startedAt };
}

/**
 * Whether a money or health figure stands: worked out a second time by our own code, from the
 * table it says it came from, read back off the machine, and the same (HX20). A table outside the
 * workspace, missing or past the recompute's size, means it does not stand.
 */
async function recomputed(
  machine: RecipeMachine,
  figure: Figure,
  signal: AbortSignal
) {
  const file = figure.derivation?.file;
  if (file === undefined) return false;
  const path = file.startsWith("/") ? file : `/workspace/${file}`;
  if (!path.startsWith("/workspace/") || path.split("/").includes(".."))
    return false;
  const bytes = await readCapped(machine, path, mostTableBytes, signal);
  if (bytes === "missing" || bytes === "too_big") return false;
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    return false;
  }
  const check = recomputeFigure(figure, { text, bytes: bytes.byteLength });
  return figureStands({ figure, check });
}

/**
 * Runs the recipe once in the machine it is given. `bring` fetches each input's bytes for the
 * machine; it is the caller's, so a recipe reads only what its own conversation and its own
 * connector grant allow.
 */
export async function runRecipeIn(input: {
  readonly machine: RecipeMachine;
  readonly spec: RecipeSpec;
  readonly files: readonly RecipeFile[];
  readonly bring: (input: RecipeInput) => Promise<Brought>;
  readonly signal: AbortSignal;
}): Promise<RecipeRunResult> {
  const startedAt = Date.now();
  const { machine, spec } = input;
  const wall = AbortSignal.timeout(spec.wallSeconds * 1000);
  const signal = AbortSignal.any([input.signal, wall]);
  try {
    await machine.writeFiles({
      signal,
      files: [
        ...input.files.map((file) => ({
          path: `${recipeFolders.code}/${file.path}`,
          content: encoder.encode(file.text),
        })),
        // The folders it reads from and writes to, made by writing into them.
        { path: `${recipeFolders.in}/.ready`, content: new Uint8Array() },
        { path: `${recipeFolders.out}/.ready`, content: new Uint8Array() },
      ],
    });
    for (const each of spec.inputs) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One input at a time, each checked as it comes.
      const brought = await input.bring(each);
      if (brought.outcome === "missing")
        return failed("input_missing", startedAt);
      if (brought.outcome === "refused")
        return failed("input_refused", startedAt);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await machine.writeFiles({
        signal,
        files: [
          { path: `${recipeFolders.in}/${each.as}`, content: brought.bytes },
        ],
      });
    }
    const { command, workingDirectory } = recipeCommand(spec);
    const ran = await machine.run({
      command,
      workingDirectory,
      // Where its parts are, and nothing else: no key, no token, no address of ours (HX6).
      env: { RECIPE_IN: recipeFolders.in, RECIPE_OUT: recipeFolders.out },
      signal,
    });
    if (wall.aborted) return failed("timeout", startedAt);
    if (ran.exitCode !== 0) return failed("exit_nonzero", startedAt);
    const figures: Record<string, number> = {};
    const held: string[] = [];
    if (spec.figures.length > 0) {
      const results = await readCapped(
        machine,
        recipeFolders.results,
        recipeLimits.resultsBytes,
        signal
      );
      if (results === "missing") return failed("no_results", startedAt);
      if (results === "too_big") return failed("bad_results", startedAt);
      let text: string;
      try {
        text = decoder.decode(results);
      } catch {
        return failed("bad_results", startedAt);
      }
      const found = figuresOfResults(spec, text);
      if (!found.ok) return failed(found.failure, startedAt);
      for (const each of found.figures) {
        const stands =
          !each.mustRecompute ||
          // oxlint-disable-next-line eslint/no-await-in-loop -- Each money figure's own table, in turn.
          (await recomputed(machine, each.figure, signal));
        if (stands) figures[each.name] = each.value;
        else held.push(each.name);
      }
    }
    const made: MadeOff[] = [];
    for (const each of spec.made) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One file at a time, each capped.
      const bytes = await readCapped(
        machine,
        `/workspace/${each.path}`,
        recipeLimits.madeFileBytes,
        signal
      );
      if (bytes === "missing") return failed("made_missing", startedAt);
      if (bytes === "too_big") return failed("made_refused", startedAt);
      made.push({
        path: each.path,
        title: each.title,
        name: each.path.slice("out/".length),
        bytes,
      });
    }
    let page: { readonly text: string; readonly title: string } | undefined;
    if (spec.page) {
      const bytes = await readCapped(
        machine,
        `/workspace/${spec.page.path}`,
        codePageSpecBytes,
        signal
      );
      if (bytes === "missing") return failed("made_missing", startedAt);
      if (bytes === "too_big") return failed("page_refused", startedAt);
      try {
        page = { text: decoder.decode(bytes), title: spec.page.title };
      } catch {
        return failed("page_refused", startedAt);
      }
    }
    return {
      outcome: "done",
      figures,
      held,
      made,
      page,
      ms: Date.now() - startedAt,
    };
  } catch {
    // What threw is never said: it may hold a name the run's own code made up.
    return failed(wall.aborted ? "timeout" : "unexpected", startedAt);
  }
}
