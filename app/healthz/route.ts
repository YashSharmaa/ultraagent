/** For a load balancer and the compose health check. It touches nothing, and says nothing. */
export function GET() {
  return new Response(null, {
    status: 204,
    headers: { "cache-control": "no-store" },
  });
}
