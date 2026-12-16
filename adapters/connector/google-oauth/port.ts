/**
 * Google's OAuth 2.0 for a web server, on our own client, with PKCE (S256) and offline access so
 * a refresh token comes back. Read from Google's "Using OAuth 2.0 for Web Server Applications"
 * and "OAuth 2.0 scopes for Google APIs". Every scope name lives here and nowhere else.
 *
 * The ID token comes straight from the token endpoint over TLS, which OpenID Connect lets a
 * client trust without checking its signature. Its `hd` claim is read, the domain of an
 * organization's account, and its `email`, which only goes to the page that finishes connecting,
 * so whoever pressed the link sees which account they connected. Neither address is kept. Its
 * `sub`, Google's lasting id for the account, comes back too, so the same account connected again
 * renews its row rather than adding a second (decision WA3); the caller keeps only a keyed hash.
 *
 * A client's scopes are set in Google's console, by whoever owns it (AF1). `drive.file` and
 * `tasks`, the two beyond its first 9, are asked for only once `GOOGLE_OAUTH_ADDED_SCOPES` names
 * them, which a deployment sets once its client has them (decision WA2): until then
 * `unaskable` names the abilities behind them and no link ever asks Google for a scope its client
 * does not have.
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

const authorizeEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const revokeEndpoint = "https://oauth2.googleapis.com/revoke";
const callLimitMs = 8000;

const scopeRoot = "https://www.googleapis.com/auth/";

/**
 * What we ask Google for, per ability, narrowest first. Reading asks only for reading. An ability
 * with more than one is asked with the first its client has.
 */
const scopesOf: Readonly<Partial<Record<ConnectorAbility, readonly string[]>>> =
  {
    "mail.read": [`${scopeRoot}gmail.readonly`],
    "mail.draft": [`${scopeRoot}gmail.compose`],
    "mail.send": [`${scopeRoot}gmail.send`],
    "mail.organize": [`${scopeRoot}gmail.modify`],
    "calendar.read": [`${scopeRoot}calendar.readonly`],
    "calendar.write": [`${scopeRoot}calendar.events`],
    "contacts.read": [`${scopeRoot}contacts.readonly`],
    // Only the files we made or they opened with us: never the rest of their Drive (WA1).
    "files.read": [`${scopeRoot}drive.file`],
    "files.write": [`${scopeRoot}drive.file`],
    "tasks.read": [`${scopeRoot}tasks.readonly`, `${scopeRoot}tasks`],
    "tasks.write": [`${scopeRoot}tasks`],
  };

/**
 * The scopes on the client in Google's console from the start (<your-project-id>, 2026-11-07),
 * besides `openid` and `email`: 9 of the 11 it has since 2026-11-17 (AF1). The other two,
 * `drive.file` and `tasks`, are asked for through `GOOGLE_OAUTH_ADDED_SCOPES` alone, and any further
 * one has to be added there by the founders first.
 */
const registeredScopes: ReadonlySet<string> = new Set([
  `${scopeRoot}gmail.readonly`,
  `${scopeRoot}gmail.compose`,
  `${scopeRoot}gmail.modify`,
  `${scopeRoot}gmail.send`,
  `${scopeRoot}calendar.readonly`,
  `${scopeRoot}calendar.events`,
  `${scopeRoot}contacts.readonly`,
]);

/** `GOOGLE_OAUTH_ADDED_SCOPES`: short names (`drive.file tasks`) or whole scopes, any separator. */
function addedScopes(deps: AdapterDeps): ReadonlySet<string> {
  const said = deps.env.GOOGLE_OAUTH_ADDED_SCOPES ?? "";
  return new Set(
    said
      .split(/[\s,]+/u)
      .filter(
        (name) => /^[a-z][a-z0-9.]*$/u.test(name) || name.startsWith(scopeRoot)
      )
      .map((name) =>
        name.startsWith(scopeRoot) ? name : `${scopeRoot}${name}`
      )
  );
}

/** The scope this client may ask for an ability, or undefined while the founders have not added one. */
function askableScope(deps: AdapterDeps, ability: ConnectorAbility) {
  const added = addedScopes(deps);
  return (scopesOf[ability] ?? []).find(
    (scope) => registeredScopes.has(scope) || added.has(scope)
  );
}

/**
 * What a scope Google granted lets us do. A broader scope covers a narrower one: modify reads,
 * compose sends, and the full mail scope does everything.
 */
const abilitiesOfScope: ReadonlyMap<string, readonly ConnectorAbility[]> =
  new Map([
    [`${scopeRoot}gmail.readonly`, ["mail.read"]],
    [`${scopeRoot}gmail.modify`, ["mail.read", "mail.organize"]],
    [`${scopeRoot}gmail.compose`, ["mail.draft", "mail.send"]],
    [`${scopeRoot}gmail.send`, ["mail.send"]],
    [
      "https://mail.google.com/",
      ["mail.read", "mail.draft", "mail.send", "mail.organize"],
    ],
    [`${scopeRoot}calendar.readonly`, ["calendar.read"]],
    [`${scopeRoot}calendar.events`, ["calendar.read", "calendar.write"]],
    [`${scopeRoot}calendar`, ["calendar.read", "calendar.write"]],
    [`${scopeRoot}contacts.readonly`, ["contacts.read"]],
    [`${scopeRoot}drive.file`, ["files.read", "files.write"]],
    [`${scopeRoot}tasks.readonly`, ["tasks.read"]],
    [`${scopeRoot}tasks`, ["tasks.read", "tasks.write"]],
  ]);

const tokenSchema = z.looseObject({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().default(""),
  id_token: z.string().optional(),
});

const errorSchema = z.looseObject({ error: z.string() });

