/**
 * Deleting what this adapter made at ElevenLabs, by the id it came back with (round 3d, decisions
 * DVC1 to DVC3), read on 2026-11-17:
 *
 * - An isolation: `DELETE /v1/audio-isolation/history/{id}` ("deletes a specific audio isolation
 *   history item and the associated media files", ElevenLabs' API reference). Unlike speech, that
 *   delete is not idempotent: on the account on 2026-11-17 it answered 204, and the same delete
 *   again 404 `audio_isolation_history_item_not_found` (the sound round's probe c). So the second
 *   delete is the read-back: `deleted` only on a 2xx and then a 404, `failed` if the second still
 *   finds it, and a first 404 is `absent`, which clears only an item old enough (SNA4).
 * - A sound effect or a song: ElevenLabs' history reference says "Music and SFX generations are not
 *   included and cannot currently be retrieved via the API", and no call deletes either. A sound
 *   effect comes back with no id at all, and a song only with `song-id`. So both are
 *   `unsupported`: they stay recorded as kept until someone clears them by hand on the vendor's
 *   website and says so (`pnpm ctl vendor-items cleared`), which the operator's attestation
 *   accepts (SNA5).
 *
 * It never lists anything in the account, which its owner may use for other work too.
 */
import type { AdapterDeps } from "@core/ports/common";
import type {
  ForgetOutcome,
  VendorItemForgetter,
} from "@core/ports/vendor-items";
import { hostOfPlace } from "./port";

const forgetCallMs = 20_000;

export function createElevenlabsSoundForgetter(
  deps: AdapterDeps
): VendorItemForgetter {
  return {
    kinds: ["sound", "music", "isolation"],
    async forget(item, signal): Promise<ForgetOutcome> {
      if (item.kind !== "isolation") return "unsupported";
      const host = hostOfPlace(item.place);
      const key = deps.env.ELEVENLABS_API_KEY;
      if (host === undefined || !key) return "failed";
      const remove = async () => {
        const answer = await deps.fetch(
          `https://${host}/v1/audio-isolation/history/${encodeURIComponent(item.ref)}`,
          {
            method: "DELETE",
            headers: { "xi-api-key": key },
            signal: AbortSignal.any([
              signal,
              AbortSignal.timeout(forgetCallMs),
            ]),
          }
        );
        await answer.body?.cancel();
        return answer.status;
      };
      try {
        const first = await remove();
        if (first === 404) return "absent";
        if (first < 200 || first >= 300) return "failed";
        // The read-back: gone only if the same delete now finds nothing.
        return (await remove()) === 404 ? "deleted" : "failed";
      } catch {
        return "failed";
      }
    },
  };
}
