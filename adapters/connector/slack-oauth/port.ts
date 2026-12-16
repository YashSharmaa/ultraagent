/**
 * Slack's OAuth v2 for a distributed app, asking for user-token scopes only (`user_scope`), so
 * whatever the agent reads is what the person can read and a reply posts as them. No bot is
 * installed and no bot scope is asked for. Read from Slack's `oauth.v2.access`, `auth.revoke` and
 * "Installing with OAuth" (retrieved 2026-11-08). Every Slack scope name lives here.
 *
 * Slack takes PKCE only from an app set up for it, and refuses a verifier otherwise
 * (`pkce_not_allowed`), so this sends none: the client secret and our one-time `state` hold the
 * trip together (decision CN4). With token rotation on, a user token runs out in 12 hours and
 * comes with a refresh token; with it off, the token holds until it is revoked, and a refused
 * token then reads as lapsed.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ConnectorAbility,
  ConnectorGrant,
  ConnectorPort,
} from "@core/ports/connector";

const authorizeEndpoint = "https://slack.com/oauth/v2/authorize";
const apiRoot = "https://slack.com/api";
const callLimitMs = 8000;
/** A token without rotation has no end of its own, so it is renewed only when one is refused. */
const unrotatedLifeMs = 365 * 24 * 60 * 60 * 1000;

/** What we ask for, per ability. Reading asks for listing, history and names, and no more. */
const scopesOf: Readonly<Partial<Record<ConnectorAbility, readonly string[]>>> =
  {
    "chat.read": [
      "channels:read",
      "groups:read",
      "im:read",
      "mpim:read",
      "channels:history",
      "groups:history",
      "im:history",
      "mpim:history",
      "users:read",
      // A search across their messages (DCHAT3): asked with reading, never needed for it.
      "search:read",
    ],
    "chat.post": ["chat:write"],
  };

/** Asked with reading, but a grant without them still reads: only a search says so. */
const optionalReadScopes: ReadonlySet<string> = new Set(["search:read"]);

const readScopes: ReadonlySet<string> = new Set(
  (scopesOf["chat.read"] ?? []).filter((name) => !optionalReadScopes.has(name))
);

/** Reading counts only when every kind of conversation can be listed and read. */
function abilitiesFrom(scope: string): readonly ConnectorAbility[] {
  const granted = new Set(scope.split(/[\s,]+/u).filter(Boolean));
  const abilities: ConnectorAbility[] = [];
  if ([...readScopes].every((name) => granted.has(name))) {
    abilities.push("chat.read");
  }
  if (granted.has("chat:write")) abilities.push("chat.post");
  return abilities.toSorted();
}

const userTokenSchema = z.looseObject({
  access_token: z.string().min(1),
  scope: z.string().default(""),
  expires_in: z.coerce.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  token_type: z.string().optional(),
});

const accessSchema = z.looseObject({
  ok: z.literal(true),
  authed_user: userTokenSchema.optional(),
  // A refresh answers with the user token at the top.
  access_token: z.string().min(1).optional(),
  scope: z.string().optional(),
  expires_in: z.coerce.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  token_type: z.string().optional(),
  team: z.looseObject({ name: z.string().optional() }).optional(),
});

const failedSchema = z.looseObject({
  ok: z.literal(false),
  error: z.string().default("unknown"),
});

/** Errors that mean only connecting again will help. */
const goneErrors: ReadonlySet<string> = new Set([
  "invalid_code",
  "invalid_refresh_token",
  "token_revoked",
  "token_expired",
  "account_inactive",
  "invalid_auth",
]);

/**
 * What a revoke may take as already gone. Not `invalid_auth`: Slack answers that to a token it
 * will not take, a refresh token among them, and nothing was taken back (cold audit 16).
 */
const revokeGoneErrors: ReadonlySet<string> = new Set(
  [...goneErrors].filter((error) => error !== "invalid_auth")
);

function credentials(deps: AdapterDeps) {
  const clientId = deps.env.SLACK_OAUTH_CLIENT_ID;
  const clientSecret = deps.env.SLACK_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new PortError(
      "connector.missing_key",
      "The OAuth client is not configured."
    );
  }
  return { clientId, clientSecret };
}

