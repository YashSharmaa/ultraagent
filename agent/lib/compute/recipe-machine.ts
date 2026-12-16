/**
 * A machine for one recipe run, from the market's gated compute port (workspace round, HX-F;
 * decision HX82). A scheduled run has no session, so it does not go through the code agent's
 * `MachineSandbox`: it asks the same port for the same kind of machine (the same template, no
 * network, the caps `decideMachine` sets, single claim) and talks to it through the three calls a
 * run needs, shaped as Eve's sandbox I/O so `runRecipeIn` takes either. Every call is the gate's,
 * so a kill reaches the next one, and every machine is on the ledger as a `compute` row.
 *
 * Nothing a command prints is read here: its streams are drained and dropped, so no words leave the
 * machine but through a file our checks take. The machine is destroyed when the run is done, and a
 * run that dies first leaves it to its own deadline and the reaper (HX22, SR13).
 */
import {
  MachineQueuedError,
  execRequestSchema,
  machineSpecSchema,
} from "@core/ports/compute";
import type {
  ComputePort,
  MachineLimits,
  MachineRank,
} from "@core/ports/compute";
import type { Ctl } from "@core/ports/common";
import { subjectHash } from "@shared/identity/subject-hash";
import type { RecipeMachine } from "./recipe-run";

export type OpenedMachine =
  | {
      readonly outcome: "open";
      readonly machine: RecipeMachine;
      /** Destroys it. Safe to call twice, and never throws. */
      readonly close: () => Promise<void>;
    }
  /** Every slot is taken: it waits its turn, and the run is tried again in its window (SR2). */
  | { readonly outcome: "queued" }
  /** No runner, or this market has no compute adapter it may use. */
  | { readonly outcome: "unavailable" };

/** The machine's name: a keyed hash of the run's own key, never the key itself. */
function recipeMachineName(runKey: string) {
  return subjectHash("compute-recipe", runKey).slice(0, 32);
}

/**
 * Reads a stream to the end so the command never blocks on a full pipe, and keeps nothing of it
 * but a count, so memory stays flat however many chunks arrive.
 */
async function drain(stream: AsyncIterable<Uint8Array>) {
  let bytes = 0;
  for await (const chunk of stream) bytes += chunk.byteLength;
  return bytes;
}

function streamOf(
  chunks: AsyncIterable<Uint8Array>
): ReadableStream<Uint8Array> {
  const iterator = chunks[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next: IteratorResult<Uint8Array> = await iterator.next();
      if (next.done === true) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

/**
 * A machine for this run, made if absent under the run's own name, so a retried run finds the one
 * it already has instead of claiming a second.
 */
export async function openRecipeMachine(input: {
  readonly compute: ComputePort;
  readonly template: string;
  readonly limits: MachineLimits;
  readonly runKey: string;
  readonly ctl: Ctl;
  /** A run a schedule started waits behind interactive claims on a full runner (F75). */
  readonly rank?: MachineRank | undefined;
}): Promise<OpenedMachine> {
  const { compute, ctl } = input;
  // No project: a recipe run starts empty and brings in only what it reads (HX22). No variables
  // of the machine's own beyond what the backend sets, and never a secret (HX6).
  const spec = machineSpecSchema.safeParse({
    name: recipeMachineName(input.runKey),
    template: input.template,
    egress: "deny-all",
    limits: input.limits,
    env: {},
    rank: input.rank === "scheduled" ? "scheduled" : undefined,
  });
  if (!spec.success) return { outcome: "unavailable" };
  let id: string;
  try {
    id = (await compute.ensure(spec.data, ctl)).id;
  } catch (cause) {
    // Queued keeps its place; anything else is a runner this run cannot use now.
    return cause instanceof MachineQueuedError
      ? { outcome: "queued" }
      : { outcome: "unavailable" };
  }
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await compute.destroy(id, ctl).catch(() => undefined);
  };
  const machine: RecipeMachine = {
    async run(options) {
      const request = execRequestSchema.parse({
        command: options.command,
        workingDirectory: options.workingDirectory ?? "/workspace",
        env: options.env ?? {},
      });
      const callCtl: Ctl = {
        ...ctl,
        signal: options.signal
          ? AbortSignal.any([ctl.signal, options.signal])
          : ctl.signal,
      };
      const process = await compute.exec(id, request, callCtl);
      const stop = () => {
        void process.kill().catch(() => undefined);
      };
      callCtl.signal.addEventListener("abort", stop, { once: true });
      try {
        await Promise.all([drain(process.stdout), drain(process.stderr)]);
        const ended = await process.wait();
        return { exitCode: ended.exitCode, stdout: "", stderr: "" };
      } finally {
        callCtl.signal.removeEventListener("abort", stop);
      }
    },
    async writeFiles(options) {
      await compute.write(
        id,
        options.files.map((file) => ({
          path: file.path,
          content: file.content,
        })),
        ctl
      );
    },
    async readFile(options) {
      const chunks = await compute.read(id, options.path, ctl);
      return chunks === null ? null : streamOf(chunks);
    },
  };
  return { outcome: "open", machine, close };
}
