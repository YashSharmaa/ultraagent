import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import {
  activityOfPerson,
  memoryDayOf,
  memoryOfPerson,
} from "@db/services/memory-page";
import {
  requireRequestScope,
  UnauthenticatedError,
} from "@web/auth/request-scope";

/**
 * A copy of what the memory page shows, as a file (decision MS1): every entry with its kind, end
 * date and earlier wordings, and what was done with how each approval went. Its own confirmed
 * session only, and no document key leaves in it. Everything held is still `export_my_data`'s.
 */
export async function GET() {
  const scope = await requireRequestScope().catch((cause: unknown) => {
    if (cause instanceof UnauthenticatedError) return undefined;
    throw cause;
  });
  if (!scope) {
    return new Response(null, {
      status: 303,
      headers: { location: "/vault/expired" },
    });
  }
  try {
    const now = new Date();
    // Their own today, for the lines still good on their clock and the file's name (MEM-LOCAL-DAY).
    const today = await memoryDayOf(db, scope, now.getTime());
    const [entries, activity] = await Promise.all([
      memoryOfPerson(db, scope, today),
      activityOfPerson(db, scope, 1000),
    ]);
    const body = {
      exportedAt: now.toISOString(),
      remembered: entries.map((entry) => ({
        number: entry.index,
        text: entry.text,
        kind: entry.kind,
        until: entry.until,
        reliesOn: entry.reliesOn,
        earlier: entry.earlier,
        // Something coming up, plainly: its day, any time, its kind and where it stands.
        comingUp: entry.moment,
      })),
      done: activity.map((item) => ({
        at: item.at.toISOString(),
        what: fillName(controlPlane, item.line),
        approval: item.approval
          ? { answer: item.approval.answer, at: item.approval.at.toISOString() }
          : undefined,
      })),
    };
    return new Response(JSON.stringify(body, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="memory-${today}.json"`,
        "cache-control": "no-store, no-transform",
      },
    });
  } catch (cause) {
    console.error(`[memory page] could not export: ${errorTagOf(cause)}`);
    return new Response(null, { status: 503 });
  }
}
