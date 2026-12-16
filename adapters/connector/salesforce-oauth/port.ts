/**
 * Salesforce's OAuth 2.0 web server flow, on our own client (an external client app), with PKCE
 * (S256) and the client's secret. The person agrees at `login.salesforce.com/services/oauth2/
 * authorize`, and the code is traded form-encoded at `/services/oauth2/token`, which answers with
 * the org's own address (`instance_url`), the identity URL (`id`) and the scopes granted. Every
 * Salesforce scope name lives here and nowhere else.
 *
 * Each org lives at its own address, so the address rides inside the sealed token itself as
 * `<instance_url> <token>` (decision B2SF1): `ConnectorGrant`, `ConnectorAccess` and the database
 * stay as they are, and an address that is not on a Salesforce domain is refused before anything
 * is sent to it. Salesforce sends no `expires_in`: the expiry is read from the org's introspection
 * endpoint, and when that cannot be read it is taken as 15 minutes, the shortest session an org can
 * set (B2SF2). A renewal goes to the org's own address and keeps the refresh token already held,
 * unless Salesforce sends a new one; a revoke goes to the org's own address too.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type {
  ConnectorAbility,
  ConnectorGrant,
  ConnectorPort,
} from "@core/ports/connector";

const loginOrigin = "https://login.salesforce.com";
const authorizePath = "/services/oauth2/authorize";
const tokenPath = "/services/oauth2/token";
const introspectPath = "/services/oauth2/introspect";
const revokePath = "/services/oauth2/revoke";
const callLimitMs = 8000;
/** The shortest session timeout an org can set, used when introspection cannot say (B2SF2). */
const floorMs = 15 * 60_000;
/** An expiry further out than this is not believed, and the floor is used instead. */
const longestMs = 7 * 86_400_000;

/**
 * The domains Salesforce serves an org from: My Domain and its instances (`salesforce.com`), and
 * the older and site hosts (`force.com`, `cloudforce.com`, `database.com`). Anything else fails
 * closed, so a token can never be sent to a host an answer named.
 */
const salesforceSuffixes: readonly string[] = [
  "salesforce.com",
  "force.com",
  "cloudforce.com",
  "database.com",
];

/** An org's own address, as an https origin on a Salesforce domain, or nothing. */
export function salesforceOriginOf(text: string): string | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  const host = url.hostname.toLowerCase();
  const plain =
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    (url.pathname === "/" || url.pathname === "") &&
    url.search === "" &&
    url.hash === "" &&
    /^[a-z0-9.-]+$/u.test(host);
  if (!plain) return undefined;
  return salesforceSuffixes.some((suffix) => host.endsWith(`.${suffix}`))
    ? `https://${host}`
    : undefined;
}

/** A token with its org's address in front, as it is sealed (B2SF1). */
export function packed(origin: string, token: string) {
  return `${origin} ${token}`;
}

/** A sealed token taken apart: the org's address, checked, and the token. */
export function unpacked(
  value: string
): { readonly origin: string; readonly token: string } | undefined {
  const at = value.indexOf(" ");
  if (at <= 0) return undefined;
  const origin = salesforceOriginOf(value.slice(0, at));
  const token = value.slice(at + 1);
  if (origin === undefined || token === "" || /\s/u.test(token)) {
    return undefined;
  }
  return { origin, token };
}

/**
 * What a granted set of scopes lets us do. `api` reaches the REST API as the person, so it carries
 * reading, logging and changing alike; the crm tools ask before each write (B2SF3).
 */
function abilitiesFrom(scopes: readonly string[]): readonly ConnectorAbility[] {
  const granted = new Set(scopes.map((scope) => scope.trim().toLowerCase()));
  return granted.has("api") || granted.has("full")
    ? ["crm.log", "crm.read", "crm.update"]
    : [];
}

const crmAbilities: ReadonlySet<ConnectorAbility> = new Set([
  "crm.read",
  "crm.log",
  "crm.update",
]);

const tokenSchema = z.looseObject({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  instance_url: z.string().min(1).optional(),
  id: z.string().optional(),
  scope: z.string().optional(),
  token_type: z.string().optional(),
  issued_at: z.string().optional(),
});

