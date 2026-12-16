/**
 * The Microsoft identity platform's OAuth 2.0 authorization code flow for a web app, on our own
 * client, with PKCE (S256) and `offline_access` so a refresh token comes back. Read from
 * "Microsoft identity platform and OAuth 2.0 authorization code flow" (retrieved 2026-11-08).
 * The `common` tenant lets a personal Outlook account and a work one both sign in. Every Graph
 * scope name lives here and nowhere else.
 *
 * Microsoft has no endpoint for an app to give its own grant back (no RFC 7009 revocation), so
 * `revoke` reaches nothing: the grant is deleted here and the person is told to remove the app
 * under their account's app permissions too.
 *
 * OneDrive and SharePoint files (`Files.ReadWrite`, or `Files.ReadWrite.All` where the founders
 * chose it) are asked for only once `MICROSOFT_OAUTH_ADDED_SCOPES` names one, which the founders
 * set after adding it to the Entra app (decision GRF6, as Google's WA2): until then `unaskable`
 * names `files.read` and `files.write`, and an authorize URL drops them whatever is asked.
 *
 * Teams works the same way (B2TEAMS1), with each ability needing every one of its scopes at once:
 * `chat.read` is `Chat.Read`, `Team.ReadBasic.All` and `Channel.ReadBasic.All` (a chat's messages,
 * and the teams and channels they are in), and `chat.post` is `ChatMessage.Send` and
 * `ChannelMessage.Send`. Each is asked for only once `MICROSOFT_OAUTH_ADDED_SCOPES` names all of
 * them, and granted only where the answer holds all of them. `ChannelMessage.Read.All` needs an
 * admin and is never asked for. These are work and school accounts' scopes (Graph's permissions
 * reference, retrieved 2026-11-21).
 *
 * The ID token comes straight from the token endpoint over TLS. Its `preferred_username` (or
 * `email`) goes only to the page that finishes connecting, and its tenant says whether the
 * account is an organization's, whose domain is read once for the sign of a clinic's inbox.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { connectorAbilities } from "@core/ports/connector";
import type {
  ConnectorAbility,
  ConnectorGrant,
  ConnectorPort,
} from "@core/ports/connector";

const authorityRoot = "https://login.microsoftonline.com/common/oauth2/v2.0";
const authorizeEndpoint = `${authorityRoot}/authorize`;
const tokenEndpoint = `${authorityRoot}/token`;
const callLimitMs = 8000;

const graph = "https://graph.microsoft.com/";

/** The tenant every personal Microsoft account signs in under. Anything else is an organization. */
const consumerTenant = "9188040d-6c67-4c5b-b112-36a304b66dad";

/**
 * What we may ask for, per ability, narrowest first. Reading asks only for reading. Files have
 * no read-only scope here: putting a file in their drive is why they connect it, so one consent
 * covers both, and the founders choose `Files.ReadWrite.All` only to reach an organization's
 * shared folders (GRF6).
 */
const scopeOf: Readonly<Partial<Record<ConnectorAbility, readonly string[]>>> =
  {
    "mail.read": [`${graph}Mail.Read`],
    // A draft is a message written into their mailbox, which needs write on mail.
    "mail.draft": [`${graph}Mail.ReadWrite`],
    "mail.send": [`${graph}Mail.Send`],
    "mail.organize": [`${graph}Mail.ReadWrite`],
    "calendar.read": [`${graph}Calendars.Read`],
    "calendar.write": [`${graph}Calendars.ReadWrite`],
    // Their contacts, read only (OWN68): asked for once the founders add it to the Entra app.
    "contacts.read": [`${graph}Contacts.Read`],
    "files.read": [`${graph}Files.ReadWrite`, `${graph}Files.ReadWrite.All`],
    "files.write": [`${graph}Files.ReadWrite`, `${graph}Files.ReadWrite.All`],
  };

/**
 * Abilities that need every one of these at once, not any one. Each scope is asked for only once
 * `MICROSOFT_OAUTH_ADDED_SCOPES` names it, and the ability only once it names them all.
 */
