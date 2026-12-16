/**
 * An answer's body read whole or not at all (RLY9): every byte up to a cap, or a failure past it,
 * never a body cut short and handed on as whole. Lifted from the page reader's own `readAll`
 * (`adapters/page-read/own-reader/port.ts`), so the connection service's wire, our own mail,
 * calendar and files connectors and the page reader read a body the same way. A length the answer
 * declares past the cap fails before a byte is read; a body that runs past it stops being read at
 * the chunk that crossed it, and what was read goes with the failure.
 *
 * The caps are `vendorCalls.answerBytes` and `appCatalogue.pageAnswerBytes` in
 * `config/settings.ts`, handed to an adapter through its deps (`VendorCallPolicy.answerBytes`).
 */
import type { JsonValue } from "../control-plane/types";
import { PortError } from "./common";
import type { VendorCallPolicy } from "./common";
import { BoundedJsonReader } from "./json-bounded";
import type { JsonScan } from "./json-bounded";
import { isJsonValue } from "./json-walk";

/**
 * The cap where no deps give one (a test, a script): the same as `vendorCalls.answerBytes` in
 * `config/settings.ts`, which a running server hands every adapter.
 */
export const answerBytesDefault = 8 * 1024 * 1024;

/** The one cap on an answer's body for an adapter built with these deps. */
export function answerCapOf(policy: VendorCallPolicy | undefined) {
  const cap = policy?.answerBytes;
  return cap !== undefined && Number.isFinite(cap) && cap > 0
    ? Math.floor(cap)
    : answerBytesDefault;
}

/**
 * An answer larger than one read takes, as a typed failure. `code` is the caller's closed code
 * (`connector.too_large`, `apps.too_large`, `mail.too_large`); never retried, since the same ask
 * brings back the same size.
 */
export class AnswerTooLargeError extends PortError {
  readonly maxBytes: number;

  constructor(code: string, message: string, maxBytes: number) {
    super(code, message, { retryable: false });
    this.name = "AnswerTooLargeError";
    this.maxBytes = maxBytes;
  }
}

/** What a caller says when a body is past its cap: its closed code and its own words. */
export interface TooLarge {
  readonly code: string;
  readonly message: string;
}

/** Every byte, or a failure past the cap: a body cut short is not the body. */
export async function readAllBytes(
  response: Response,
  maxBytes: number,
  tooLarge: TooLarge,
  /** Told the size it read, or how far past the cap it got (`Ctl.noteAnswerBytes`, RLY54). */
  noteBytes?: (bytes: number) => void
): Promise<Uint8Array> {
  const fail = (seen: number) => {
    noteBytes?.(seen);
    return new AnswerTooLargeError(tooLarge.code, tooLarge.message, maxBytes);
  };
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw fail(declared);
  }
  if (!response.body) {
    noteBytes?.(0);
    return new Uint8Array(0);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  /* oxlint-disable eslint/no-await-in-loop -- A body is read one chunk at a time. */
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw fail(size);
    }
    chunks.push(value);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  noteBytes?.(size);
  const only = chunks.length === 1 ? chunks[0] : undefined;
  // One chunk that is its own whole buffer is handed on as it is, with no second copy.
  if (only?.byteOffset === 0 && only.byteLength === only.buffer.byteLength) {
    return only;
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return whole;
}

/** Every byte as UTF-8 text, as `response.text()` reads it, or a failure past the cap. */
export async function readAllText(
  response: Response,
  maxBytes: number,
  tooLarge: TooLarge,
  noteBytes?: (bytes: number) => void
): Promise<string> {
  return new TextDecoder().decode(
    await readAllBytes(response, maxBytes, tooLarge, noteBytes)
  );
}

/**
 * Every byte read as JSON, or undefined where the body is not JSON (empty, or an error page), as
 * `response.json().catch(() => undefined)` reads it; past the cap, the failure, never undefined,
 * so an answer too large to read is never taken for one with nothing in it. A body that breaks off
 * as it is read (its connection dropped, its time ran out) fails as `broken` where the caller
 * names one (RLY62): the caller's own closed code, never a raw stream error.
 */
export async function readAllJson(
  response: Response,
  maxBytes: number,
  tooLarge: TooLarge,
  noteBytes?: (bytes: number) => void,
  broken?: TooLarge
): Promise<JsonValue | undefined> {
  const text = await readAllText(response, maxBytes, tooLarge, noteBytes).catch(
    (cause: unknown) => {
      if (broken === undefined || cause instanceof AnswerTooLargeError) {
        throw cause;
      }
      throw new PortError(broken.code, broken.message, {
        cause,
        retryable: false,
      });
    }
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  // Checked in place, with no copy: what `JSON.parse` makes always is (RLY1).
  return isJsonValue(parsed) ? parsed : undefined;
}

/**
 * An answer read as JSON whole where it fits the cap, as `readAllJson` reads it; past the cap, read
 * on as it streams to its end, keeping its first part (`BoundedJsonReader`, RLY61), with every key
 * and the head of every text told to `scan`. Only an answer past `scanBytes` fails as too large:
 * memory held past the cap is what is kept, never the answer. `cut` says something was left out.
 */
export async function readJsonKeepingFirst(
  response: Response,
  options: {
    readonly maxBytes: number;
    /** Past this the answer is read no further, and fails as too large. */
    readonly scanBytes: number;
    /** How much of an answer past the cap is kept, in characters. */
    readonly keepChars: number;
    readonly scan: JsonScan;
    readonly tooLarge: TooLarge;
    readonly noteBytes?: ((bytes: number) => void) | undefined;
  }
): Promise<{ readonly value: JsonValue | undefined; readonly cut: boolean }> {
  const { maxBytes, scanBytes, tooLarge, noteBytes } = options;
  const fail = (seen: number) => {
    noteBytes?.(seen);
    return new AnswerTooLargeError(tooLarge.code, tooLarge.message, scanBytes);
  };
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > scanBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw fail(declared);
  }
  if (!response.body) {
    noteBytes?.(0);
    return { value: undefined, cut: false };
  }
  const reader = response.body.getReader();
  let held: Uint8Array[] = [];
  let size = 0;
  let streaming:
    | { readonly json: BoundedJsonReader; readonly text: TextDecoder }
    | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- A body is read one chunk at a time. */
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > scanBytes) {
      await reader.cancel().catch(() => undefined);
      throw fail(size);
    }
    if (streaming === undefined) {
      held.push(value);
      if (size <= maxBytes) continue;
      // Past the cap: what was held is read into the first part, and let go.
      streaming = {
        json: new BoundedJsonReader(options.keepChars, options.scan),
        text: new TextDecoder(),
      };
      const pieces = held;
      held = [];
      for (const piece of pieces) {
        streaming.json.push(streaming.text.decode(piece, { stream: true }));
      }
      continue;
    }
    if (!streaming.json.push(streaming.text.decode(value, { stream: true }))) {
      // No JSON: nothing more of it is worth reading.
      await reader.cancel().catch(() => undefined);
      noteBytes?.(size);
      return { value: undefined, cut: false };
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  noteBytes?.(size);
  if (streaming !== undefined) {
    streaming.json.push(streaming.text.decode());
    return streaming.json.end();
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const piece of held) {
    whole.set(piece, at);
    at += piece.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(whole));
  } catch {
    return { value: undefined, cut: false };
  }
  return { value: isJsonValue(parsed) ? parsed : undefined, cut: false };
}
