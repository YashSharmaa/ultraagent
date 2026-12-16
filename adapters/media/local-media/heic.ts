/**
 * HEIC, the format an iPhone shoots, which prebuilt `sharp` cannot read. `heic-convert`
 * can, in WebAssembly, but it blocks the thread it runs on for about half a second on a
 * 12 MP photo, and a shared process serves many people. So it gets a worker of its own.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { mediaFailureCodes } from "@core/ports/media";
import {
  createWorkerGate,
  mediaWorkersAtOnce,
  resolvePackage,
  runInWorker,
} from "./worker";
import type { WorkerGate } from "./worker";

const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const convert = require(workerData.modulePath);
convert({ buffer: workerData.bytes, format: "JPEG", quality: 0.92 }).then(
  (jpeg) => {
    const bytes = new Uint8Array(jpeg);
    parentPort.postMessage({ bytes }, [bytes.buffer]);
  },
  () => parentPort.postMessage({ failed: true })
);
`;

/** A decode holds every pixel in memory, so only this many at once per process. */
const maxConcurrentDecodes = 2;

/**
 * A decoder given half a file paints the missing half grey and calls it a success, and a
 * model then describes a grey photo. The file's top-level boxes say how long it should be.
 */
function isCutShort(bytes: Uint8Array) {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (at + 8 <= view.length) {
    const declared = view.readUInt32BE(at);
    // Zero means the box runs to the end of the file, and one means a longer size follows.
    if (declared === 0) return false;
    const size =
      declared === 1 && at + 16 <= view.length
        ? Number(view.readBigUInt64BE(at + 8))
        : declared;
    if (size < 8) return true;
    at += size;
  }
  return at > view.length;
}

export type HeicDecoder = (
  bytes: Uint8Array,
  maxMs: number,
  ctl: Ctl
) => Promise<Uint8Array>;

/**
 * One per adapter instance, which is where its limit on concurrent decodes lives; `workers` is the
 * process's one count of media workers of every kind (RLY56).
 */
export function createHeicDecoder(
  workers: WorkerGate = createWorkerGate(mediaWorkersAtOnce)
): HeicDecoder {
  const ownTurn = createWorkerGate(maxConcurrentDecodes);
  const inTurn: WorkerGate = (work) => ownTurn(() => workers(work));
  return async (bytes, maxMs, ctl) => {
    if (isCutShort(bytes)) {
      throw new PortError(
        mediaFailureCodes.unreadable,
        "This HEIC file is incomplete."
      );
    }
    const modulePath = resolvePackage("heic-convert");
    return inTurn(async () => {
      ctl.signal.throwIfAborted();
      const answer = await runInWorker({
        source: workerSource,
        modulePath,
        bytes,
        answer: z.object({ bytes: z.instanceof(Uint8Array) }),
        maxMs,
        ctl,
      });
      return answer.bytes;
    });
  };
}