const allOf: Readonly<Partial<Record<ConnectorAbility, readonly string[]>>> = {
  "chat.read": [
    `${graph}Chat.Read`,
    `${graph}Team.ReadBasic.All`,
    `${graph}Channel.ReadBasic.All`,
  ],
  "chat.post": [`${graph}ChatMessage.Send`, `${graph}ChannelMessage.Send`],
};

/** The scopes on the Entra app from the start. Any other is added there by the founders first. */
const registeredScopes: ReadonlySet<string> = new Set([
  `${graph}Mail.Read`,
  `${graph}Mail.ReadWrite`,
  `${graph}Mail.Send`,
  `${graph}Calendars.Read`,
  `${graph}Calendars.ReadWrite`,
]);

/** What a granted scope lets us do. The broader one covers the narrower. */
const abilitiesOfScope: ReadonlyMap<string, readonly ConnectorAbility[]> =
  new Map([
    ["mail.read", ["mail.read"]],
    ["mail.readwrite", ["mail.read", "mail.draft", "mail.organize"]],
    ["mail.send", ["mail.send"]],
    ["calendars.read", ["calendar.read"]],
    ["calendars.readwrite", ["calendar.read", "calendar.write"]],
    ["contacts.read", ["contacts.read"]],
    ["files.read", ["files.read"]],
    ["files.read.all", ["files.read"]],
    ["files.readwrite", ["files.read", "files.write"]],
    ["files.readwrite.all", ["files.read", "files.write"]],
  ]);

/**
 * `MICROSOFT_OAUTH_ADDED_SCOPES`: the scopes the founders added to the Entra app, as short names
 * (`Files.ReadWrite`) or whole ones, any separator, any case. Only a name we know counts.
 */
function addedScopes(deps: AdapterDeps): ReadonlySet<string> {
  const known = new Map(
    [...Object.values(scopeOf), ...Object.values(allOf)]
      .flat()
      .map((scope) => [scope.replace(graph, "").toLowerCase(), scope])
  );
  return new Set(
    (deps.env.MICROSOFT_OAUTH_ADDED_SCOPES ?? "")
      .split(/[\s,]+/u)
      .map((name) => known.get(name.replace(graph, "").toLowerCase()))
      .filter((scope) => scope !== undefined)
  );
}

/**
 * The scopes this app may ask for an ability: the narrowest one it has, every one of an all-of
 * ability's, or none yet (undefined).
 */
function askableScopes(
  deps: AdapterDeps,
  ability: ConnectorAbility
): readonly string[] | undefined {
  const added = addedScopes(deps);
  const onTheApp = (scope: string) =>
    registeredScopes.has(scope) || added.has(scope);
  const every = allOf[ability];
  if (every !== undefined) return every.every(onTheApp) ? every : undefined;
  const narrowest = (scopeOf[ability] ?? []).find(onTheApp);
  return narrowest === undefined ? undefined : [narrowest];
}

const tokenSchema = z.looseObject({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().default(""),
  id_token: z.string().optional(),
});

const errorSchema = z.looseObject({ error: z.string() });

const idClaimsSchema = z.looseObject({
  tid: z.string().optional(),
  preferred_username: z.string().min(3).max(320).optional(),
  email: z.string().min(3).max(320).optional(),
});

/** Graph answers with full URIs or bare names, and with either case. Both mean the same. */
function abilitiesFrom(scope: string): readonly ConnectorAbility[] {
  const names = new Set(
    decodeURIComponent(scope)
      .split(/\s+/u)
      .map((name) => name.replace(graph, "").toLowerCase())
  );
  const granted = new Set([
    ...[...names].flatMap((name) => abilitiesOfScope.get(name) ?? []),
    // An all-of ability only where every one of its scopes came back.
    ...Object.entries(allOf).flatMap(([ability, scopes]) =>
      scopes.every((wanted) =>
        names.has(wanted.replace(graph, "").toLowerCase())
      )
        ? connectorAbilities.filter((known) => known === ability)
        : []
    ),
  ]);
  return [...granted].toSorted();
}

