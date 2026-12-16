/**
 * Connecting Linear with a personal API key (P4's `key` kind; wave 9, 9E, decisions WA5 and WA8).
 * The person makes the key in Linear (Settings, Security & access, Personal API keys), choosing
 * what it may do, and types it on our own page. It is tried once with `viewer`, before anything is
 * kept; whose it is comes back for that page alone, and a key Linear refuses is kept nowhere. The
 * founders' OAuth app would replace this one day; it needs nothing from them now.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { ConnectorPort } from "@core/ports/connector";
import { providerAbilities } from "@core/ports/connector";

const endpoint = "https://api.linear.app/graphql";
const callLimitMs = 8000;
const tenYearsMs = 10 * 365 * 86_400_000;

const viewerSchema = z.looseObject({
  data: z
    .looseObject({
      viewer: z.looseObject({
        name: z.string().nullish(),
        organization: z.looseObject({ name: z.string() }).nullish(),
      }),
    })
    .nullish(),
  errors: z.array(z.unknown()).optional(),
});

const noOauth = () =>
  Promise.reject(
    new PortError(
      "connector.unsupported",
      "Linear connects with a key here, not a sign-in."
    )
  );

export function createLinearKeyPort(deps: AdapterDeps): ConnectorPort {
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
        .fetch(endpoint, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            authorization: trimmed,
          },
          body: JSON.stringify({
            query: "query Viewer { viewer { id name organization { name } } }",
            operationName: "Viewer",
          }),
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(callLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "connector.unreachable",
            "Linear did not answer.",
            { cause, retryable: true }
          );
        });
      const said = viewerSchema.safeParse(
        await response.json().catch(() => undefined)
      );
      if (
        response.status === 400 ||
        response.status === 401 ||
        response.status === 403 ||
        (said.success && (said.data.errors?.length ?? 0) > 0)
      ) {
        throw new PortError(
          "connector.unauthorized",
          "Linear refused that key."
        );
      }
      if (!response.ok) {
        throw new PortError(
          "connector.status",
          `Linear answered ${String(response.status)}.`,
          { retryable: response.status === 429 || response.status >= 500 }
        );
      }
      const viewer = said.success ? said.data.data?.viewer : undefined;
      if (viewer === undefined) {
        throw new PortError(
          "connector.unreadable",
          "Linear's answer did not parse."
        );
      }
      const organization = viewer.organization?.name;
      return {
        accessToken: trimmed,
        expiresAt: deps.now() + tenYearsMs,
        abilities: providerAbilities.linear.toSorted(),
        accountShown:
          viewer.name && organization
            ? `${viewer.name} at ${organization}`
            : (viewer.name ?? organization ?? undefined),
      };
    },
  };
}
