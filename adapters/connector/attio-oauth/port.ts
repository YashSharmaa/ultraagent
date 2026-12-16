/**
 * Attio's OAuth for an app, on our own client, with PKCE (S256), read from docs.attio.com
 * (retrieved 2026-11-10): the person agrees at `app.attio.com/authorize` (`response_type`,
 * `client_id`, `redirect_uri`, `state` and the challenge), and the code is traded form-encoded at
 * `app.attio.com/oauth/token` with the client's secret and the verifier, for a workspace access
 * token that has no expiry and no refresh token. Attio sets an app's scopes in its own dashboard,
 * not per link, so what a token may do is read once from `GET /v2/self`, and the grant here keeps
 * only the abilities the link asked for (CN3). Attio documents no revoke for an app, so taking it
 * back is the person's, in Attio's settings, and they are told so (decision IV2). Every Attio scope
 * name lives here and nowhere else.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ConnectorAbility,
  ConnectorGrant,
  ConnectorPort,
} from "@core/ports/connector";

const authorizeEndpoint = "https://app.attio.com/authorize";
const tokenEndpoint = "https://app.attio.com/oauth/token";
const selfEndpoint = "https://api.attio.com/v2/self";
const callLimitMs = 8000;
/** A token with no expiry, held as running out in ten years, so nothing renews it. */
const tenYearsMs = 10 * 365 * 86_400_000;

/**
 * What each ability needs the token to hold. A `read-write` scope covers its `read` (IV2): reading
 * needs records and their attributes; a note and a task need notes, tasks and the workspace's
 * members (Attio's task endpoint asks for them); a change needs writing records.
 */
const scopesOf: ReadonlyMap<ConnectorAbility, readonly string[]> = new Map<
  ConnectorAbility,
  readonly string[]
>([
  ["crm.read", ["record_permission:read", "object_configuration:read"]],
  [
    "crm.log",
    [
      "record_permission:read",
      "object_configuration:read",
      "note:read-write",
      "task:read-write",
      "user_management:read",
    ],
  ],
  ["crm.update", ["record_permission:read-write", "object_configuration:read"]],
]);

function holds(granted: ReadonlySet<string>, scope: string) {
  const [area, level] = scope.split(":");
  return (
    granted.has(scope) ||
    (level === "read" && granted.has(`${area ?? ""}:read-write`))
  );
}

/** What a granted set of scopes lets us do: an ability counts only when all its scopes are held. */
function attioAbilitiesFrom(scope: string): readonly ConnectorAbility[] {
  const granted = new Set(
    scope
      .split(/\s+/u)
      .map((one) => one.trim().toLowerCase())
      .filter(Boolean)
  );
  return [...scopesOf.entries()]
    .filter(([, needed]) => needed.every((one) => holds(granted, one)))
    .map(([ability]) => ability)
    .toSorted();
}

const tokenSchema = z.looseObject({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
});

const selfSchema = z.looseObject({
  active: z.boolean(),
  scope: z.string().default(""),
  workspace_name: z.string().max(200).optional(),
});

function credentials(deps: AdapterDeps) {
  const clientId = deps.env.ATTIO_OAUTH_CLIENT_ID;
  const clientSecret = deps.env.ATTIO_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new PortError(
      "connector.missing_key",
      "The OAuth client is not configured."
    );
  }
  return { clientId, clientSecret };
}

const signalFor = (ctl: Ctl) =>
  AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]);

export function createAttioOauthPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl(request) {
      const { clientId } = credentials(deps);
      if (!request.abilities.some((ability) => scopesOf.has(ability))) {
        return Promise.reject(
          new PortError(
            "connector.unsupported",
            "Nothing asked for is something Attio can allow."
          )
        );
      }
      const url = new URL(authorizeEndpoint);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("state", request.state);
      url.searchParams.set("code_challenge", request.codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      return Promise.resolve(url.toString());
    },
    async exchange(request, ctl) {
      const { clientId, clientSecret } = credentials(deps);
      const response = await deps
        .fetch(tokenEndpoint, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: clientId,
            client_secret: clientSecret,
            code: request.code,
            redirect_uri: request.redirectUri,
            code_verifier: request.codeVerifier,
          }).toString(),
          signal: signalFor(ctl),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "connector.unreachable",
            "Attio did not answer.",
            {
              cause,
            }
          );
        });
      const body: unknown = await response.json().catch(() => undefined);
      if (!response.ok) {
        throw response.status === 400 || response.status === 401
          ? new PortError("connector.revoked", "Attio refused the code.")
          : new PortError(
              "connector.status",
              `Attio answered ${String(response.status)}.`,
              { retryable: response.status === 429 || response.status >= 500 }
            );
      }
      const token = tokenSchema.safeParse(body);
      if (!token.success) {
        throw new PortError(
          "connector.unreadable",
          "Attio's answer did not parse."
        );
      }
      const said = await self(token.data.access_token, ctl);
      const grant: ConnectorGrant = {
        accessToken: token.data.access_token,
        expiresAt: deps.now() + tenYearsMs,
        abilities: attioAbilitiesFrom(said.scope),
        accountShown: said.workspace_name
          ? `the ${said.workspace_name} workspace`
          : undefined,
      };
      return grant;
    },
    // Attio's tokens do not run out, so one it refuses needs connecting again.
    refresh() {
      return Promise.reject(
        new PortError("connector.revoked", "Attio tokens are not renewed.")
      );
    },
    // No revoke is documented for an app: the person removes it in Attio (IV2), and is told so.
    revoke() {
      return Promise.resolve();
    },
  };

  async function self(accessToken: string, ctl: Ctl) {
    const response = await deps
      .fetch(selfEndpoint, {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${accessToken}`,
        },
        signal: signalFor(ctl),
      })
      .catch((cause: unknown) => {
        throw new PortError("connector.unreachable", "Attio did not answer.", {
          cause,
        });
      });
    const said = selfSchema.safeParse(
      await response.json().catch(() => undefined)
    );
    if (!response.ok || !said.success || !said.data.active) {
      throw new PortError(
        "connector.revoked",
        "Attio says the token is not active."
      );
    }
    return said.data;
  }
}
