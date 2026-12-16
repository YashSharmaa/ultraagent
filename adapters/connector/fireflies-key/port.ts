/**
 * Connecting Fireflies with a key (P4's `key` kind; field round 2, B10, decision CDT2). Each person
 * makes their own key in Fireflies (Integrations, Fireflies API; every plan, the free one
 * included) and types it on our own page. The key is tried once, asking only for its owner's name,
 * before anything is kept; a key Fireflies refuses is kept nowhere. A key has no expiry here and
 * nothing renews it, and only its owner can delete it in Fireflies, so a disconnect deletes it
 * here and tells them to delete it there too.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { ConnectorPort } from "@core/ports/connector";

const endpoint = "https://api.fireflies.ai/graphql";
const callLimitMs = 8000;
const tenYearsMs = 10 * 365 * 86_400_000;

const answerSchema = z.looseObject({
  data: z
    .looseObject({
      user: z.looseObject({ name: z.string().nullish() }).nullish(),
    })
    .nullish(),
  errors: z
    .array(
      z.looseObject({
        extensions: z.looseObject({ code: z.string().optional() }).optional(),
      })
    )
    .optional(),
});

const noOauth = () =>
  Promise.reject(
    new PortError(
      "connector.unsupported",
      "Fireflies connects with a key, not a sign-in."
    )
  );

export function createFirefliesKeyPort(deps: AdapterDeps): ConnectorPort {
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
            authorization: `Bearer ${trimmed}`,
          },
          body: JSON.stringify({ query: "query Owner { user { name } }" }),
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(callLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "connector.unreachable",
            "Fireflies did not answer.",
            {
              cause,
              retryable: true,
            }
          );
        });
      const said = answerSchema.safeParse(
        await response.json().catch(() => undefined)
      );
      const code = said.success
        ? said.data.errors?.[0]?.extensions?.code
        : undefined;
      if (
        code === "auth_failed" ||
        response.status === 401 ||
        response.status === 403
      ) {
        throw new PortError(
          "connector.unauthorized",
          "Fireflies refused that key."
        );
      }
      if (!response.ok || code !== undefined) {
        throw new PortError(
          "connector.status",
          `Fireflies answered ${String(response.status)}.`,
          {
            retryable: response.status === 429 || response.status >= 500,
          }
        );
      }
      if (!said.success) {
        throw new PortError(
          "connector.unreadable",
          "Fireflies' answer did not parse."
        );
      }
      const owner = said.data.data?.user?.name ?? undefined;
      return {
        accessToken: trimmed,
        expiresAt: deps.now() + tenYearsMs,
        abilities: ["meetings.read"],
        accountShown: owner === undefined ? undefined : `${owner} on Fireflies`,
      };
    },
  };
}
