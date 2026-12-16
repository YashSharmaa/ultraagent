/**
 * What a worker on a stranger's file may hold, on real threads, and how many of them can
 * run at once. The source text is what a real worker is handed, so its options are too.
 */
import { readFileSync } from "node:fs";
import type * as WorkerThreads from "node:worker_threads";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import { createHeicDecoder } from "../heic";
import { createPdfChecker } from "../pdf";
import {
  createWorkerGate,
  maxWorkerHeapMb,
  mediaWorkersAtOnce,
  runInWorker,
  workerYoungMb,
} from "../worker";

const ctl: Ctl = { market: "dev", signal: new AbortController().signal };

function inWorker<TAnswer>(
  source: string,
  answer: z.ZodType<TAnswer>,
  maxMs = 5000
) {
  return runInWorker({
    source,
    modulePath: "unused",
    bytes: new Uint8Array(1),
    answer,
    maxMs,
    ctl,
  });
}

describe("a worker on a stranger's file", () => {
  it("finds no secret in its environment", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-not-for-a-worker");
    try {
      const seen = await inWorker(
        `const { parentPort } = require("node:worker_threads");
         parentPort.postMessage({ names: Object.keys(process.env) });`,
        z.object({ names: z.array(z.string()) })
      );
      expect(seen.names).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("runs out of memory long before the host does", async () => {
    const failure = await inWorker(
      `const hoard = [];
       for (;;) hoard.push(new Array(100000).fill({}));`,
      z.object({}),
      20_000
    ).then(
      () => "finished",
      (cause: unknown) =>
        cause instanceof PortError ? cause.code : "something else"
    );
    // The time limit would say timed out. This is the heap limit, and far sooner.
    expect(failure).toBe(mediaFailureCodes.unreadable);
  }, 25_000);

  it("is stopped when its time is up", async () => {
    const failure = await inWorker("for (;;) {}", z.object({}), 100).then(
      () => "finished",
      (cause: unknown) =>
        cause instanceof PortError ? cause.code : "something else"
    );
    expect(failure).toBe(mediaFailureCodes.timedOut);
  });
});

describe("a gate on one kind of work", () => {
  it("lets through only so many at once, and everyone in the end", async () => {
    const inTurn = createWorkerGate(2);
    let running = 0;
    let most = 0;
    const finished = await Promise.all(
      Array.from({ length: 9 }, (_, index) =>
        inTurn(async () => {
          running += 1;
          most = Math.max(most, running);
          await new Promise((resolve) => {
            setTimeout(resolve, 5);
          });
          running -= 1;
          return index;
        })
      )
    );
    expect(most).toBe(2);
    expect(finished).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("moves on when a piece of work fails", async () => {
    const inTurn = createWorkerGate(1);
    const first = inTurn(() => Promise.reject(new Error("broken file")));
    const second = inTurn(() => Promise.resolve("read"));
    await expect(first).rejects.toThrow("broken file");
    await expect(second).resolves.toBe("read");
  });
});

type WorkerAnswer =
  | {
      readonly pages: number;
      readonly text: string;
      readonly truncated: boolean;
    }
  | { readonly bytes: Uint8Array };

interface HeldWorker {
  readonly source: string;
  readonly options: WorkerThreads.WorkerOptions;
  readonly answer: (message: WorkerAnswer) => void;
}

const threads = vi.hoisted(() => {
  const made: HeldWorker[] = [];
  return { active: 0, most: 0, made };
});

vi.mock("node:worker_threads", async () => {
  const real = await vi.importActual<typeof WorkerThreads>(
    "node:worker_threads"
  );
  return {
    ...real,
    Worker: class extends real.Worker {
      constructor(source: string, options: WorkerThreads.WorkerOptions) {
        const held =
          source.includes("getDocumentProxy") ||
          source.includes("buffer: workerData.bytes");
        // Real work gets a real thread, and the two kinds under test get one that waits.
        super(
          held
            ? "const { parentPort } = require('node:worker_threads'); parentPort.on('message', (answer) => parentPort.postMessage(answer));"
            : source,
          options
        );
        if (!held) return;
        threads.active += 1;
        threads.most = Math.max(threads.most, threads.active);
        threads.made.push({
          source,
          options,
          answer: (message) => {
            threads.active -= 1;
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A worker's port has no origin.
            this.postMessage(message);
          },
        });
      }
    },
  };
});

/** Lets every thread that was going to start start, then answers them one at a time. */
async function drain(answer: WorkerAnswer, total: number) {
  for (let answered = 0; answered < total; answered += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Waiting for the gate to let the next one through.
    await vi.waitFor(() => {
      expect(threads.made.length).toBeGreaterThan(answered);
    });
    threads.made[answered]?.answer(answer);
  }
}

describe("how many hostile files are decoded at once", () => {
  it("is two PDFs, however many a message carried", async () => {
    threads.made.length = 0;
    threads.active = 0;
    threads.most = 0;
    const check = createPdfChecker();
    const checks = Array.from({ length: 6 }, () =>
      check({ bytes: new Uint8Array([1]), maxMs: 5000, maxTextChars: 100 }, ctl)
    );
    await drain({ pages: 1, text: "", truncated: false }, checks.length);
    await Promise.all(checks);
    expect(threads.most).toBe(2);
    // Scripts in a font program are the classic way into PDF.js.
    expect(threads.made[0]?.source).toContain("isEvalSupported: false");
    expect(threads.made[0]?.options).toMatchObject({
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
  });

  it("is two HEIC photos, however many a message carried", async () => {
    threads.made.length = 0;
    threads.active = 0;
    threads.most = 0;
    const decode = createHeicDecoder();
    const photo = new Uint8Array(
      readFileSync("tests/fixtures/media/photo.heic")
    );
    const decodes = Array.from({ length: 6 }, () => decode(photo, 5000, ctl));
    await drain({ bytes: new Uint8Array([1]) }, decodes.length);
    await Promise.all(decodes);
    expect(threads.most).toBe(2);
    expect(threads.made[0]?.options).toMatchObject({ env: {} });
  });
});

// RLY56: each kind had a gate of its own, so a message of PDFs and HEIC photos ran four workers at
// once (seven with a page read and a made file's parser), each with a heap of its own outside the
// main one. One count of the process's media workers holds every kind to two at once.
describe("how many media workers of every kind run at once", () => {
  it("is two in all, PDFs and photos together, each with its young space pinned", async () => {
    threads.made.length = 0;
    threads.active = 0;
    threads.most = 0;
    const workers = createWorkerGate(mediaWorkersAtOnce);
    const check = createPdfChecker(workers);
    const decode = createHeicDecoder(workers);
    const photo = new Uint8Array(
      readFileSync("tests/fixtures/media/photo.heic")
    );
    const work = [
      ...Array.from({ length: 4 }, () =>
        check(
          { bytes: new Uint8Array([1]), maxMs: 5000, maxTextChars: 100 },
          ctl
        )
      ),
      ...Array.from({ length: 4 }, () => decode(photo, 5000, ctl)),
    ];
    for (let answered = 0; answered < work.length; answered += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Waiting for the gate to let the next one through.
      await vi.waitFor(() => {
        expect(threads.made.length).toBeGreaterThan(answered);
      });
      const made = threads.made[answered];
      made?.answer(
        made.source.includes("getDocumentProxy")
          ? { pages: 1, text: "", truncated: false }
          : { bytes: new Uint8Array([1]) }
      );
    }
    await Promise.allSettled(work);
    expect(threads.most).toBe(2);
    expect(threads.made[0]?.options).toMatchObject({
      resourceLimits: {
        maxOldGenerationSizeMb: maxWorkerHeapMb,
        maxYoungGenerationSizeMb: workerYoungMb,
      },
    });
  });
});
