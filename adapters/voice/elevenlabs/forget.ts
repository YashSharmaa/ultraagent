/**
 * Deleting what this adapter made at ElevenLabs, one item at a time and by the id it came back
 * with (round 3d, decisions DVC1 to DVC3), read on 2026-11-17 and tried on the account that day:
 *
 * - Speech: `DELETE /v1/history/{history_item_id}` answers `{"status":"ok"}`, and the item is
 *   written a moment after the speech returns (about 3 s on 2026-11-17), so before then the same
 *   call answers 404 `history_item_not_found`. `GET /v1/history/{id}` reads it back: 200 while it
 *   is kept, and 400 or 404 "not found" once it is gone.
 * - Transcripts: `DELETE /v1/speech-to-text/transcripts/{transcription_id}` answers 200, and
 *   `GET` of the same path answers 404 once it is gone.
 *
 * It never calls `GET /v1/history` or any other list, and never reads an item by anything but the
 * id it is handed, because the founders use the same account for their own work.
 */
import type { AdapterDeps } from "@core/ports/common";
import type {
  ForgetOutcome,
  ItemToForget,
  VendorItemForgetter,
} from "@core/ports/vendor-items";
import { hostOfPlace } from "./port";

/** One delete, or one read back, waits this long at most. */
const forgetCallMs = 20_000;

/** The path one kept item is deleted and read back at, or nothing for a kind this is not for. */
function pathOf(item: ItemToForget) {
  const ref = encodeURIComponent(item.ref);
  if (item.kind === "speech") return `/v1/history/${ref}`;
  if (item.kind === "transcript")
    return `/v1/speech-to-text/transcripts/${ref}`;
  return undefined;
}

/**
 * Whether an answer says nothing is kept by that id: a 404, or the 400 the history answers for an
 * id it no longer has ("A history item with ID ... was not found on the server").
 */
async function saysNotFound(response: Response) {
  if (response.status === 404) {
    await response.body?.cancel();
    return true;
  }
  if (response.status !== 400) {
    await response.body?.cancel();
    return false;
  }
  const text = (await response.text()).slice(0, 2000).toLowerCase();
  return text.includes("not_found") || text.includes("not found");
}

export function createElevenlabsVoiceForgetter(
  deps: AdapterDeps
): VendorItemForgetter {
  async function send(
    method: "DELETE" | "GET",
    url: string,
    signal: AbortSignal
  ) {
    return deps.fetch(url, {
      method,
      headers: { "xi-api-key": deps.env.ELEVENLABS_API_KEY ?? "" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(forgetCallMs)]),
    });
  }

  /** Read back by its own id: gone only when the vendor says it has nothing by it. */
  async function goneAfter(url: string, signal: AbortSignal) {
    const back = await send("GET", url, signal);
    return saysNotFound(back);
  }

  return {
    kinds: ["speech", "transcript"],
    async forget(item, signal): Promise<ForgetOutcome> {
      const path = pathOf(item);
      if (path === undefined) return "unsupported";
      const host = hostOfPlace(item.place);
      if (host === undefined || !deps.env.ELEVENLABS_API_KEY) return "failed";
      const url = `https://${host}${path}`;
      try {
        const deleted = await send("DELETE", url, signal);
        if (deleted.ok) {
          await deleted.body?.cancel();
          return (await goneAfter(url, signal)) ? "deleted" : "failed";
        }
        if (await saysNotFound(deleted)) {
          return (await goneAfter(url, signal)) ? "absent" : "failed";
        }
        return "failed";
      } catch {
        // No answer, or a refused connection: kept until a later try says otherwise.
        return "failed";
      }
    },
  };
}
