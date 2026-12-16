/**
 * Work on a stranger's file that could hang or eat memory gets a thread of its own. The
 * rest of the process keeps serving everyone else, and a hostile file can be stopped,
 * which it could never be on the main thread.
 *
 * A worker's source is a string so a bundler has nothing to rewrite. It finds its package
 * by the path resolved here, so that package has to stay external in a build.
 */
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import type { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";

/** A worker's old space at most. */
export const maxWorkerHeapMb = 256;
/**
 * A worker's young space, pinned (RLY56): left to itself V8 sizes it from what it sees, so the
 * worker's whole V8 ceiling would not be a known figure the memory plan can count.
 */
export const workerYoungMb = 16;
/**
 * At most this many workers at once in a process, whatever their kind (RLY56): a HEIC decode, a
 * PDF's check, its pages and a made file's parser each had a gate of their own, so up to seven ran
 * at once, each up to its own heap outside the main one (about 2 GB on an agent of 1,312 MB). Two
 * keeps an album's photos two at a time, as its own gate did.
 */
export const mediaWorkersAtOnce = 2;

/** A gate's turn: the work runs once a place is free, and gives it back however it ends. */
export type WorkerGate = <TResult>(
  work: () => Promise<TResult>
) => Promise<TResult>;

/**
 * At most this many of one kind of work at a time, for one adapter instance. Each holds a
 * whole file and a heap, and one message can carry ten files.
 */
export function createWorkerGate(maxAtOnce: number): WorkerGate {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function inTurn<TResult>(work: () => Promise<TResult>) {
    if (running >= maxAtOnce) {
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    }
    running += 1;
    try {
      return await work();
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}

/** Where a package is on this host, or the honest reason it is not there. */
export function resolvePackage(name: string) {
  try {
    return createRequire(import.meta.url).resolve(name);
  } catch (cause) {
    throw new PortError(
      mediaFailureCodes.decoderMissing,
      "A decoder would not load on this host.",
      { retryable: true, cause }
    );
  }
}

function failed(cause?: Error) {
  return new PortError(
    mediaFailureCodes.unreadable,
    "This file could not be read.",
    { cause }
  );
}

/** Starts a worker on one file and waits for its one message. It is always gone afterwards. */
export function runInWorker<TAnswer>(input: {
  readonly source: string;
  /** Where the worker finds its package. */
  readonly modulePath: string;
  /** A copy of these goes to the worker, which is free to do what it likes with them. */
  readonly bytes: Uint8Array;
  readonly answer: z.ZodType<TAnswer>;
  readonly maxMs: number;
  /** Anything else it needs to know, as plain values. */
  readonly data?: Readonly<Record<string, number>>;
  readonly ctl: Ctl;
}): Promise<TAnswer> {
  const { source, modulePath, bytes, answer, maxMs, data, ctl } = input;
  return new Promise((resolve, reject) => {
    const worker = new Worker(source, {
      eval: true,
      workerData: { ...data, modulePath, bytes },
      // An escape from a decoder on a stranger's file finds no secret of ours in here.
      env: {},
      resourceLimits: {
        maxOldGenerationSizeMb: maxWorkerHeapMb,
        maxYoungGenerationSizeMb: workerYoungMb,
      },
    });
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      ctl.signal.removeEventListener("abort", onAbort);
      void worker.terminate();
      settle();
    };
    const onAbort = () => {
      finish(() => {
        reject(new PortError("media.cancelled", "This work was cancelled."));
      });
    };
    const timer = setTimeout(() => {
      finish(() => {
        reject(
          new PortError(
            mediaFailureCodes.timedOut,
            "Reading this file took too long."
          )
        );
      });
    }, maxMs);
    ctl.signal.addEventListener("abort", onAbort, { once: true });
    worker.once("message", (message) => {
      const parsed = answer.safeParse(message);
      finish(() => {
        if (parsed.success) resolve(parsed.data);
        else reject(failed());
      });
    });
    // Out of memory, or a crash in the decoder. What matters is that this file failed.
    worker.once("error", (cause: Error) => {
      finish(() => {
        reject(failed(cause));
      });
    });
  });
}
