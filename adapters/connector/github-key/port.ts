/**
 * Connecting GitHub with a fine-grained personal access token (P4's `key` kind; wave 9, 9E,
 * decisions WA5 and WA9). The person makes the token on GitHub (Settings, Developer settings,
 * Fine-grained tokens), choosing the repositories and giving read access to issues and pull
 * requests, and write access to issues only to let us comment, and types it on our own page. It is
 * tried once with `GET /user` before anything is kept; whose it is comes back for that page alone,
 * and a token GitHub refuses is kept nowhere. A token runs out when its owner set it to, and only
 * its owner can delete it on GitHub.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps } from "@core/ports/common";
import type { ConnectorPort } from "@core/ports/connector";
import { providerAbilities } from "@core/ports/connector";

const userEndpoint = "https://api.github.com/user";
const callLimitMs = 8000;
const tenYearsMs = 10 * 365 * 86_400_000;

const userSchema = z.looseObject({
  login: z.string().min(1),
  name: z.string().nullish(),
});

const noOauth = () =>
  Promise.reject(
    new PortError(
      "connector.unsupported",
      "GitHub connects with a token here, not a sign-in."
    )
  );

export function createGithubKeyPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl: noOauth,
    exchange: noOauth,
    refresh: () =>
      Promise.reject(
        new PortError("connector.revoked", "A token is not renewed.")
      ),
    revoke: () => Promise.resolve(),
    async acceptKey({ key }, ctl) {
      const trimmed = key.trim();
      if (!/^[\x21-\x7e]{16,255}$/u.test(trimmed)) {
        throw new PortError("connector.unauthorized", "That is not a token.");
      }
      const response = await deps
        .fetch(userEndpoint, {
          headers: {
            accept: "application/vnd.github+json",
            authorization: `Bearer ${trimmed}`,
            "x-github-api-version": "2022-11-28",
            "user-agent": "work-apps-connector",
          },
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(callLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "connector.unreachable",
            "GitHub did not answer.",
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
          "GitHub refused that token."
        );
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new PortError(
          "connector.status",
          `GitHub answered ${String(response.status)}.`,
          { retryable: response.status === 429 || response.status >= 500 }
        );
      }
      const said = userSchema.safeParse(
        await response.json().catch(() => undefined)
      );
      if (!said.success) {
        throw new PortError(
          "connector.unreadable",
          "GitHub's answer did not parse."
        );
      }
      const { login, name } = said.data;
      return {
        accessToken: trimmed,
        expiresAt: deps.now() + tenYearsMs,
        abilities: providerAbilities.github.toSorted(),
        accountShown: name
          ? `${name} (@${login}) on GitHub`
          : `@${login} on GitHub`,
      };
    },
  };
}