function idClaimsOf(idToken: string | undefined) {
  const payload = idToken?.split(".")[1];
  if (!payload) return undefined;
  try {
    const claims = idClaimsSchema.safeParse(
      JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/")))
    );
    return claims.success ? claims.data : undefined;
  } catch {
    return undefined;
  }
}

/** An organization's domain, from the sign-in name, and never for a personal account. */
function organizationDomainOf(claims: z.infer<typeof idClaimsSchema>) {
  if (!claims.tid || claims.tid === consumerTenant) return undefined;
  const name = claims.preferred_username ?? claims.email;
  const at = name?.lastIndexOf("@") ?? -1;
  return at > 0 ? name?.slice(at + 1).toLowerCase() : undefined;
}

function credentials(deps: AdapterDeps) {
  const clientId = deps.env.MICROSOFT_OAUTH_CLIENT_ID;
  const clientSecret = deps.env.MICROSOFT_OAUTH_CLIENT_SECRET;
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
  form: Readonly<Record<string, string>>,
  ctl: Ctl
) {
  return deps
    .fetch(tokenEndpoint, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      throw new PortError(
        "connector.unreachable",
        "Microsoft did not answer.",
        { cause }
      );
    });
}

async function grantFrom(
  deps: AdapterDeps,
  response: Response
): Promise<ConnectorGrant> {
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = errorSchema.safeParse(body).data?.error;
    // Taken back, a password changed, or lapsed: only connecting again helps.
    if (error === "invalid_grant" || error === "interaction_required") {
      throw new PortError("connector.revoked", "The grant is no longer good.");
    }
    throw new PortError(
      "connector.status",
      `Microsoft answered ${String(response.status)}.`,
      { retryable: response.status >= 500 }
    );
  }
  const parsed = tokenSchema.safeParse(body);
  if (!parsed.success) {
    throw new PortError(
      "connector.unreadable",
      "Microsoft's answer did not parse."
    );
  }
  const claims = idClaimsOf(parsed.data.id_token);
  return {
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token,
    expiresAt: deps.now() + parsed.data.expires_in * 1000,
    abilities: abilitiesFrom(parsed.data.scope),
    organizationDomain: claims ? organizationDomainOf(claims) : undefined,
    accountShown: claims?.preferred_username ?? claims?.email,
  };
}

export function createMicrosoftOauthPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl(request) {
      const { clientId } = credentials(deps);
      const scopes = new Set(
        request.abilities.flatMap(
          (ability) => askableScopes(deps, ability) ?? []
        )
      );
      if (scopes.size === 0) {
        return Promise.reject(
          new PortError(
            "connector.unsupported",
            "Nothing asked for is something this account can allow."
          )
        );
      }
      const url = new URL(authorizeEndpoint);
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("response_mode", "query");
      url.searchParams.set(
        "scope",
        // `email` only so the page that finishes connecting can say which account it was.
        ["openid", "email", "offline_access", ...scopes].join(" ")
      );
      url.searchParams.set("state", request.state);
      url.searchParams.set("code_challenge", request.codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      // Someone with a work and a personal account picks which one, every time.
      url.searchParams.set("prompt", "select_account");
      return Promise.resolve(url.toString());
    },
    async exchange(request, ctl) {
      const { clientId, clientSecret } = credentials(deps);
      return grantFrom(
        deps,
        await postForm(
          deps,
          {
            client_id: clientId,
            client_secret: clientSecret,
            code: request.code,
            code_verifier: request.codeVerifier,
            grant_type: "authorization_code",
            redirect_uri: request.redirectUri,
          },
          ctl
        )
      );
    },
    async refresh(request, ctl) {
      const { clientId, clientSecret } = credentials(deps);
      return grantFrom(
        deps,
        await postForm(
          deps,
          {
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: "refresh_token",
            refresh_token: request.refreshToken,
          },
          ctl
        )
      );
    },
    unaskable() {
      return Promise.resolve(
        connectorAbilities.filter(
          (ability) =>
            (scopeOf[ability] !== undefined || allOf[ability] !== undefined) &&
            askableScopes(deps, ability) === undefined
        )
      );
    },
    // No endpoint exists for this. Deleting it here is all an app can do (see above).
    revoke: () => Promise.resolve(),
  };
}
