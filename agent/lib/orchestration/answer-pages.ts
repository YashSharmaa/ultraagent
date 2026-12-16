/**
 * A job's answer has reached them: the pages its workers read are kept as listed on the turn that
 * started it (decision PPR7), so "the picture from that article" opens the article the job read,
 * at exactly its address, on the turns after it. Read before delivery deletes the job's evidence.
 * A read or a write that fails costs only that: the next turn is gated as before.
 */
import { db } from "@db";
import { evidenceOfTask } from "@db/services/tasks";
import { logFailure } from "@agent/lib/messaging/trace";
import { noteJobAnswerPages } from "@agent/lib/messaging/listed";

export async function keepAnswerPages(
  root: { readonly id: string; readonly originTurnKey: string | null },
  workers: readonly { readonly id: string }[]
) {
  try {
    const ids = [...new Set([root.id, ...workers.map(({ id }) => id)])];
    const evidence = (
      await Promise.all(ids.map((id) => evidenceOfTask(db, id)))
    ).flat();
    await noteJobAnswerPages(
      root.originTurnKey,
      evidence.flatMap(({ kind, url }) =>
        kind === "page" && url !== undefined ? [url] : []
      )
    );
  } catch (cause) {
    logFailure("answer pages", cause);
  }
}
