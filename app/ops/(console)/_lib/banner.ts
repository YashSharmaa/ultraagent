import { cache } from "react";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { firingAlerts } from "@db/services/alerts";

/**
 * What the console's frame says while an alert page fires (decision OV13). Each page opens with
 * `openOperatorView`, which fills this for its own request before anything renders, so the frame
 * reads it at once: the content policy on `/ops` lets no script move a late part into place.
 */
interface FiringPages {
  pages: readonly { readonly rule: string; readonly scope: string }[];
}

export const firingBanner = cache((): FiringPages => ({ pages: [] }));

export async function primeFiringBanner() {
  try {
    const firing = await firingAlerts(db);
    firingBanner().pages = firing.flatMap((row) =>
      row.firing === "page" ? [{ rule: row.rule, scope: row.scope }] : []
    );
  } catch (cause) {
    // No banner is better than no page: the alert job pages the founders on its own.
    console.error(`[ops] banner not read: ${errorTagOf(cause)}`);
  }
}
