/**
 * What the browser service and its clients say to each other, on the network behind the ingress
 * (decision BW15). One HTTP call per port call, and for a live view one streamed response down and
 * one call per input up. The shared secret goes in a header and is never logged by either side.
 * Nothing that identifies a person crosses this wire: no correlation hash, no trace id.
 */
import { z } from "zod";
import {
  BrowserBusyError,
  BrowserFieldError,
  BrowserFocusMovedError,
  BrowserGoneError,
  BrowserHeldError,
  BrowserOptionMissingError,
  BrowserPageTimeoutError,
  BrowserRefusedError,
  BrowserStepFailedError,
  fieldBlockOf,
  pageTimeoutCode,
  stepFailedCode,
} from "@core/ports/browser";
import { PortError } from "@core/ports/common";

export const secretHeader = "x-browser-pod-secret";
export const rpcPath = "/internal/browser/rpc";
export const livePath = "/internal/browser/live/";
export const healthPath = "/internal/browser/health";
export const drainPath = "/internal/browser/drain";

/** The port calls a client may make. Anything else is refused by the service. */
const rpcMethods = [
  "capabilities",
  "create",
  "get",
  "resize",
  "destroy",
  "findProfileWriter",
  "debugEndpoint",
  "observe",
  "target",
  "act",
  "input",
  "capture",
  "navigations",
  "control",
  "hold",
  "openLiveView",
  "exportSignIn",
  "readMedia",
  "renderCard",
  // Files into a page and out of one (decisions FN2, FN3), their bytes as base64.
  "upload",
  "download",
  "sealShown",
] as const;
export type RpcMethod = (typeof rpcMethods)[number];

export const rpcRequestSchema = z.strictObject({
  method: z.enum(rpcMethods),
  args: z.array(z.unknown()).max(4),
  market: z.string().min(1).max(64),
  deadlineAt: z.number().optional(),
});
export type RpcRequest = z.infer<typeof rpcRequestSchema>;

export const wireErrorSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
});

export const rpcAnswerSchema = z.union([
  z.strictObject({ ok: z.literal(true), value: z.unknown() }),
  z.strictObject({ ok: z.literal(false), error: wireErrorSchema }),
]);

export const liveInputSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("tap"), x: z.number(), y: z.number() }),
  z.strictObject({
    op: z.literal("touch"),
    phase: z.enum(["start", "move", "end", "cancel"]),
    points: z.array(z.strictObject({ x: z.number(), y: z.number() })).max(4),
  }),
  z.strictObject({ op: z.literal("text"), s: z.string().max(2048) }),
  z.strictObject({ op: z.literal("key"), k: z.string().max(16) }),
  z.strictObject({ op: z.literal("scroll"), dy: z.number() }),
  z.strictObject({ op: z.literal("blur"), seq: z.number().int() }),
  z.strictObject({
    op: z.literal("ack"),
    seq: z.number().int(),
    rtt: z.number(),
  }),
  z.strictObject({ op: z.literal("back") }),
  z.strictObject({ op: z.literal("close") }),
  // A file the person picked on their phone, for the chooser the page opened (decision FN4).
  z.strictObject({
    op: z.literal("file"),
    name: z.string().min(1).max(200),
    mediaType: z.string().min(1).max(200),
    data: z.base64(),
  }),
]);
export type LiveInput = z.infer<typeof liveInputSchema>;

/** A file as the wire carries it: its name, its type, and its bytes as base64. */
export const wireFileSchema = z.strictObject({
  name: z.string().min(1).max(200),
  mediaType: z.string().min(1).max(200),
  data: z.base64(),
});

/** Most calls are small. One that carries a file may be this big, base64 and all (FN2). */
export const maxCallBytes = 1_000_000;
export const maxFileCallBytes = 28_000_000;

/** A message down a live stream: a frame, or JSON. Kind byte, u32 length, payload. */
export const messageFrame = 1;
export const messageJson = 2;

export function packMessage(kind: number, payload: Uint8Array) {
  const out = new Uint8Array(5 + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, kind);
  view.setUint32(1, payload.byteLength);
  out.set(payload, 5);
  return out;
}

/** Splits a byte stream into messages, keeping what is left over for the next chunk. */
export class MessageReader {
  #buffer = new Uint8Array(0);

  push(chunk: Uint8Array) {
    const joined = new Uint8Array(this.#buffer.byteLength + chunk.byteLength);
    joined.set(this.#buffer, 0);
    joined.set(chunk, this.#buffer.byteLength);
    this.#buffer = joined;
    const out: { kind: number; payload: Uint8Array }[] = [];
    while (this.#buffer.byteLength >= 5) {
      const view = new DataView(
        this.#buffer.buffer,
        this.#buffer.byteOffset,
        this.#buffer.byteLength
      );
      const length = view.getUint32(1);
      if (this.#buffer.byteLength < 5 + length) break;
      out.push({
        kind: view.getUint8(0),
        payload: this.#buffer.slice(5, 5 + length),
      });
      this.#buffer = this.#buffer.slice(5 + length);
    }
    return out;
  }
}

export const liveJsonSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("focus"), focus: z.unknown() }),
  z.strictObject({ type: z.literal("signals"), signals: z.unknown() }),
  z.strictObject({ type: z.literal("notice"), notice: z.string() }),
  z.strictObject({
    type: z.literal("state"),
    pressedCommit: z
      .strictObject({ label: z.string(), origin: z.string() })
      .nullable(),
    personFilled: z.number().int().nonnegative(),
  }),
  z.strictObject({ type: z.literal("gone") }),
]);
export type LiveJson = z.infer<typeof liveJsonSchema>;

/** A port error as the wire carries it. */
export function errorToWire(error: Error | undefined) {
  if (error instanceof PortError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
    };
  }
  // A wait on the page that ran out is the driving adapter's own `BrowserPageTimeoutError`, a port
  // error above (BW35). An error merely named TimeoutError (the service's own call budget, an
  // abort's timeout) is the service's, and keeps the service's code.
  return {
    code: "browser.pod_failed",
    message: "The browser service failed that call.",
    retryable: false,
  };
}

/** Back into the error a caller can test for, by its code. */
export function errorFromWire(
  error: z.infer<typeof wireErrorSchema>,
  id: string
): PortError {
  switch (error.code) {
    case "browser.gone":
      return new BrowserGoneError(id);
    case "browser.held_by_person":
      return new BrowserHeldError();
    case "browser.busy":
      return new BrowserBusyError();
    // A key or typing, read from the port's own words alone (BW70).
    case "browser.focus_moved":
      return BrowserFocusMovedError.fromWords(error.message);
    // By its count and refs alone, read from the port's own words: never a word of the page's.
    case "browser.option_missing":
      return BrowserOptionMissingError.fromWords(error.message);
    // The port's own words, whatever the wire carried (BW34, BW35).
    case pageTimeoutCode:
      return new BrowserPageTimeoutError();
    case stepFailedCode:
      return new BrowserStepFailedError();
    case "browser.refused":
      return new BrowserRefusedError(
        error.message
          .replace(/^The browser will not open that: /u, "")
          .replace(/\.$/u, "")
      );
    default: {
      const carried = new PortError(error.code, error.message, {
        retryable: error.retryable,
      });
      // A field's block comes back as the error it was, by its code alone (BW27).
      const block = fieldBlockOf(carried);
      return block === undefined ? carried : new BrowserFieldError(block);
    }
  }
}
