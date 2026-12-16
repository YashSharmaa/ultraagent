import { errorTagOf } from "@core/telemetry/sanitize";
import { statusFeed } from "../_lib/feed";

/**
 * The read-only JSON a status page front end reads (decision MS8), from any origin: it is what
 * the public page shows, and holds nothing about anyone. Cached for 30 seconds.
 */
export async function GET() {
  try {
    return Response.json(await statusFeed(Date.now()), {
      headers: {
        "access-control-allow-origin": "*",
        "cache-control": "public, max-age=30",
      },
    });
  } catch (cause) {
    console.error(`[status] could not read the feed: ${errorTagOf(cause)}`);
    return new Response(null, {
      status: 503,
      headers: {
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
      },
    });
  }
}
