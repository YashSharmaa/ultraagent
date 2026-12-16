/**
 * HubSpot's OAuth for a public app, on our own client, with PKCE (S256). Read from HubSpot's
 * "OAuth v3" guide and its date-versioned token and revoke references (retrieved 2026-11-09): the
 * person agrees at `app.hubspot.com/oauth/authorize`, and the code and every renewal are traded
 * form-encoded at `api.hubapi.com/oauth/2026-09/token`, which answers with the scopes granted. The
 * v1 token API is retired on 2027-02-16, so nothing here uses it. Every HubSpot scope name lives
 * here and nowhere else.
 *
 * HubSpot checks the scopes a link asks for against the app's own list: the app holds reading as
 * required and the writes as optional (decision WK2), so a first link asks for reading in `scope`
 * and anything more in `optional_scope`, and the grant is what the token says came back. An access
 * token lasts 30 minutes. A revoke takes the refresh token back, which ends the grant here.
 *
 * Marketing (B2HSM2) rides on the same app as optional scopes the founders add to its project
 * first and then name in `HUBSPOT_OAUTH_ADDED_SCOPES`, since HubSpot refuses an `optional_scope` the
 * app does not list: until then `unaskable` names `marketing.read` and `marketing.draft` and a link
 * drops them whatever is asked. Reading needs the lists and forms scopes; campaigns and email
 * reading ride along where named, and HubSpot grants them only on a plan that has them. A draft
 * needs `marketing.email.write`, or `content` where the app holds that instead. The scope that
 * sends and publishes (`marketing-email`) is never asked for, so no token of ours can send.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ConnectorAbility,
  ConnectorGrant,
  ConnectorPort,
} from "@core/ports/connector";

const authorizeEndpoint = "https://app.hubspot.com/oauth/authorize";
const apiRoot = "https://api.hubapi.com";
const tokenPath = "/oauth/2026-09/token";
const revokePath = "/oauth/2026-09/token/revoke";
const introspectPath = "/oauth/v3/token/introspect";
const callLimitMs = 8000;

/**
 * What each ability asks HubSpot for. Notes and tasks are engagements HubSpot governs with the
 * contacts write scope; a deal's fields need the deals write scope (decision WK2).
 */
const scopesOf: ReadonlyMap<ConnectorAbility, readonly string[]> = new Map<
  ConnectorAbility,
  readonly string[]
>([
  [
    "crm.read",
    [
      "oauth",
      "crm.objects.contacts.read",
      "crm.objects.companies.read",
      "crm.objects.deals.read",
      "crm.schemas.contacts.read",
      "crm.schemas.deals.read",
    ],
  ],
  ["crm.log", ["crm.objects.contacts.write"]],
  ["crm.update", ["crm.objects.contacts.write", "crm.objects.deals.write"]],
]);

/**
 * Marketing's scopes, each set a choice of one of its members, narrowest first: `all` must every
 * one be named and granted; `extra` is asked for where named and adds nothing the ability needs.
 * `marketing-email` (send and publish) is on no list, so nothing here can ever ask for it.
 */
const marketingScopes: ReadonlyMap<
  ConnectorAbility,
  {
    readonly all: readonly (readonly string[])[];
    readonly extra: readonly (readonly string[])[];
  }
> = new Map([
  [
    "marketing.read",
    {
      all: [["crm.lists.read"], ["forms"]],
      extra: [
        ["marketing.campaigns.read"],
        ["marketing.email.read", "content"],
      ],
    },
  ],
  [
    "marketing.draft",
    { all: [["marketing.email.write", "content"]], extra: [] },
  ],
]);

/**
 * Who owns a deal or a task, for a CRM list's owner names, "mine" and the person's own tasks
 * (DCRM2). Asked for as optional on every CRM link once the founders add it to the app and name it
 * in `HUBSPOT_OAUTH_ADDED_SCOPES`; it grants no ability of its own.
 */
const ownersScope = "crm.objects.owners.read";

const knownAdded: ReadonlySet<string> = new Set([
  ...[...marketingScopes.values()].flatMap(({ all, extra }) =>
    [...all, ...extra].flat()
  ),
  ownersScope,
]);

/**
 * `HUBSPOT_OAUTH_ADDED_SCOPES`: the optional scopes the founders added to the app, any separator,
 * any case. Only a marketing scope named above counts, so the env cannot widen what we ask for.
 */
