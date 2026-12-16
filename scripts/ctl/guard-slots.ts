/**
 * The doctor's check of a local guard host against the screen's queue (decision BOV15), for a
 * deployment that went back to the local helpers (`LOCAL_HELPER_MODELS=1`, LL2). With
 * `features.screenQueue` on in a market, a process sends its guard at most
 * `contentScreenConfig.guardSlots` checks at once (BOD10). A host with fewer slots queues the rest
 * itself while their timeout runs, which is what left phase A's concurrent page reads unscreened,
 * so the queue would then cap nothing. The hosted guard has no slots to count, and no lane starts a
 * local one any more (LHG6), so this is the one place left that asks.
 */
import { z } from "zod";
import { contentScreenConfig } from "@config/settings";
import { featureOnIn } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";

/**
 * How many slots a guard host says it has: llama.cpp's server answers `/props` with
 * `total_slots`. Undefined when it does not answer, or does not say.
 */
const hostProps = z.looseObject({ total_slots: z.int().positive() });

export async function guardHostSlots(
  url: string,
  fetcher: typeof fetch = fetch
) {
  try {
    const answer = await fetcher(`${url.replace(/\/+$/u, "")}/props`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!answer.ok) return undefined;
    const props = hostProps.safeParse(await answer.json());
    return props.success ? props.data.total_slots : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why the guard at `LOCAL_GUARD_URL` cannot hold the screen's queue, or undefined when it can,
 * when no market has the queue on (nothing is asked then, so a doctor as shipped probes nothing),
 * or when no local guard is set (the queue only shares that guard's slots).
 */
export async function guardSlotsProblem(input: {
  readonly plane: ControlPlane;
  readonly guardUrl: string | undefined;
  readonly fetcher: typeof fetch;
}) {
  const queued = Object.keys(input.plane.markets).filter((market) =>
    featureOnIn(input.plane, market, "screenQueue")
  );
  if (queued.length === 0) return undefined;
  if (input.guardUrl === undefined || input.guardUrl === "") return undefined;
  const wanted = contentScreenConfig.guardSlots;
  const slots = await guardHostSlots(input.guardUrl, input.fetcher);
  const where = `features.screenQueue is on in ${queued.join(", ")}`;
  if (slots === undefined) {
    return `content_screen.guard_slots_unknown: ${where}, and the guard at LOCAL_GUARD_URL does not say how many slots it has (/props), so nothing shows it reads ${String(wanted)} checks at once. Start its llama-server with --parallel ${String(wanted)}.`;
  }
  if (slots >= wanted) return undefined;
  return `content_screen.guard_slots: ${where}, which sends the guard ${String(wanted)} checks at once (contentScreenConfig.guardSlots), and the guard at LOCAL_GUARD_URL has ${String(slots)} slots, so it queues the rest while their timeout runs. Start its llama-server with --parallel ${String(wanted)} or more.`;
}

/**
 * The switch back to the local helper models with no guard host named (KG3): every read would go
 * to the adapter's default address, where the host was stopped by hand after v0.27.0 (L4), so
 * nothing would be screened and every read would be held. Undefined when the switch is off or a
 * host is named. Names only, never a value.
 */
export function localGuardUnnamed(
  readEnv: (name: string) => string | undefined
) {
  if (readEnv("LOCAL_HELPER_MODELS")?.trim() !== "1") return undefined;
  if ((readEnv("LOCAL_GUARD_URL")?.trim() ?? "") !== "") return undefined;
  return "content_screen.local_guard_unnamed: LOCAL_HELPER_MODELS=1 puts the guard, memory search and the page reader on the local models, and LOCAL_GUARD_URL names no guard host, so every read would wait on 127.0.0.1:61401 and be held unscreened if nothing answers there. Start the hosts and name them, or leave LOCAL_HELPER_MODELS empty.";
}
