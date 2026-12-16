import {
  MemoryDocumentConflictError,
  type MemoryDocumentBackend,
} from "eve/memory/file";
import { memoryToday, withoutEnded } from "@core/rights/memory";
import { db } from "@db";
import { withCodedFailure, withoutNul } from "@agent/lib/coded-failure";
import { afterMemoryWrite } from "@agent/lib/memory/search";
import type { SearchSubject } from "@agent/lib/memory/search";
import {
  readMemoryDocument,
  writeMemoryDocument,
  zoneOfWorkspace,
} from "@db/services/memory-documents";

/**
 * Keeps memory documents in the cell's database, so memory stays in its region. A document's
 * key is a digest nobody can work back from, so whose it is goes on the row beside it, and
 * that is how a deletion finds it. A fact past its end date is not read back from the day after
 * it ends on their own clock (MEM-LOCAL-DAY): the framework then writes the document without it,
 * and the purge makes that certain. With no owner to say where they are, the day is anywhere on
 * Earth's, so nothing is hidden, and then written away, early.
 *
 * Each write takes the vectors of any wording that left the document with it, before it returns,
 * and with `subject` (whose turn it is, for the market's gate) embeds the new ones after (WMS2).
 */
export function memoryBackendFor(
  workspaceId: string | undefined,
  subject?: SearchSubject
): MemoryDocumentBackend {
  return {
    async read({ key, signal }) {
      signal.throwIfAborted();
      const now = Date.now();
      const [row, zone] = await withCodedFailure(() =>
        Promise.all([
          readMemoryDocument(db, key),
          workspaceId === undefined
            ? undefined
            : zoneOfWorkspace(db, workspaceId, now),
        ])
      );
      return row
        ? {
            content: withoutEnded(row.content, memoryToday(now, zone)).document,
            version: String(row.version),
          }
        : null;
    },
    async write({ key, content, expectedVersion, signal }) {
      signal.throwIfAborted();
      const clean = withoutNul(content);
      const version = await withCodedFailure(() =>
        writeMemoryDocument(db, {
          key,
          content: clean,
          workspaceId,
          expectedVersion:
            expectedVersion === null ? null : Number(expectedVersion),
        })
      );
      if (version === undefined) throw new MemoryDocumentConflictError(key);
      await afterMemoryWrite({ key, content: clean, workspaceId, subject });
      return { content: clean, version: String(version) };
    },
  };
}

/** With no owner to say. Reading is all the same, and a write leaves its row as it was. */
export const postgresMemoryBackend = memoryBackendFor(undefined);

const conflictRetries = 8;

/**
 * One change to a document, as the framework makes its own: read, change, write if nobody else
 * has, and go round again if they have. Undefined when there is no document.
 */
export async function editMemoryDocument<
  Result extends { readonly document: string },
>(
  backend: MemoryDocumentBackend,
  key: string,
  signal: AbortSignal,
  edit: (content: string) => Result
): Promise<Result | undefined> {
  /* oxlint-disable eslint/no-await-in-loop -- Each try reads what the last one lost to. */
  for (let attempt = 0; ; attempt += 1) {
    const read = await backend.read({ key, signal });
    if (read === null) return undefined;
    const result = edit(read.content);
    if (result.document === read.content) return result;
    try {
      await backend.write({
        key,
        content: result.document,
        expectedVersion: read.version,
        signal,
      });
      return result;
    } catch (cause) {
      if (
        !MemoryDocumentConflictError.is(cause) ||
        attempt >= conflictRetries
      ) {
        throw cause;
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}
