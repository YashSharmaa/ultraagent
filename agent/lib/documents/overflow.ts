/**
 * A reply with far more left over than a page holds goes out as its first page and a file with all
 * of it, instead of asking whether they want the rest. The file is made and read back before the
 * page goes, so the page only says the rest is in a file when there is one.
 */
import { productionComposition } from "@compose/production";
import {
  answerBlocks,
  overflowWordsForAFile,
  wordCount,
} from "@core/documents/long-answer";
import type { RenderedDocument } from "@core/ports/document";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import type { TurnAttributes } from "../messaging/attributes";
import { logFailure } from "../messaging/trace";
import type { KeptFile } from "./files";
import { fileLabel, keepMadeFile, sendMadeFile } from "./files";

export interface OverflowFile {
  readonly file: RenderedDocument;
  readonly kept: KeptFile | undefined;
}

function ctlOf(turn: TurnAttributes, ms: number) {
  return {
    market: turn.market,
    signal: AbortSignal.timeout(ms),
    correlationHash: turn.subjectHash,
    trace: turn.traceId
      ? { traceId: turn.traceId, turnKey: turn.turnKey }
      : undefined,
  };
}

/** The whole reply as a PDF, when what is left over is worth one. Undefined otherwise. */
export async function overflowFile(
  turn: TurnAttributes,
  text: string,
  overflow: string
): Promise<OverflowFile | undefined> {
  if (wordCount(overflow) < overflowWordsForAFile) return undefined;
  try {
    const stack = productionComposition.stackFor(turn.market);
    const { plane } = await productionComposition.source.effective();
    const createdAt = Date.now();
    const title = `${plane.product.name}, ${new Date(createdAt).toISOString().slice(0, 10)}`;
    const file = await stack.document.render(
      {
        spec: { format: "pdf", title, blocks: answerBlocks(text) },
        author: plane.product.name,
        createdAt,
        label: fileLabel(plane, turn.market),
      },
      ctlOf(turn, 10_000)
    );
    const back = await stack.document.readBack(
      { format: file.format, bytes: file.bytes },
      ctlOf(turn, 10_000)
    );
    // Its last words have to be in it, or it is not the whole reply.
    const tail = overflow
      .trim()
      .split(/\s+/u)
      .slice(-4)
      .join(" ")
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "");
    if (
      !back.text
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/gu, "")
        .includes(tail)
    )
      return undefined;
    const userId = await conversationUserId(db, turn.conversationId);
    const kept = userId
      ? await keepMadeFile({
          stack,
          ctl: ctlOf(turn, 10_000),
          conversationId: turn.conversationId,
          userId,
          market: turn.market,
          kind: "document",
          file,
          title,
        })
      : undefined;
    return { file, kept };
  } catch (cause) {
    logFailure("overflow file", cause);
    return undefined;
  }
}

export async function sendOverflowFile(
  turn: TurnAttributes,
  made: OverflowFile,
  partId: string
) {
  try {
    await sendMadeFile({
      stack: productionComposition.stackFor(turn.market),
      ctl: ctlOf(turn, 60_000),
      conversation: turn.conversation,
      file: made.file,
      kept: made.kept,
      idempotencyKey: `${turn.turnKey}:overflow:${partId}`,
      // The rest of this reply, which belongs where the reply is: never moved to a store.
      toStore: false,
    });
  } catch (cause) {
    logFailure("overflow file send", cause);
  }
}