async function post(
  deps: AdapterDeps,
  method: string,
  headers: Readonly<Record<string, string>>,
  form: Readonly<Record<string, string>>,
  ctl: Ctl
) {
  return deps
    .fetch(`${apiRoot}/${method}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
        ...headers,
      },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      throw new PortError("connector.unreachable", "Slack did not answer.", {
        cause,
      });
    });
}

/** Slack answers 200 with `ok: false` for most failures, so the body decides. */
async function grantFrom(
  deps: AdapterDeps,
  response: Response
): Promise<ConnectorGrant> {
  const body: unknown = await response.json().catch(() => undefined);
  const failed = failedSchema.safeParse(body);
  if (failed.success || !response.ok) {
    const error = failed.data?.error;
    if (error && goneErrors.has(error)) {
      throw new PortError("connector.revoked", "The grant is no longer good.");
    }
    throw new PortError(
      "connector.status",
      `Slack answered ${error ?? String(response.status)}.`,
      {
        retryable:
          response.status === 429 ||
          response.status >= 500 ||
          error === "ratelimited" ||
          error === "service_unavailable",
      }
    );
  }
  const parsed = accessSchema.safeParse(body);
  const user =
    parsed.data?.authed_user?.access_token !== undefined
      ? parsed.data.authed_user
      : parsed.data?.token_type === "user" && parsed.data.access_token
        ? userTokenSchema.safeParse(parsed.data).data
        : undefined;
  if (!parsed.success || !user) {
    throw new PortError(
      "connector.unreadable",
      "Slack's answer held no user token."
    );
  }
  return {
    accessToken: user.access_token,
    refreshToken: user.refresh_token,
    expiresAt:
      deps.now() +
      (user.expires_in === undefined
        ? unrotatedLifeMs
        : user.expires_in * 1000),
    abilities: abilitiesFrom(user.scope),
    // The workspace's name, so whoever pressed the link sees which one they connected.
    accountShown: parsed.data.team?.name,
  };
}

const basic = (clientId: string, clientSecret: string) =>
  `Basic ${btoa(`${clientId}:${clientSecret}`)}`;

export function createSlackOauthPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl(request) {
      const { clientId } = credentials(deps);
      const scopes = new Set(
        request.abilities.flatMap((ability) => scopesOf[ability] ?? [])
      );
      if (scopes.size === 0) {
        return Promise.reject(
          new PortError(
            "connector.unsupported",
            "Nothing asked for is something Slack can allow."
          )
        );
      }
      const url = new URL(authorizeEndpoint);
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("user_scope", [...scopes].join(","));
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("state", request.state);
      return Promise.resolve(url.toString());
    },
    async exchange(request, ctl) {
      const { clientId, clientSecret } = credentials(deps);
      return grantFrom(
        deps,
        await post(
          deps,
          "oauth.v2.access",
          { authorization: basic(clientId, clientSecret) },
          {
            code: request.code,
            redirect_uri: request.redirectUri,
            grant_type: "authorization_code",
          },
          ctl
        )
      );
    },
    async refresh(request, ctl) {
      const { clientId, clientSecret } = credentials(deps);
      return grantFrom(
        deps,
        await post(
          deps,
          "oauth.v2.access",
          { authorization: basic(clientId, clientSecret) },
          { grant_type: "refresh_token", refresh_token: request.refreshToken },
          ctl
        )
      );
    },
    async revoke(request, ctl) {
      const response = await post(
        deps,
        "auth.revoke",
        { authorization: `Bearer ${request.token}` },
        {},
        ctl
      );
      const body: unknown = await response.json().catch(() => undefined);
      const failed = failedSchema.safeParse(body);
      if (response.ok && !failed.success) return;
      // Already gone at Slack is what was wanted.
      if (failed.data && revokeGoneErrors.has(failed.data.error)) return;
      throw new PortError(
        "connector.status",
        `Slack answered ${failed.data?.error ?? String(response.status)} to a revoke.`,
        { retryable: response.status >= 500 }
      );
    },
  };
}
