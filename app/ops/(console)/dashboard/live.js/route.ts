import { dashboardLiveSource } from "./_lib/live";

/**
 * The dashboard's one script, as a file from this origin (F43, decision OPS3-1): the console's
 * policy allows a same-origin script and no inline one. Static text that reads nothing, behind
 * the console's own cookie at the proxy like every `/ops` path.
 */
/** The same words on a read and on a look at it (RAP10): never kept, never rewritten on the way. */
const scriptHeaders = {
  "content-type": "text/javascript; charset=utf-8",
  "cache-control": "no-store, no-transform",
  "x-content-type-options": "nosniff",
};

export function GET() {
  return new Response(dashboardLiveSource, {
    status: 200,
    headers: scriptHeaders,
  });
}

export function HEAD() {
  return new Response(null, { status: 200, headers: scriptHeaders });
}
