/**
 * Connecting Fathom with a key (P4's `key` kind; field round 2, B10, decision CDT2). Each person
 * makes their own key in Fathom (Settings, API Access; every plan) and types it on our own page.
 * The key is tried once, with one light page of meetings and no summary, before anything is kept;
 * a key Fathom refuses is kept nowhere. A key has no expiry here and nothing renews it, and only
 * its owner can delete it in Fathom, so a disconnect deletes it here and tells them to delete it
 * there too.
 */
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { ConnectorPort } from "@core/ports/connector";

const tryEndpoint = "https://api.fathom.ai/external/v1/meetings";
const callLimitMs = 8000;
const tenYearsMs = 10 * 365 * 86_400_000;

const noOauth = () =>
  Promise.reject(
    new PortError(
      "connector.unsupported",
      "Fathom connects with a key, not a sign-in."
    )
  );

export function createFathomKeyPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl: noOauth,
    exchange: noOauth,
    refresh: () =>
      Promise.reject(
        new PortError("connector.revoked", "A key is not renewed.")
      ),
    revoke: () => Promise.resolve(),
    async acceptKey({ key }, ctl) {
      const trimmed = key.trim();
      if (!/^[\x21-\x7e]{16,200}$/u.test(trimmed)) {
        throw new PortError("connector.unauthorized", "That is not a key.");
      }
      const response = await deps
        .fetch(tryEndpoint, {
          headers: { accept: "application/json", "x-api-key": trimmed },
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(callLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "connector.unreachable",
            "Fathom did not answer.",
            {
              cause,
              retryable: true,
            }
          );
        });
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        throw new PortError(
          "connector.unauthorized",
          "Fathom refused that key."
        );
      }
      if (!response.ok) {
        throw new PortError(
          "connector.status",
          `Fathom answered ${String(response.status)}.`,
          {
            retryable: response.status === 429 || response.status >= 500,
          }
        );
      }
      return {
        accessToken: trimmed,
        expiresAt: deps.now() + tenYearsMs,
        abilities: ["meetings.read"],
        accountShown: "Fathom",
      };
    },
  };
}
