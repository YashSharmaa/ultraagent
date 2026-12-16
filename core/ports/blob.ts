import { PortError } from "./common";
import type { Ctl } from "./common";

/**
 * Where bytes live for a short while: attachments on their way to the model. Every
 * replica has to reach the same store, so a key means the same thing on all of them.
 *
 * A key is a flat name, never a path. Anything that could mean something to a
 * filesystem or a URL is refused here, before an adapter sees it, and an adapter checks
 * again. Lower case letters, digits, `_` and `-`, in segments joined by `/`.
 */
const blobKeyPattern = /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/u;
const maxBlobKeyChars = 512;

export function isBlobKey(key: string) {
  return key.length <= maxBlobKeyChars && blobKeyPattern.test(key);
}

export function assertBlobKey(key: string) {
  if (!isBlobKey(key)) {
    // The key itself stays out of the message: it can carry whatever a caller passed.
    throw new PortError("blob.invalid_key", "This is not a valid blob key.");
  }
}

/** A prefix is a key that stands for everything beneath it, so it has the same shape. */
export function blobPrefixOf(prefix: string) {
  assertBlobKey(prefix);
  return `${prefix}/`;
}

export interface BlobEntry {
  readonly key: string;
  readonly bytes: number;
  /** Epoch ms. */
  readonly modifiedAt: number;
}

export interface BlobPutOptions {
  readonly mediaType?: string | undefined;
}

export interface BlobPort {
  /** Overwrites. Either the whole object lands or none of it. */
  put(
    key: string,
    bytes: Uint8Array,
    options: BlobPutOptions,
    ctl: Ctl
  ): Promise<void>;
  /** Undefined only when there is no such object. An outage throws. */
  get(key: string, ctl: Ctl): Promise<Uint8Array | undefined>;
  /** Fine when there is nothing there. */
  delete(key: string, ctl: Ctl): Promise<void>;
  /** Everything beneath a prefix, which names whole segments. */
  list(prefix: string, ctl: Ctl): Promise<readonly BlobEntry[]>;
  /** Removes everything beneath a prefix and says how much that was. Safe to repeat. */
  deletePrefix(prefix: string, ctl: Ctl): Promise<number>;
  /**
   * One object copied to another key inside the store, its bytes never passing through this
   * process, whatever its size (a legal hold's `held/` copy, C3A5). Overwrites. An object that is
   * not there throws `blob.not_found`.
   */
  copy(from: string, to: string, ctl: Ctl): Promise<void>;
}
