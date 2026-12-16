/**
 * What the agents' compute client and a runner's service say to each other, over the cell's
 * private network (decision HX30, the browser service's pattern). One HTTP call per port call; a
 * command's output and a file's bytes stream down in frames. The shared secret goes in a header and
 * is never logged by either side, and nothing that identifies a person crosses: machine names are
 * keyed hashes, and there is no correlation hash and no trace id.
 *
 * Every answer that concerns a machine carries what that machine held since its last report, so
 * each use lands on the cost ledger as a row of kind `compute` (decision HX36).
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import {
  BoundaryMissingError,
  ComputeUnreachableError,
  MachineFileTooLargeError,
  MachineGoneError,
  MachineQueuedError,
  MachineRefusedError,
  ProjectGenerationError,
  ProjectUnavailableError,
  TemplateMissingError,
  machineEndings,
  machineRefusals,
} from "@core/ports/compute";

export const secretHeader = "x-compute-pod-secret";
export const rpcPath = "/internal/compute/rpc";
export const execPath = "/internal/compute/exec";
export const readPath = "/internal/compute/read";
export const writePath = "/internal/compute/write";
export const healthPath = "/internal/compute/health";
export const drainPath = "/internal/compute/drain";

/** The port calls a client may make in one request. Anything else is refused. */
const rpcMethods = [
  "capabilities",
  "ensure",
  "find",
  "remove",
  "suspend",
  "destroy",
  "templateExists",
  "saveProject",
  "submit",
  "job",
  "cancel",
  "list",
  "health",
  "kill",
  // A few small files at once, as base64, such as a template's skill files into a new machine.
  "write",
] as const;
export type RpcMethod = (typeof rpcMethods)[number];

export const rpcRequestSchema = z.strictObject({
  method: z.enum(rpcMethods),
  args: z.array(z.unknown()).max(4),
  market: z.string().min(1).max(64),
  deadlineAt: z.number().optional(),
});
export type RpcRequest = z.infer<typeof rpcRequestSchema>;

/** What a machine held since its last report: its size times the seconds, from when to when. */
const usageSchema = z.strictObject({
  cpuSeconds: z.number().nonnegative(),
  memoryGbSeconds: z.number().nonnegative(),
  startedAt: z.number(),
  endedAt: z.number(),
});
export type WireUsage = z.infer<typeof usageSchema>;

const wireErrorSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
  detail: z
    .strictObject({
      ending: z.enum(machineEndings).optional(),
      position: z.number().int().optional(),
      waitedMs: z.number().optional(),
      refusal: z.enum(machineRefusals).optional(),
      expected: z.number().int().optional(),
      actual: z.number().int().optional(),
      why: z.enum(["no_store", "no_copy", "unopened", "no_project"]).optional(),
    })
    .optional(),
});
export type WireError = z.infer<typeof wireErrorSchema>;

export const rpcAnswerSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    value: z.unknown(),
    usage: usageSchema.optional(),
  }),
  z.strictObject({
    ok: z.literal(false),
    error: wireErrorSchema,
    usage: usageSchema.optional(),
  }),
]);

/** A command as it crosses: its stdin, if any, as base64. */
export const execCallSchema = z.strictObject({
  machine: z.string().min(1).max(200),
  request: z.strictObject({
    command: z
      .string()
      .min(1)
      .max(128 * 1024),
    workingDirectory: z.string().min(1).max(4096),
    env: z.record(z.string(), z.string()),
    timeoutMs: z.number().int().optional(),
    stdin: z.base64().optional(),
  }),
  market: z.string().min(1).max(64),
  deadlineAt: z.number().optional(),
});

export const readCallSchema = z.strictObject({
  machine: z.string().min(1).max(200),
  path: z.string().min(1).max(4096),
  market: z.string().min(1).max(64),
  deadlineAt: z.number().optional(),
});

/** A batch of small files is sent whole; anything bigger goes a file at a time, as raw bytes. */
export const maxBatchBytes = 4 * 1024 * 1024;

export const batchSchema = z
  .array(
    z.strictObject({ path: z.string().min(1).max(4096), data: z.base64() })
  )
  .min(1)
  .max(512);

/** Most calls are small; a command with its stdin, a batch, or a file going in may be bigger. */
export const maxCallBytes = 1_000_000;
export const maxExecCallBytes = 12_000_000;
export const maxFileBytes = 256 * 1024 * 1024;

/** A frame down a stream: kind byte, u32 length, payload. */
export const frameStdout = 1;
export const frameStderr = 2;
export const frameControl = 3;

export function packFrame(kind: number, payload: Uint8Array) {
  const out = new Uint8Array(5 + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, kind);
  view.setUint32(1, payload.byteLength);
  out.set(payload, 5);
  return out;
}

