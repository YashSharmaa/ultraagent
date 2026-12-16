/**
 * A hosted page's card picture, kept beside the page (decision PR1). It is drawn when the page is
 * sent and kept under the page's own blob name with `-card` after it, with a row of its own that
 * ends when the page does, so retention takes its bytes with the page's and erasure takes it with
 * everything made in the conversation (`madePrefixOf`). `GET /files/<token>/card.png` serves it to
 * whoever holds a link to the page, a link preview's fetcher included, and draws it there and then
 * for a page whose card was never kept.
 */
import { randomUUID } from "node:crypto";
import type { productionComposition } from "@compose/production";
import type { ControlPlane } from "@core/control-plane/types";
import type { StoredPage } from "@core/pages/model";
import type { Ctl } from "@core/ports/common";
import { db } from "@db";
import { createMadeFile } from "@db/services/files";
import type { MadeFileRow } from "@db/services/files";
import { logFailure } from "../messaging/trace";
import { drawPageCard } from "./picture";

type Stack = ReturnType<typeof productionComposition.stackFor>;

/** Where the card of the page kept at `blobKey` is kept: beside it, under the same prefix. */
function pageCardKey(blobKey: string) {
  return `${blobKey}-card`;
}

/** Keeps a page's card beside it, with a row that ends when the page does. Whether it was kept. */
export async function keepPageCard(input: {
  readonly stack: Pick<Stack, "blob">;
  readonly ctl: Ctl;
  readonly page: Pick<
    MadeFileRow,
    "blobKey" | "conversationId" | "userId" | "market" | "title" | "expiresAt"
  >;
  readonly bytes: Uint8Array;
}) {
  const key = pageCardKey(input.page.blobKey);
  try {
    await input.stack.blob.put(
      key,
      input.bytes,
      { mediaType: "image/png" },
      input.ctl
    );
    await createMadeFile(db, {
      id: randomUUID(),
      conversationId: input.page.conversationId,
      userId: input.page.userId,
      market: input.page.market,
      kind: "image",
      format: "png",
      title: input.page.title,
      name: "page-card.png",
      mediaType: "image/png",
      bytes: input.bytes.byteLength,
      blobKey: key,
      expiresAt: input.page.expiresAt,
    });
    return true;
  } catch (cause) {
    logFailure("page card kept", cause);
    await input.stack.blob.delete(key, input.ctl).catch(() => undefined);
    return false;
  }
}

/**
 * The page's kept card goes, so the next one is drawn from what the page says now, or nothing is
 * left of it where the page ends ("forget X", decision PR12). Whether none is left: false where one
 * is kept and could not be taken out.
 */
export async function dropPageCard(input: {
  readonly stack: Pick<Stack, "blob">;
  readonly ctl: Ctl;
  readonly blobKey: string;
}) {
  const key = pageCardKey(input.blobKey);
  try {
    if ((await input.stack.blob.get(key, input.ctl)) === undefined) return true;
    await input.stack.blob.delete(key, input.ctl);
    return true;
  } catch (cause) {
    logFailure("page card dropped", cause);
    return false;
  }
}

/** Draws in flight, by page, so two fetches of one card draw it once. */
const drawing = new Map<string, Promise<Uint8Array | undefined>>();

/**
 * The card for a page row, as kept, or drawn now and kept where it never was. Undefined where no
 * browser of ours can draw it.
 */
export async function pageCardFor(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly plane: ControlPlane;
  readonly row: MadeFileRow;
  readonly page: StoredPage;
}): Promise<Uint8Array | undefined> {
  const { stack, ctl, row } = input;
  const kept = await stack.blob.get(pageCardKey(row.blobKey), ctl);
  if (kept) return kept;
  const inFlight = drawing.get(row.id);
  if (inFlight) return inFlight;
  const drawn = (async () => {
    const card = await drawPageCard(
      stack,
      ctl,
      input.plane,
      input.page,
      row.market
    );
    if (!card) return undefined;
    await keepPageCard({ stack, ctl, page: row, bytes: card.bytes });
    return card.bytes;
  })().finally(() => {
    drawing.delete(row.id);
  });
  drawing.set(row.id, drawn);
  return drawn;
}
