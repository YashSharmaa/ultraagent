/**
 * Runs the browser service (decision BW15): `node_modules/.bin/tsx scripts/browser-service.ts`.
 * compose.yaml starts it as the `browser` service. It prints only that it is listening.
 */
import { startBrowserService } from "@compose/browser-service";

const { service, stop } = await startBrowserService();
console.log(`browser service: listening on ${new URL(service.url).port}`);
let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    void stop().finally(() => {
      process.exit(0);
    });
  });
}
