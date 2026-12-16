/**
 * What an adapter made that its vendor keeps, recorded by the vendor's own id so a job can delete
 * it there (round 3d, decisions DVC1 to DVC4). A vendor with no zero retention for us keeps every
 * speech, transcript, sound and song in the account's history until it is deleted, and the
 * founders use the same account themselves. So the record is the only list the job ever works
 * from: an item is deleted by the id it came back with, read back by that id, and nothing else in
 * the account is ever listed, read or deleted.
 *
 * A record holds the vendor, the kind, the vendor's id, which of its environments holds it and
 * when it was made. Never a word, a sound, a person or a conversation.
 */

/** Everything an adapter makes that a vendor may keep. */
export const vendorItemKinds = [
  "speech",
  "transcript",
  "sound",
  "music",
  "isolation",
] as const;
export type VendorItemKind = (typeof vendorItemKinds)[number];

/** One thing made at a vendor, as its adapter saw it come back. */
export interface MadeAtVendor {
  /** The adapter family that made it, such as "elevenlabs". */
  readonly vendor: string;
  readonly kind: VendorItemKind;
  /**
   * The vendor's own id for it. Undefined where the vendor gave none back, which no job can
   * delete: it is still recorded, so the report counts it as kept and the doctor says so.
   */
  readonly ref: string | undefined;
  /** Which of the vendor's environments holds it, by the adapter's name for it ("default"). */
  readonly place: string;
  readonly madeAt: number;
}

/**
 * Where an adapter reports what it made. The composition owns it and writes the row; a write that
 * fails never fails the call that made the item, and is the composition's to report.
 */
export interface VendorItemSink {
  made(item: MadeAtVendor): void;
}

/**
 * What came of deleting one item:
 * - `deleted`: the vendor said so, and reading it back by its id finds nothing.
 * - `absent`: the vendor has nothing by that id, before or after. A vendor writes its history a
 *   moment after the call returns, so this means gone only once the item is old enough
 *   (`clearingOf` in `core/vendor-items/clearing.ts`).
 * - `failed`: anything else, such as a refused key, a 5xx or no answer. Tried again later.
 * - `unsupported`: the vendor gives no way to delete this kind by its id. It stays recorded, as
 *   kept, so the report and the doctor go on counting it.
 * - `by_hand`: someone cleared it on the vendor's own website and said so with
 *   `pnpm ctl vendor-items cleared` (the sound round, SNA5). No forgetter returns it, and nothing
 *   is sent to the vendor to write it.
 */
export const forgetOutcomes = [
  "deleted",
  "absent",
  "failed",
  "unsupported",
  "by_hand",
] as const;
export type ForgetOutcome = (typeof forgetOutcomes)[number];

/** One recorded item, as the job hands it to the adapter that deletes it. */
export interface ItemToForget {
  readonly kind: VendorItemKind;
  readonly ref: string;
  readonly place: string;
}

/**
 * Deletes what its adapter made, one item at a time and by its own id. It never lists the
 * account's history and never reads an item by anything but the id it is handed.
 */
export interface VendorItemForgetter {
  readonly kinds: readonly VendorItemKind[];
  forget(item: ItemToForget, signal: AbortSignal): Promise<ForgetOutcome>;
}
