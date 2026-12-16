/**
 * A file's own bytes written inline into a request or an answer (OLK3): Graph's `contentBytes`, or
 * the `content_bytes` a catalogue action takes or returns, at any depth. Neither the relay nor an
 * app's action ever carries one: files are refused on these routes, and a result holding one is
 * handed over to nobody (the cold review's inline-bytes finding).
 */
import type { JsonValue } from "@core/control-plane/types";
import { holdsJsonKey } from "@core/ports/json-walk";

const fileBytesKeys: ReadonlySet<string> = new Set([
  "contentbytes",
  "content_bytes",
]);

/** Whether one key, at any depth, names a file's bytes: for a read that streams (RLY61). */
export function isFileBytesKey(key: string) {
  return fileBytesKeys.has(key.toLowerCase());
}

/** One walk over the value as it is, never a copy of each level (RLY2). */
export function carriesFileBytes(value: JsonValue | undefined): boolean {
  return holdsJsonKey(value, fileBytesKeys);
}
