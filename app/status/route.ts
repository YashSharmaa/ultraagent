import { errorTagOf } from "@core/telemetry/sanitize";
import { statusBoardPage, statusBoardPolicy } from "./_board/page";
import { statusFeed, statusFeedSchema } from "./_lib/feed";

/**
 * Our own public status page (decisions MS8 and KI1), at `/status`, with the form for status
 * emails on it (MS7). It reads the feed `/status/v1` serves, as that route serves it: the same
 * reading, through the wire's own JSON and `statusFeedSchema`, so the page can show nothing the
 * feed does not. When the feed cannot be read the page says so, and the form still works.
 */
export async function GET(request: Request) {
  const result = new URL(request.url).searchParams.get("result") ?? undefined;
  let feed;
  try {
    feed = statusFeedSchema.parse(
      JSON.parse(JSON.stringify(await statusFeed(Date.now())))
    );
  } catch (cause) {
    console.error(`[status] could not read the feed: ${errorTagOf(cause)}`);
  }
  return new Response(statusBoardPage({ feed, result }), {
    status: feed === undefined ? 503 : 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": await statusBoardPolicy(),
      // A page with a form's answer on it is that visitor's alone; the board itself is public.
      "cache-control":
        result === undefined && feed !== undefined
          ? "public, max-age=30, no-transform"
          : "no-store, no-transform",
      // Not no-referrer: the form on the page posts to /status/subscribe, whose check refuses the
      // `Origin: null` a browser sends from a no-referrer page (cold audit 80).
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    },
  });
}
