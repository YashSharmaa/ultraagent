import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { errorTagOf } from "@core/telemetry/sanitize";
import { recordBrowserTraceDomains } from "@db/services/browser-traces";
import type { AccessScope } from "@shared/identity/access-scope";

const maximumNavigations = 5000;

export function domainFromUrl(url: string) {
  try {
    const { hostname, protocol } = new URL(url);
    if (protocol !== "http:" && protocol !== "https:") return undefined;
    return hostname || undefined;
  } catch {
    return undefined;
  }
}

/** Where a browser went, from the port's own record of its pages, onto the trace. */
export async function harvestBrowserTraceDomains(
  scope: AccessScope,
  traceSessionId: string,
  browser: {
    readonly createdAt: string;
    readonly sessionId: string;
    readonly port: BrowserPort;
    readonly ctl: Ctl;
  }
) {
  try {
    const domains = new Set<string>();
    let seen = 0;
    for await (const { url } of browser.port.navigations(
      browser.sessionId,
      browser.createdAt,
      browser.ctl
    )) {
      if (seen >= maximumNavigations) break;
      seen += 1;
      const domain = domainFromUrl(url);
      if (domain) domains.add(domain);
    }
    await recordBrowserTraceDomains(scope, traceSessionId, [...domains]);
  } catch (error) {
    // A code, never the error or the ids: a log line outlives any erasure (OV14, A1).
    console.warn(`[browser-trace] domain harvest failed: ${errorTagOf(error)}`);
  }
}
