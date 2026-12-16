/**
 * Connecting Affinity with a key (P4's `key` kind, decision IV3). Affinity has no OAuth for an app
 * like ours: each person makes their own API key in Affinity (Settings, Manage Apps, with the
 * "Generate an API key" permission their admin controls) and types it on our own page. The key is
 * tried once, with `GET /v2/auth/whoami` as a bearer token, before anything is kept: who it is and
 * which account it reaches come back for that page alone, and a key Affinity refuses is kept
 * nowhere. A key has no expiry and nothing renews it, and only its owner can delete it in
 * Affinity, so a disconnect deletes it here and tells them to delete it there too.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { ConnectorPort } from "@core/ports/connector";
import { providerAbilities } from "@core/ports/connector";

const whoamiEndpoint = "https://api.affinity.co/v2/auth/whoami";
const callLimitMs = 8000;
/** A key with no expiry, held as running out in ten years, so nothing renews it. */
const tenYearsMs = 10 * 365 * 86_400_000;

const whoamiSchema = z.looseObject({
  tenant: z.looseObject({ name: z.string().max(200) }),
  user: z.looseObject({
    firstName: z.string().max(100),
    lastName: z.string().max(100).nullish(),
  }),
  grant: z.looseObject({ type: z.string().optional() }).optional(),
});

const noOauth = () =>
  Promise.reject(
    new PortError(
      "connector.unsupported",
      "Affinity connects with a key, not a sign-in."
    )
  );

export function createAffinityKeyPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl: noOauth,
    exchange: noOauth,
    // A key Affinity refuses is one its owner deleted: only a new key helps.
    refresh: () =>
      Promise.reject(
        new PortError("connector.revoked", "A key is not renewed.")
      ),
    // Only its owner can delete a key, in Affinity; it is deleted here by the caller.
    revoke: () => Promise.resolve(),
    async acceptKey({ key }, ctl) {
      const trimmed = key.trim();
      if (!/^[\x21-\x7e]{16,200}$/u.test(trimmed)) {
        throw new PortError("connector.unauthorized", "That is not a key.");
      }
      const response = await deps
        .fetch(whoamiEndpoint, {
          headers: {
            accept: "application/json",
            authorization: `Bearer ${trimmed}`,
          },
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(callLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "connector.unreachable",
            "Affinity did not answer.",
            {
              cause,
              retryable: true,
            }
          );
        });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        throw new PortError(
          "connector.unauthorized",
          "Affinity refused that key."
        );
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new PortError(
          "connector.status",
          `Affinity answered ${String(response.status)}.`,
          {
            retryable: response.status === 429 || response.status >= 500,
          }
        );
      }
      const said = whoamiSchema.safeParse(
        await response.json().catch(() => undefined)
      );
      if (!said.success) {
        throw new PortError(
          "connector.unreadable",
          "Affinity's answer did not parse."
        );
      }
      const name = [said.data.user.firstName, said.data.user.lastName]
        .filter(Boolean)
        .join(" ");
      return {
        accessToken: trimmed,
        expiresAt: deps.now() + tenYearsMs,
        // Sorted, as every connector's grant is kept.
        abilities: providerAbilities.affinity.toSorted(),
        accountShown: `${name} at ${said.data.tenant.name}`,
      };
    },
  };
}
