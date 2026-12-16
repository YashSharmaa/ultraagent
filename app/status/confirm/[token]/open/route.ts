import { cameFromOurOwnPage, seeOther } from "@app/_lib/public-form";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { confirmStatusEmails } from "@db/services/status";

/** The confirm button. Good once, inside its time, and every other answer is the same page. */
export async function POST(
  request: Request,
  { params }: RouteContext<"/status/confirm/[token]/open">
) {
  if (!cameFromOurOwnPage(request)) return new Response(null, { status: 403 });
  const { token } = await params;
  try {
    const confirmed = await confirmStatusEmails(db, token, Date.now());
    return seeOther(`/status?result=${confirmed ? "confirmed" : "gone"}`);
  } catch (cause) {
    console.error(`[status] could not confirm: ${errorTagOf(cause)}`);
    return seeOther("/status?result=busy");
  }
}