/** Splits a byte stream into frames, keeping what is left over for the next chunk. */
export class FrameReader {
  #buffer = new Uint8Array(0);

  push(chunk: Uint8Array) {
    const joined = new Uint8Array(this.#buffer.byteLength + chunk.byteLength);
    joined.set(this.#buffer, 0);
    joined.set(chunk, this.#buffer.byteLength);
    this.#buffer = joined;
    const out: { kind: number; payload: Uint8Array }[] = [];
    let at = 0;
    while (this.#buffer.byteLength - at >= 5) {
      const view = new DataView(
        this.#buffer.buffer,
        this.#buffer.byteOffset + at,
        5
      );
      const length = view.getUint32(1);
      if (this.#buffer.byteLength - at - 5 < length) break;
      out.push({
        kind: view.getUint8(0),
        payload: this.#buffer.slice(at + 5, at + 5 + length),
      });
      at += 5 + length;
    }
    this.#buffer = this.#buffer.slice(at);
    return out;
  }
}

const execResultSchema = z.strictObject({
  exitCode: z.number().int(),
  outcome: z.enum(["ok", "exit_nonzero", "timeout", "killed", "oom"]),
  durationMs: z.number(),
  stdoutBytes: z.number(),
  stderrBytes: z.number(),
  droppedBytes: z.number(),
});

/** What a stream says besides its bytes. */
export const controlSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("started"), id: z.string() }),
  z.strictObject({
    type: z.literal("ended"),
    result: execResultSchema,
    usage: usageSchema.optional(),
  }),
  z.strictObject({ type: z.literal("missing"), usage: usageSchema.optional() }),
  z.strictObject({ type: z.literal("done"), usage: usageSchema.optional() }),
  z.strictObject({
    type: z.literal("failed"),
    error: wireErrorSchema,
    usage: usageSchema.optional(),
  }),
]);
export type Control = z.infer<typeof controlSchema>;

export function controlFrame(control: Control) {
  return packFrame(
    frameControl,
    new TextEncoder().encode(JSON.stringify(control))
  );
}

/** A port error as the wire carries it: its code, its message, and the typed detail. */
export function errorToWire(cause: unknown): WireError {
  if (cause instanceof MachineGoneError) {
    return {
      code: cause.code,
      message: cause.message,
      retryable: false,
      detail: cause.ending ? { ending: cause.ending } : undefined,
    };
  }
  if (cause instanceof MachineQueuedError) {
    return {
      code: cause.code,
      message: cause.message,
      retryable: false,
      detail: { position: cause.position, waitedMs: cause.waitedMs },
    };
  }
  if (cause instanceof MachineRefusedError) {
    return {
      code: cause.code,
      message: cause.message,
      retryable: false,
      detail: { refusal: cause.refusal },
    };
  }
  if (cause instanceof ProjectGenerationError) {
    return {
      code: cause.code,
      message: cause.message,
      retryable: false,
      detail: { expected: cause.expected, actual: cause.actual },
    };
  }
  if (cause instanceof ProjectUnavailableError) {
    return {
      code: cause.code,
      message: cause.message,
      retryable: false,
      detail: { why: cause.why },
    };
  }
  if (cause instanceof PortError) {
    return {
      code: cause.code,
      message: cause.message,
      retryable: cause.retryable,
    };
  }
  // Anything else may quote a path or a value, so only that it failed crosses.
  return {
    code: "compute.service_failed",
    message: "The machine runner failed that call.",
    retryable: false,
  };
}

/** Back into the error a caller can test for, by its code. */
export function errorFromWire(error: WireError): PortError {
  const detail = error.detail ?? {};
  switch (error.code) {
    case "compute.gone":
      return new MachineGoneError(detail.ending);
    case "compute.queued":
      return new MachineQueuedError(detail.position ?? 1, detail.waitedMs ?? 0);
    case "compute.refused":
      return new MachineRefusedError(detail.refusal ?? "spec_invalid");
    case "compute.boundary_missing":
      return new BoundaryMissingError();
    case "compute.template_missing":
      return new TemplateMissingError();
    case "compute.project_generation":
      return new ProjectGenerationError(
        detail.expected ?? 0,
        detail.actual ?? 0
      );
    case "compute.project_unavailable":
      return new ProjectUnavailableError(detail.why ?? "no_store");
    case "compute.file_too_large":
      return new MachineFileTooLargeError();
    case "compute.unreachable":
      return new ComputeUnreachableError();
    default:
      return new PortError(error.code, error.message, {
        retryable: error.retryable,
      });
  }
}
