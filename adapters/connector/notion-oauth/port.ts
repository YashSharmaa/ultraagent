/**
 * Notion's OAuth for a public connection. Read from Notion's "Authorization" guide, "Create a
 * token" and "Revoke token" (retrieved 2026-11-08): the token endpoint takes HTTP Basic auth with
 * the client ID and secret and a JSON body, and pins `Notion-Version`. Notion has no scopes and
 * takes no PKCE, so the client secret and our one-time `state` hold the trip together, and which
 * pages may be read is what the person picks on Notion's own screen.
 *
 * A grant says what the connection's capabilities allow, which is reading and adding; the caller
 * keeps only what the link asked for. A renewal says nothing about abilities, so what is held
 * stays as it was.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ConnectorAbility,
  ConnectorGrant,
  ConnectorPort,
} from "@core/ports/connector";

const apiRoot = "https://api.notion.com/v1";
const notionVersion = "2026-03-11";
const callLimitMs = 8000;
/** Notion gives no lifetime. A token is renewed when one is refused. */
const unstatedLifeMs = 365 * 24 * 60 * 60 * 1000;

/** What the connection's capabilities, set once on it, allow. */
const capabilities: readonly ConnectorAbility[] = ["notes.read", "notes.write"];

const tokenSchema = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).nullish(),
  workspace_name: z.string().nullish(),
});

const errorSchema = z.looseObject({ error: z.string().optional() });

function credentials(deps: AdapterDeps) {
  const clientId = deps.env.NOTION_OAUTH_CLIENT_ID;
  const clientSecret = deps.env.NOTION_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new PortError(
      "connector.missing_key",
      "The OAuth client is not configured."
    );
  }
  return { clientId, clientSecret };
}

async function postJson(
  deps: AdapterDeps,
  path: string,
  body: Readonly<Record<string, string>>,
  ctl: Ctl
) {
  const { clientId, clientSecret } = credentials(deps);
  return deps
    .fetch(`${apiRoot}${path}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
        "content-type": "application/json",
        "notion-version": notionVersion,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      throw new PortError("connector.unreachable", "Notion did not answer.", {
        cause,
      });
    });
}

async function grantFrom(
  deps: AdapterDeps,
  response: Response,
  abilities: readonly ConnectorAbility[]
): Promise<ConnectorGrant> {
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = errorSchema.safeParse(body).data?.error;
    if (error === "invalid_grant" || response.status === 401) {
      throw new PortError("connector.revoked", "The grant is no longer good.");
    }
    throw new PortError(
      "connector.status",
      `Notion answered ${String(response.status)}.`,
      { retryable: response.status === 429 || response.status >= 500 }
    );
  }
  const parsed = tokenSchema.safeParse(body);
  if (!parsed.success) {
    throw new PortError(
      "connector.unreadable",
      "Notion's answer did not parse."
    );
  }
  return {
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token ?? undefined,
    expiresAt: deps.now() + unstatedLifeMs,
    abilities,
    // The workspace's name, so whoever pressed the link sees which one they connected.
    accountShown: parsed.data.workspace_name ?? undefined,
  };
}

export function createNotionOauthPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl(request) {
      const { clientId } = credentials(deps);
      if (
        !request.abilities.some((ability) => capabilities.includes(ability))
      ) {
        return Promise.reject(
          new PortError(
            "connector.unsupported",
            "Nothing asked for is something Notion can allow."
          )
        );
      }
      const url = new URL(`${apiRoot}/oauth/authorize`);
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("response_type", "code");
      // The person's own pages, not a workspace-wide install.
      url.searchParams.set("owner", "user");
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("state", request.state);
      return Promise.resolve(url.toString());
    },
    async exchange(request, ctl) {
      return grantFrom(
        deps,
        await postJson(
          deps,
          "/oauth/token",
          {
            grant_type: "authorization_code",
            code: request.code,
            redirect_uri: request.redirectUri,
          },
          ctl
        ),
        capabilities
      );
    },
    async refresh(request, ctl) {
      return grantFrom(
        deps,
        await postJson(
          deps,
          "/oauth/token",
          { grant_type: "refresh_token", refresh_token: request.refreshToken },
          ctl
        ),
        []
      );
    },
    async revoke(request, ctl) {
      const response = await postJson(
        deps,
        "/oauth/revoke",
        { token: request.token },
        ctl
      );
      if (response.ok) return;
      const said: unknown = await response.json().catch(() => undefined);
      // Only a token Notion no longer knows is already taken back. A 401 is our own client
      // refused, and any other answer took nothing back (cold audit 16).
      if (
        response.status === 400 &&
        z.looseObject({ error: z.literal("invalid_grant") }).safeParse(said)
          .success
      ) {
        return;
      }
      throw new PortError(
        "connector.status",
        `Notion answered ${String(response.status)} to a revoke.`,
        { retryable: response.status >= 500 }
      );
    },
  };
}