const idClaimsSchema = z.looseObject({
  hd: z.string().min(1).optional(),
  email: z.string().min(3).max(320).optional(),
  sub: z.string().min(1).max(255).optional(),
});

function abilitiesFrom(scope: string): readonly ConnectorAbility[] {
  const granted = new Set(
    scope.split(/\s+/u).flatMap((name) => abilitiesOfScope.get(name) ?? [])
  );
  return [...granted].toSorted();
}

/** The `hd`, `email` and `sub` claims and nothing else. A token that will not read gives nothing. */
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

function credentials(deps: AdapterDeps) {
  const clientId = deps.env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = deps.env.GOOGLE_OAUTH_CLIENT_SECRET;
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
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      throw new PortError("connector.unreachable", "Google did not answer.", {
        cause,
      });
    });
}

async function grantFrom(
  deps: AdapterDeps,
  response: Response
): Promise<ConnectorGrant> {
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = errorSchema.safeParse(body).data?.error;
    // The person took it back, changed their password, or it lapsed: only connecting again helps.
    if (error === "invalid_grant") {
      throw new PortError("connector.revoked", "The grant is no longer good.");
    }
    throw new PortError(
      "connector.status",
      `Google answered ${String(response.status)}.`,
      { retryable: response.status >= 500 }
    );
  }
  const parsed = tokenSchema.safeParse(body);
  if (!parsed.success) {
    throw new PortError(
      "connector.unreadable",
      "Google's answer did not parse."
    );
  }
  return {
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token,
    expiresAt: deps.now() + parsed.data.expires_in * 1000,
    abilities: abilitiesFrom(parsed.data.scope),
    organizationDomain: idClaimsOf(parsed.data.id_token)?.hd?.toLowerCase(),
    accountShown: idClaimsOf(parsed.data.id_token)?.email,
    accountId: idClaimsOf(parsed.data.id_token)?.sub,
  };
}

export function createGoogleOauthPort(deps: AdapterDeps): ConnectorPort {
  return {
    authorizeUrl(request) {
      const { clientId } = credentials(deps);
      const url = new URL(authorizeEndpoint);
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set(
        "scope",
        [
          "openid",
          // Only so the page that finishes connecting can say which account it was.
          "email",
          // An ability Google has no scope for, or whose scope the founders have not added to
          // the client yet, is never asked of it (WA2).
          ...new Set(
            request.abilities.flatMap(
              (ability) => askableScope(deps, ability) ?? []
            )
          ),
        ].join(" ")
      );
      url.searchParams.set("state", request.state);
      url.searchParams.set("code_challenge", request.codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      // A refresh token, and the scopes granted before kept, so asking for more adds to them.
      url.searchParams.set("access_type", "offline");
      url.searchParams.set("include_granted_scopes", "true");
      url.searchParams.set("prompt", "consent");
      return Promise.resolve(url.toString());
    },
    async exchange(request, ctl) {
      const { clientId, clientSecret } = credentials(deps);
      const response = await postForm(
        deps,
        tokenEndpoint,
        {
          client_id: clientId,
          client_secret: clientSecret,
          code: request.code,
          code_verifier: request.codeVerifier,
          grant_type: "authorization_code",
          redirect_uri: request.redirectUri,
        },
        ctl
      );
      return grantFrom(deps, response);
    },
    async refresh(request, ctl) {
      const { clientId, clientSecret } = credentials(deps);
      const response = await postForm(
        deps,
        tokenEndpoint,
        {
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: "refresh_token",
          refresh_token: request.refreshToken,
        },
        ctl
      );
      return grantFrom(deps, response);
    },
    /**
     * Google's redirect Picker on the web client your Google OAuth web client (AF1), by its documented parameters:
     * `trigger_onepick`, `allow_folder_selection` and `file_ids` on the authorization request, with
     * `drive.file` alone as the scope, which the Picker allows no other beside (DFO3). Google sends
     * them back with `picked_file_ids`. Unset, or `drive.file` not yet in
     * `GOOGLE_OAUTH_ADDED_SCOPES`, there is no Picker and no link.
     */
    pickerUrl(request) {
      const clientId = deps.env.GOOGLE_PICKER_CLIENT_ID;
      // `drive.file` is asked for only once the founders named it in the env, on this client as on
      // the main one (WA2; field round 2's verify, F2Y1).
      const askable = askableScope(deps, "files.write") !== undefined;
      if (!clientId || !askable || request.fileIds.length === 0) {
        return Promise.resolve(undefined);
      }
      const url = new URL(authorizeEndpoint);
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("redirect_uri", request.redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", `${scopeRoot}drive.file`);
      url.searchParams.set("state", request.state);
      url.searchParams.set("prompt", "consent");
      url.searchParams.set("trigger_onepick", "true");
      url.searchParams.set("allow_folder_selection", "true");
      url.searchParams.set("file_ids", request.fileIds.join(","));
      return Promise.resolve(url.toString());
    },
    unaskable() {
      return Promise.resolve(
        connectorAbilities.filter(
          (ability) =>
            scopesOf[ability] !== undefined &&
            askableScope(deps, ability) === undefined
        )
      );
    },
    async revoke(request, ctl) {
      const response = await postForm(
        deps,
        revokeEndpoint,
        { token: request.token },
        ctl
      );
      if (response.ok) return;
      const body: unknown = await response.json().catch(() => undefined);
      // Already gone at Google is what was wanted.
      const error = errorSchema.safeParse(body).data?.error;
      if (error === "invalid_token" || error === "invalid_grant") return;
      throw new PortError(
        "connector.status",
        `Google answered ${String(response.status)} to a revoke.`,
        { retryable: response.status >= 500 }
      );
    },
  };
}
