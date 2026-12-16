/**
 * Connecting Granola with a key (P4's `key` kind; wave 9, 9E, decision WA5). Granola has no OAuth
 * for an app like ours: each person makes a personal key in Granola's desktop app (Settings,
 * Connectors, API keys; a Business plan) and types it on our own page. The key is tried once,
 * with one page of one note, before anything is kept; a key Granola refuses is kept nowhere. A
 * key has no expiry here and nothing renews it, and only its owner can delete it in Granola, so a
 * disconnect deletes it here and tells them to delete it there too.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { ConnectorPort } from "@core/ports/connector";
import { providerAbilities } from "@core/ports/connector";

const tryEndpoint = "https://public-api.granola.ai/v1/notes?page_size=1";
const callLimitMs = 8000;
const tenYearsMs = 10 * 365 * 86_400_000;

const answerSchema = z.looseObject({
  notes: z
    .array(
      z.looseObject({
        owner: z.looseObject({ name: z.string().nullish() }).optional(),
      })
    )
    .default([]),
});

const noOauth = () =>
  Promise.reject(
    new PortError(
      "connector.unsupported",
      "Granola connects with a key, not a sign-in."
    )
  );

export function createGranolaKeyPort(deps: AdapterDeps): ConnectorPort {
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
            "Granola did not answer.",
            { cause, retryable: true }
          );
        });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        throw new PortError(
          "connector.unauthorized",
          "Granola refused that key."
        );
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new PortError(
          "connector.status",
          `Granola answered ${String(response.status)}.`,
          { retryable: response.status === 429 || response.status >= 500 }
        );
      }
      const said = answerSchema.safeParse(
        await response.json().catch(() => undefined)
      );
      if (!said.success) {
        throw new PortError(
          "connector.unreadable",
          "Granola's answer did not parse."
        );
      }
      const owner = said.data.notes[0]?.owner?.name ?? undefined;
      return {
        accessToken: trimmed,
        expiresAt: deps.now() + tenYearsMs,
        abilities: providerAbilities.granola.toSorted(),
        accountShown: owner === undefined ? undefined : `${owner} on Granola`,
      };
    },
  };
}
