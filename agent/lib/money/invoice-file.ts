/**
 * The invoice's own PDF on its chaser (F93, decision CWK8). The file is the one we made and kept
 * when the invoice was made (`keepMadeFile`), found by the invoice's own row and only theirs, and
 * its bytes are checked against the hash the invoice kept, so what goes is exactly what they were
 * sent in the chat. Its name is in the chaser's question, so their yes is to the file too, and a
 * file that cannot be read back as kept means nothing goes, rather than a mail without it.
 */
import { createHash } from "node:crypto";
import type { productionComposition } from "@compose/production";
import type { ChaserInvoice } from "@core/money/chasers";
import type { Ctl } from "@core/ports/common";
import type { MailOutgoingAttachment } from "@core/ports/mail";
import { db } from "@db";
import { madeFileOfUser } from "@db/services/files";
import type { InvoiceRow } from "@db/services/money";

type Stack = ReturnType<typeof productionComposition.stackFor>;

/** The kept PDF's row, while it is kept and theirs. Undefined where there is none. */
export async function invoicePdfOf(invoice: InvoiceRow) {
  const id = invoice.madeFileId;
  if (id === null) return undefined;
  return madeFileOfUser(db, {
    id,
    userId: invoice.userId,
    now: new Date(),
  }).catch(() => undefined);
}

/** What a chaser says, from the invoice's own row and the name of the file it carries. */
export function chaserOf(
  invoice: InvoiceRow,
  pdf: Awaited<ReturnType<typeof invoicePdfOf>>
): ChaserInvoice {
  return {
    number: invoice.number,
    client: invoice.client.name,
    clientEmail: invoice.client.email,
    totalMinor: invoice.totalMinor,
    currency: invoice.currency,
    issuedOn: invoice.issuedOn,
    dueOn: invoice.dueOn,
    sellerName: invoice.seller.name,
    sellerUpi: invoice.seller.upi,
    attachment: pdf?.name,
  };
}

/** The PDF's bytes as kept, or undefined when they are gone or are not what was made. */
export async function invoiceAttachment(input: {
  readonly invoice: InvoiceRow;
  readonly pdf: NonNullable<Awaited<ReturnType<typeof invoicePdfOf>>>;
  readonly stack: Pick<Stack, "blob">;
  readonly ctl: Ctl;
}): Promise<MailOutgoingAttachment | undefined> {
  const bytes = await input.stack.blob
    .get(input.pdf.blobKey, input.ctl)
    .catch(() => undefined);
  if (!bytes) return undefined;
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (input.invoice.fileSha256 !== null && sha !== input.invoice.fileSha256) {
    return undefined;
  }
  return {
    filename: input.pdf.name,
    mediaType: input.pdf.mediaType,
    bytes,
  };
}