const introspectSchema = z.looseObject({
  active: z.boolean().optional(),
  exp: z.coerce.number().optional(),
});

const identitySchema = z.looseObject({
  display_name: z.string().max(200).optional(),
  username: z.string().max(320).optional(),
  user_id: z.string().max(40).optional(),
  organization_id: z.string().max(40).optional(),
});

const errorSchema = z.looseObject({
  error: z.string().optional(),
  error_description: z.string().optional(),
});

function credentials(deps: AdapterDeps) {
  const clientId = deps.env.SALESFORCE_OAUTH_CLIENT_ID;
  const clientSecret = deps.env.SALESFORCE_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new PortError(
      "connector.missing_key",
      "The OAuth client is not configured."
    );
  }
  return { clientId, clientSecret };
}

function signalOf(ctl: Ctl) {
  return AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]);
}

async function postForm(
  deps: AdapterDeps,
  url: string,
  form: Readonly<Record<string, string>>,
  ctl: Ctl
) {
  return deps
    .fetch(url, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
      signal: signalOf(ctl),
    })
    .catch((cause: unknown) => {
      throw new PortError(
        "connector.unreachable",
        "Salesforce did not answer.",
        { cause }
      );
    });
}

/** When the access token runs out, from the org's introspection, or the floor (B2SF2). */
async function expiresAtOf(
  deps: AdapterDeps,
  origin: string,
  accessToken: string,
  ctl: Ctl
) {
  const floor = deps.now() + floorMs;
  const { clientId, clientSecret } = credentials(deps);
  const response = await postForm(
    deps,
    `${origin}${introspectPath}`,
    {
      token: accessToken,
      token_type_hint: "access_token",
      client_id: clientId,
      client_secret: clientSecret,
    },
    ctl
  ).catch(() => undefined);
  if (!response?.ok) {
    await response?.body?.cancel();
    return floor;
  }
  const said = introspectSchema.safeParse(
    await response.json().catch(() => undefined)
  ).data;
  const exp = said?.exp === undefined ? undefined : said.exp * 1000;
  if (
    said?.active !== true ||
    exp === undefined ||
    !Number.isFinite(exp) ||
    exp <= deps.now() ||
    exp > deps.now() + longestMs
  ) {
    return floor;
  }
  return exp;
}

/**
 * Who pressed the link, from the identity URL, for the page that finishes connecting and for
 * nothing else, and the org and user ids that say which account it is (kept only as a keyed hash).
 */
