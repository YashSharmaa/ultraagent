/**
 * The signed approval record for each mandate, payment and refund (decision PM5): what was approved,
 * by whom, when, against which mandate, and what happened. Ed25519 under the ledger's key, over a
 * text that starts with its own prefix, and chained per person by the previous record's hash, so
 * an edited or removed record shows. A token id is the most it says about how they paid.
 */
import { canonicalOf } from "./canonical";
import type { PaymentCrypto } from "./canonical";
import { refuseCardData } from "./card-check";
import type { ApprovalRecord, SignedRecord } from "./types";

const prefix = "payment-approval-v1\n";

function recordSignedText(record: ApprovalRecord) {
  return `${prefix}${canonicalOf(record)}`;
}

export function signRecord(
  crypto: PaymentCrypto,
  record: ApprovalRecord
): SignedRecord {
  refuseCardData(record, "record");
  const text = recordSignedText(record);
  return {
    record,
    hash: crypto.digest(text),
    keyId: crypto.keyId,
    signature: crypto.sign(text),
  };
}

export type RecordProblem =
  | { readonly at: number; readonly problem: "signature" }
  | { readonly at: number; readonly problem: "hash" }
  | { readonly at: number; readonly problem: "chain" };

/** Every problem with one person's records, in order. Empty means each is signed and in its place. */
export function verifyRecords(
  crypto: PaymentCrypto,
  records: readonly SignedRecord[]
): readonly RecordProblem[] {
  const problems: RecordProblem[] = [];
  let previous: string | null = null;
  records.forEach((signed, at) => {
    const text = recordSignedText(signed.record);
    if (crypto.digest(text) !== signed.hash)
      problems.push({ at, problem: "hash" });
    if (!crypto.verify(text, signed.signature, signed.keyId)) {
      problems.push({ at, problem: "signature" });
    }
    if (signed.record.prevHash !== previous)
      problems.push({ at, problem: "chain" });
    previous = signed.hash;
  });
  return problems;
}