function addedScopes(deps: AdapterDeps): ReadonlySet<string> {
  return new Set(
    (deps.env.HUBSPOT_OAUTH_ADDED_SCOPES ?? "")
      .split(/[\s,]+/u)
      .map((name) => name.trim().toLowerCase())
      .filter((name) => knownAdded.has(name))
  );
}

/** The scopes a marketing ability asks for here, or none while one it needs is not on the app. */
function marketingAsk(
  ability: ConnectorAbility,
  added: ReadonlySet<string>
): readonly string[] | undefined {
  const sets = marketingScopes.get(ability);
  if (!sets) return undefined;
  const needed = sets.all.map((choice) =>
    choice.find((scope) => added.has(scope))
  );
  if (needed.some((scope) => scope === undefined)) return undefined;
  const extras = sets.extra.flatMap((choice) => {
    const scope = choice.find((name) => added.has(name));
    return scope === undefined ? [] : [scope];
  });
  return [...needed.flatMap((scope) => (scope ? [scope] : [])), ...extras];
}

/** What a granted set of scopes lets us do: an ability counts only when all its scopes came back. */
function abilitiesFrom(scopes: readonly string[]): readonly ConnectorAbility[] {
  const granted = new Set(scopes.map((scope) => scope.trim().toLowerCase()));
  const crm = [...scopesOf.entries()]
    .filter(([, needed]) => needed.every((scope) => granted.has(scope)))
    .map(([ability]) => ability);
  const marketing = [...marketingScopes.entries()]
    .filter(([, { all }]) =>
      all.every((choice) => choice.some((scope) => granted.has(scope)))
    )
    .map(([ability]) => ability);
  return [...crm, ...marketing].toSorted();
}

const tokenSchema = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().positive(),
  token_type: z.string().optional(),
  hub_id: z.coerce.number().optional(),
  // A list on the date-versioned API, a space-separated string on older answers.
  scopes: z.array(z.string()).optional(),
  scope: z.string().optional(),
});

const introspectSchema = z.looseObject({
  active: z.boolean().optional(),
  user: z.string().min(3).max(320).optional(),
  hub_domain: z.string().max(253).optional(),
});

const errorSchema = z.looseObject({
  error: z.string().optional(),
  status: z.string().optional(),
  category: z.string().optional(),
});

function credentials(deps: AdapterDeps) {
  const clientId = deps.env.HUBSPOT_OAUTH_CLIENT_ID;
  const clientSecret = deps.env.HUBSPOT_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new PortError(
      "connector.missing_key",
      "The OAuth client is not configured."
    );
  }
  return { clientId, clientSecret };
}