async function identityOf(
  deps: AdapterDeps,
  idUrl: string | undefined,
  accessToken: string,
  ctl: Ctl
) {
  if (idUrl === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(idUrl);
  } catch {
    return undefined;
  }
  // The identity URL is on a Salesforce host too, or it is not read.
  if (salesforceOriginOf(url.origin) === undefined) return undefined;
  const response = await deps
    .fetch(url.toString(), {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`,
      },
      signal: signalOf(ctl),
    })
    .catch(() => undefined);
  if (!response?.ok) {
    await response?.body?.cancel();
    return undefined;
  }
  const said = identitySchema.safeParse(
    await response.json().catch(() => undefined)
  ).data;
  if (said === undefined) return undefined;
  const shown =
    said.display_name && said.username
      ? `${said.display_name} (${said.username})`
      : (said.username ?? said.display_name);
  const accountId =
    said.organization_id && said.user_id
      ? `${said.organization_id}/${said.user_id}`
      : undefined;
  return { shown, accountId };
}

/** A refused trade or renewal in Salesforce's words: only connecting again helps. */
function isRevoked(said: z.infer<typeof errorSchema> | undefined) {
  return said?.error === "invalid_grant";
}

async function grantFrom(
  deps: AdapterDeps,
  response: Response,
  ctl: Ctl,
  held: { readonly origin: string } | undefined
): Promise<ConnectorGrant> {
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    if (isRevoked(errorSchema.safeParse(body).data)) {
      throw new PortError("connector.revoked", "The grant is no longer good.");
    }
    throw new PortError(
      "connector.status",
      `Salesforce answered ${String(response.status)}.`,
      { retryable: response.status === 429 || response.status >= 500 }
    );
  }
  const parsed = tokenSchema.safeParse(body);
  if (!parsed.success) {
    throw new PortError(
      "connector.unreadable",
      "Salesforce's answer did not parse."
    );
  }
  // The org's address from this answer, or on a renewal that names none, the one already held.
  const origin =
    parsed.data.instance_url === undefined
      ? held?.origin
      : salesforceOriginOf(parsed.data.instance_url);
  if (origin === undefined) {
    throw new PortError(
      "connector.host_refused",
      "Salesforce named an address that is not a Salesforce domain, so nothing was kept."
    );
  }
  const accessToken = parsed.data.access_token;
  const scopes = parsed.data.scope?.split(/\s+/u).filter(Boolean);
  const first = held === undefined;
  const [expiresAt, identity] = await Promise.all([
    expiresAtOf(deps, origin, accessToken, ctl),
    first
      ? identityOf(deps, parsed.data.id, accessToken, ctl)
      : Promise.resolve(undefined),
  ]);
  return {
    accessToken: packed(origin, accessToken),
    // A renewal keeps the refresh token held unless Salesforce rotated it.
    refreshToken:
      parsed.data.refresh_token === undefined
        ? undefined
        : packed(origin, parsed.data.refresh_token),
    expiresAt,
    // A renewal that names no scopes keeps what is held (decision CN3).
    abilities: scopes === undefined ? [] : abilitiesFrom(scopes),
    accountShown: identity?.shown,
    accountId: identity?.accountId,
  };
}

export function createSalesforceOauthPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl(request) {
      const { clientId } = credentials(deps);
      if (!request.abilities.some((ability) => crmAbilities.has(ability))) {
        return Promise.reject(
          new PortError(
            "connector.unsupported",
            "Nothing asked for is something Salesforce can allow."
          )
        );
      }
      const url = new URL(`${loginOrigin}${authorizePath}`);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("redirect_uri", request.redirectUri);
      // `api` reaches the REST API, `id` the identity URL that says who connected, and
      // `refresh_token` lets the grant outlive the session (decision B2SF2).
      url.searchParams.set("scope", "api id refresh_token");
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
          `${loginOrigin}${tokenPath}`,
          {
            grant_type: "authorization_code",
            code: request.code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: request.redirectUri,
            code_verifier: request.codeVerifier,
          },
          ctl
        ),
        ctl,
        undefined
      );
    },
    async refresh(request, ctl) {
      const held = unpacked(request.refreshToken);
      // A token whose address is missing or foreign is never sent anywhere: connect again.
      if (held === undefined) {
        throw new PortError("connector.revoked", "The grant is not readable.");
      }
      const { clientId, clientSecret } = credentials(deps);
      return grantFrom(
        deps,
        await postForm(
          deps,
          `${held.origin}${tokenPath}`,
          {
            grant_type: "refresh_token",
            refresh_token: held.token,
            client_id: clientId,
            client_secret: clientSecret,
          },
          ctl
        ),
        ctl,
        held
      );
    },
    async revoke(request, ctl) {
      const held = unpacked(request.token);
      if (held === undefined) {
        throw new PortError(
          "connector.host_refused",
          "The grant names no Salesforce address, so nothing was sent."
        );
      }
      const response = await postForm(
        deps,
        `${held.origin}${revokePath}`,
        { token: held.token },
        ctl
      );
      if (response.ok) {
        await response.body?.cancel();
        return;
      }
      const said = errorSchema.safeParse(
        await response.json().catch(() => undefined)
      ).data;
      // Only a token Salesforce no longer knows is already taken back.
      if (
        response.status === 400 &&
        (said?.error === "invalid_token" || said?.error === "invalid_grant")
      ) {
        return;
      }
      throw new PortError(
        "connector.status",
        `Salesforce answered ${String(response.status)} to a revoke.`,
        { retryable: response.status >= 500 }
      );
    },
  };
}
