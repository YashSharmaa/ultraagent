/**
 * Sign In with LinkedIn using OpenID Connect, and Share on LinkedIn's `w_member_social`, on our own
 * client: LinkedIn's self-serve products, the only ones a member's own app may use without a
 * partner programme. The member agrees at
 * `www.linkedin.com/oauth/v2/authorization` and the code is traded form-encoded at
 * `www.linkedin.com/oauth/v2/accessToken` for a token that lasts 60 days, with no refresh token
 * for an app like ours, so a lapsed one means connecting again. Who they are is read once from
 * `/v2/userinfo`, for the last page. Every LinkedIn scope name lives here (decision IV11).
 *
 * N21 is not confirmed: this is built on fakes, and no market, the founders' included, turns on
 * `linkedinConnector` until the founders confirm it.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ConnectorAbility,
  ConnectorGrant,
  ConnectorPort,
} from "@core/ports/connector";

const authorizeEndpoint = "https://www.linkedin.com/oauth/v2/authorization";
const tokenEndpoint = "https://www.linkedin.com/oauth/v2/accessToken";
const userinfoEndpoint = "https://api.linkedin.com/v2/userinfo";
const callLimitMs = 8000;

const scopesOf: ReadonlyMap<ConnectorAbility, readonly string[]> = new Map<
  ConnectorAbility,
  readonly string[]
>([
  ["social.read", ["openid", "profile"]],
  ["social.post", ["openid", "profile", "w_member_social"]],
]);

function abilitiesFrom(scope: string): readonly ConnectorAbility[] {
  const granted = new Set(
    scope
      .split(/[\s,]+/u)
      .map((one) => one.trim())
      .filter(Boolean)
  );
  return [...scopesOf.entries()]
    .filter(([, needed]) => needed.every((one) => granted.has(one)))
    .map(([ability]) => ability)
    .toSorted();
}

const tokenSchema = z.looseObject({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().positive(),
  scope: z.string().default(""),
});

const userinfoSchema = z.looseObject({ name: z.string().max(200).optional() });

function credentials(deps: AdapterDeps) {
  const clientId = deps.env.LINKEDIN_OAUTH_CLIENT_ID;
  const clientSecret = deps.env.LINKEDIN_OAUTH_CLIENT_SECRET;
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

export function createLinkedinOauthPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl(request) {
      const { clientId } = credentials(deps);
      const scopes = new Set(
        request.abilities.flatMap((ability) => scopesOf.get(ability) ?? [])
      );
      if (scopes.size === 0) {
        return Promise.reject(
          new PortError(
            "connector.unsupported",
            "Nothing asked for is something LinkedIn can allow."
          )
        );
      }
      const url = new URL(authorizeEndpoint);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("state", request.state);
      url.searchParams.set("scope", [...scopes].join(" "));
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
            code: request.code,
            redirect_uri: request.redirectUri,
            client_id: clientId,
            client_secret: clientSecret,
          }).toString(),
          signal: signalFor(ctl),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "connector.unreachable",
            "LinkedIn did not answer.",
            { cause }
          );
        });
      const body: unknown = await response.json().catch(() => undefined);
      if (!response.ok) {
        throw response.status === 400 || response.status === 401
          ? new PortError("connector.revoked", "LinkedIn refused the code.")
          : new PortError(
              "connector.status",
              `LinkedIn answered ${String(response.status)}.`,
              {
                retryable: response.status === 429 || response.status >= 500,
              }
            );
      }
      const token = tokenSchema.safeParse(body);
      if (!token.success) {
        throw new PortError(
          "connector.unreadable",
          "LinkedIn's answer did not parse."
        );
      }
      const grant: ConnectorGrant = {
        accessToken: token.data.access_token,
        expiresAt: deps.now() + token.data.expires_in * 1000,
        abilities: abilitiesFrom(token.data.scope),
        accountShown: await nameOf(token.data.access_token, ctl),
      };
      return grant;
    },
    // No refresh token for a self-serve app: a token that ran out means connecting again.
    refresh: () =>
      Promise.reject(
        new PortError(
          "connector.revoked",
          "LinkedIn tokens are not renewed here."
        )
      ),
    // No revoke is used: the member removes the app under LinkedIn's permitted services (IV11).
    revoke: () => Promise.resolve(),
  };

  async function nameOf(accessToken: string, ctl: Ctl) {
    const response = await deps
      .fetch(userinfoEndpoint, {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${accessToken}`,
        },
        signal: signalFor(ctl),
      })
      .catch(() => undefined);
    if (!response?.ok) {
      await response?.body?.cancel();
      return undefined;
    }
    return userinfoSchema.safeParse(
      await response.json().catch(() => undefined)
    ).data?.name;
  }
}
