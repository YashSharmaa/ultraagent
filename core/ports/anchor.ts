/**
 * Somewhere the database's owner cannot rewrite. A hash chain in the same database can be
 * recomputed by anyone who can write to it, so a signed checkpoint goes here each hour
 * (decision 28). What is stored is a hash and a count, with nothing about anyone in it, and the
 * list of deletions that outlives a restore (decision RBA1): random ids and keyed hashes, never a
 * number, a name or a word.
 */
import type { Ctl } from "./common";

export interface AnchorReceipt {
  readonly key: string;
  /** When the store itself will let this be removed. Absent when the store promises nothing. */
  readonly lockedUntil?: string | undefined;
}

export interface AnchorPort {
  /**
   * Stores a document under a key that must not exist yet. Writing the same key twice is a
   * refusal, even with the same bytes, because a store that allows it can be overwritten.
   */
  put(
    key: string,
    document: Uint8Array,
    options: { readonly retainUntil: string },
    ctl: Ctl
  ): Promise<AnchorReceipt>;
  get(key: string, ctl: Ctl): Promise<Uint8Array | undefined>;
  /** Every key under a prefix, in order. */
  list(prefix: string, ctl: Ctl): Promise<readonly string[]>;
}