async function postForm(
  deps: AdapterDeps,
  path: string,
  form: Readonly<Record<string, string>>,
  ctl: Ctl
) {
  return deps
    .fetch(`${apiRoot}${path}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      throw new PortError("connector.unreachable", "HubSpot did not answer.", {
        cause,
      });
    });
}

/** A refused renewal in HubSpot's words, old or new: only connecting again helps. */
function isRevoked(
  said: z.infer<typeof errorSchema> | undefined,
  status: number
) {
  return (
    status === 401 ||
    said?.error === "invalid_grant" ||
    said?.status === "BAD_REFRESH_TOKEN" ||
    said?.status === "BAD_AUTH_CODE"
  );
}

/** Who pressed the link, for the page that finishes connecting, and for nothing else. */
async function accountShownFor(
  deps: AdapterDeps,
  accessToken: string,
  ctl: Ctl
) {
  const { clientId, clientSecret } = credentials(deps);
  const response = await postForm(
    deps,
    introspectPath,
    {
      client_id: clientId,
      client_secret: clientSecret,
      token_type_hint: "access_token",
      access_token: accessToken,
    },
    ctl
  ).catch(() => undefined);
  if (!response?.ok) {
    await response?.body?.cancel();
    return undefined;
  }
  const said = introspectSchema.safeParse(
    await response.json().catch(() => undefined)
  ).data;
  if (said?.user && said.hub_domain) return `${said.user} (${said.hub_domain})`;
  return said?.user ?? said?.hub_domain;
}

async function grantFrom(
  deps: AdapterDeps,
  response: Response,
  ctl: Ctl,
  first: boolean
): Promise<ConnectorGrant> {
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    if (isRevoked(errorSchema.safeParse(body).data, response.status)) {
      throw new PortError("connector.revoked", "The grant is no longer good.");
    }
    throw new PortError(
      "connector.status",
      `HubSpot answered ${String(response.status)}.`,
      { retryable: response.status === 429 || response.status >= 500 }
    );
  }
  const parsed = tokenSchema.safeParse(body);
  if (!parsed.success) {
    throw new PortError(
      "connector.unreadable",
      "HubSpot's answer did not parse."
    );
  }
  const scopes =
    parsed.data.scopes ?? parsed.data.scope?.split(/\s+/u).filter(Boolean);
  return {
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token,
    expiresAt: deps.now() + parsed.data.expires_in * 1000,
    // A renewal that names no scopes keeps what is held (decision CN3).
    abilities: scopes === undefined ? [] : abilitiesFrom(scopes),
    accountShown: first
      ? await accountShownFor(deps, parsed.data.access_token, ctl)
      : undefined,
  };
}

export function createHubspotOauthPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl(request) {
      const { clientId } = credentials(deps);
      const added = addedScopes(deps);
      const asked = request.abilities.filter((ability) =>
        scopesOf.has(ability)
      );
      // A marketing ability the app does not hold yet is dropped, whatever is asked (B2HSM2).
      const marketing = request.abilities.flatMap(
        (ability) => marketingAsk(ability, added) ?? []
      );
      if (asked.length === 0 && marketing.length === 0) {
        return Promise.reject(
          new PortError(
            "connector.unsupported",
            "Nothing asked for is something HubSpot can allow."
          )
        );
      }
      // Reading is the app's required set, so every link asks for it; a write is optional.
      const required = new Set(scopesOf.get("crm.read"));
      const optional = new Set(
        [
          ...asked.flatMap((ability) => scopesOf.get(ability) ?? []),
          ...marketing,
          ...(asked.length > 0 && added.has(ownersScope) ? [ownersScope] : []),
        ].filter((scope) => !required.has(scope))
      );
      const url = new URL(authorizeEndpoint);
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("scope", [...required].join(" "));
      if (optional.size > 0) {
        url.searchParams.set("optional_scope", [...optional].join(" "));
      }
      url.searchParams.set("state", request.state);
      url.searchParams.set("code_challenge", request.codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      return Promise.resolve(url.toString());
    },
    async exchange(request, ctl) {
      const { clientId, clientSecret } = credentials(deps);
      return grantFrom(
        deps,
        await postForm(
          deps,
          tokenPath,
          {
            grant_type: "authorization_code",
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: request.redirectUri,
            code: request.code,
            code_verifier: request.codeVerifier,
          },
          ctl
        ),
        ctl,
        true
      );
    },
    async refresh(request, ctl) {
      const { clientId, clientSecret } = credentials(deps);
      return grantFrom(
        deps,
        await postForm(
          deps,
          tokenPath,
          {
            grant_type: "refresh_token",
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: request.refreshToken,
          },
          ctl
        ),
        ctl,
        false
      );
    },
    unaskable() {
      const added = addedScopes(deps);
      return Promise.resolve(
        [...marketingScopes.keys()].filter(
          (ability) => marketingAsk(ability, added) === undefined
        )
      );
    },
    async revoke(request, ctl) {
      const { clientId, clientSecret } = credentials(deps);
      const response = await postForm(
        deps,
        revokePath,
        {
          client_id: clientId,
          client_secret: clientSecret,
          token: request.token,
          token_type_hint: "refresh_token",
        },
        ctl
      );
      if (response.ok) {
        await response.body?.cancel();
        return;
      }
      const body: unknown = await response.json().catch(() => undefined);
      const said = errorSchema.safeParse(body).data;
      // Only a token HubSpot no longer knows is already taken back: a 404, or a 400 naming the
      // token. A 401 or a refused client took nothing back (cold audit 16).
      if (
        response.status === 404 ||
        (response.status === 400 &&
          said?.error !== "invalid_client" &&
          said?.status !== "BAD_CLIENT_ID" &&
          (said?.error === "invalid_grant" ||
            said?.status === "BAD_REFRESH_TOKEN"))
      ) {
        return;
      }
      throw new PortError(
        "connector.status",
        `HubSpot answered ${String(response.status)} to a revoke.`,
        { retryable: response.status >= 500 }
      );
    },
  };
}
