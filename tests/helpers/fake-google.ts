/**
 * A fake of Google for the real-stack harnesses (moved out of `scripts/e2e-connect.ts` for the EQ
 * round's `e2e-eq`, plan 7.2): OAuth's consent, code and refresh in Google's wire format, Gmail,
 * Calendar and People, on whatever the harness forwards to it over the server's own way out. One
 * fake per run, with its own client, accounts and events. Every person and event is made up.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { jsonObjectSchema } from "../../core/control-plane/types.ts";
import type { JsonObject, JsonValue } from "../../core/control-plane/types.ts";

interface GoogleHit {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly body: string;
  readonly bearer: string | undefined;
}

const b64 = (value: string) => Buffer.from(value).toString("base64url");

/** One Google account, as the fake keeps it. */
export interface FakeAccount {
  domain: string | undefined;
  inbox: JsonObject[];
  /** The address its sign-in names, where a harness gives the account one of its own. */
  email?: string | undefined;
}

/** What the fake answers with, as Google's JSON. */
interface GoogleAnswer {
  readonly [key: string]: GoogleAnswer | GoogleAnswer[] | JsonValue | undefined;
}

/** The hosts a harness forwards here. */
export const googleHosts: ReadonlySet<string> = new Set([
  "oauth2.googleapis.com",
  "gmail.googleapis.com",
  "www.googleapis.com",
  "people.googleapis.com",
]);

/**
 * What the fake answers on: a status and a body. A Node `ServerResponse` is one, and so is a
 * harness's own capture of an answer.
 */
export interface GoogleResponse {
  writeHead(status: number, headers?: Record<string, string>): void;
  end(body?: string | Uint8Array): void;
}

function json(
  response: GoogleResponse,
  status: number,
  body: GoogleAnswer | undefined
) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(body === undefined ? "" : JSON.stringify(body));
}

/** A mail in Gmail's format, for an account's inbox. */
export function gmailMessage(
  id: string,
  threadId: string,
  from: string,
  subject: string,
  text: string
): JsonObject {
  return {
    id,
    threadId,
    labelIds: ["INBOX"],
    snippet: text.slice(0, 80),
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: from },
        { name: "To", value: "me@example.com" },
        { name: "Subject", value: subject },
        { name: "Date", value: "Thu, 5 Nov 2026 10:00:00 -0500" },
        { name: "Message-ID", value: `<${id}@mail.example>` },
      ],
      body: { data: b64(text) },
    },
  };
}

export function startFakeGoogle(client: {
  readonly clientId: string;
  readonly clientSecret: string;
}) {
  const hits: GoogleHit[] = [];
  const revoked: string[] = [];
  const everIssued: string[] = [];
  const google = {
    hits,
    /** Codes handed out at consent, with what they were for. */
    codes: new Map<
      string,
      { challenge: string; scope: string; redirect: string; account: string }
    >(),
    access: new Map<string, { account: string; scope: string }>(),
    refresh: new Map<string, { account: string; scope: string }>(),
    revoked,
    accounts: new Map<string, FakeAccount>(),
    issued: 0,
    /** Under the minute it renews ahead, so every call renews and rotation is on the path. */
    expiresIn: 30,
    /** Every token ever handed out, to look for in the database. */
    everIssued,
    events: new Map<string, JsonObject>(),
    /** How many times anyone agreed on Google's consent screen in this run. */
    consentsGiven: 0,
  };

  function idToken(domain: string | undefined, account: string) {
    const email =
      google.accounts.get(account)?.email ?? `person-${account}@example.com`;
    const claims = domain ? { hd: domain, email } : { email };
    return `${b64(JSON.stringify({ alg: "none" }))}.${b64(JSON.stringify(claims))}.sig`;
  }

  function issue(account: string, scope: string, withRefresh: boolean) {
    google.issued += 1;
    const access = `ya29.fake-access-${String(google.issued)}-${account}`;
    google.access.set(access, { account, scope });
    google.everIssued.push(access);
    const refresh = withRefresh
      ? `1//fake-refresh-${String(google.issued)}-${account}`
      : undefined;
    if (refresh) {
      google.refresh.set(refresh, { account, scope });
      google.everIssued.push(refresh);
    }
    // A key left undefined is left out of the JSON, as Google leaves it out.
    return {
      access_token: access,
      expires_in: google.expiresIn,
      token_type: "Bearer",
      scope,
      refresh_token: refresh,
      id_token: idToken(google.accounts.get(account)?.domain, account),
    };
  }

  /** What the person does on Google's consent screen: agree to everything asked. */
  function consent(authorizeUrl: string, account: string) {
    google.consentsGiven += 1;
    const url = new URL(authorizeUrl);
    const code = `4/fake-code-${String(google.codes.size + 1)}`;
    google.codes.set(code, {
      challenge: url.searchParams.get("code_challenge") ?? "",
      scope: url.searchParams.get("scope") ?? "",
      redirect: url.searchParams.get("redirect_uri") ?? "",
      account,
    });
    return { code, state: url.searchParams.get("state") ?? "" };
  }

  /**
   * A token handed to an account directly, as if it had agreed long ago: for a harness about what
   * a connected calendar does, not about connecting it.
   */
  function grantFor(account: string, scope: string) {
    return issue(account, scope, true);
  }

  function answerGoogle(
    method: string,
    host: string,
    path: string,
    body: string,
    bearer: string | undefined,
    response: GoogleResponse
  ) {
    google.hits.push({ method, host, path, body, bearer });
    const url = new URL(path, `https://${host}`);
    if (host === "oauth2.googleapis.com") {
      const form = new URLSearchParams(body);
      if (url.pathname === "/revoke") {
        const token = form.get("token") ?? "";
        google.revoked.push(token);
        const known =
          google.refresh.delete(token) || google.access.delete(token);
        json(
          response,
          known ? 200 : 400,
          known ? {} : { error: "invalid_token" }
        );
        return;
      }
      if (
        form.get("client_id") !== client.clientId ||
        form.get("client_secret") !== client.clientSecret
      ) {
        json(response, 401, { error: "invalid_client" });
        return;
      }
      if (form.get("grant_type") === "authorization_code") {
        const code = google.codes.get(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        const challenge = createHash("sha256")
          .update(verifier)
          .digest("base64url");
        if (
          !code ||
          code.challenge !== challenge ||
          code.redirect !== form.get("redirect_uri")
        ) {
          json(response, 400, { error: "invalid_grant" });
          return;
        }
        google.codes.delete(form.get("code") ?? "");
        json(response, 200, issue(code.account, code.scope, true));
        return;
      }
      if (form.get("grant_type") === "refresh_token") {
        const held = google.refresh.get(form.get("refresh_token") ?? "");
        if (!held) {
          json(response, 400, { error: "invalid_grant" });
          return;
        }
        // Google can rotate it: this fake always does, so a stale one fails.
        google.refresh.delete(form.get("refresh_token") ?? "");
        json(response, 200, issue(held.account, held.scope, true));
        return;
      }
      json(response, 400, { error: "unsupported_grant_type" });
      return;
    }
    const grant = bearer ? google.access.get(bearer) : undefined;
    if (!grant) {
      json(response, 401, { error: { code: 401 } });
      return;
    }
    const account = google.accounts.get(grant.account);
    const allows = (scope: string) =>
      grant.scope.split(" ").some((s) => s.endsWith(scope));
    if (host === "gmail.googleapis.com") {
      const inbox = account?.inbox ?? [];
      if (method === "GET" && url.pathname.endsWith("/messages")) {
        json(response, 200, {
          messages: inbox.map((item) => ({
            id: item.id,
            threadId: item.threadId,
          })),
        });
        return;
      }
      if (method === "GET" && url.pathname.includes("/messages/")) {
        const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
        const found = inbox.find((item) => item.id === id);
        json(response, found ? 200 : 404, found ?? {});
        return;
      }
      if (method === "GET" && url.pathname.includes("/threads/")) {
        const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
        json(response, 200, {
          id,
          messages: inbox.filter((item) => item.threadId === id),
        });
        return;
      }
      if (method === "POST" && url.pathname.endsWith("/drafts")) {
        if (!allows("gmail.compose")) {
          json(response, 403, { error: { code: 403 } });
          return;
        }
        json(response, 200, {
          id: "draft-1",
          message: { id: "dm-1", threadId: "t-ana" },
        });
        return;
      }
      if (method === "POST" && url.pathname.endsWith("/messages/send")) {
        if (!allows("gmail.compose") && !allows("gmail.send")) {
          json(response, 403, { error: { code: 403 } });
          return;
        }
        json(response, 200, { id: "sent-1", threadId: "t-ana" });
        return;
      }
    }
    if (
      host === "www.googleapis.com" &&
      url.pathname.startsWith("/calendar/v3")
    ) {
      const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      if (method === "GET") {
        json(response, 200, { items: [...google.events.values()] });
        return;
      }
      if (!allows("calendar.events")) {
        json(response, 403, { error: { code: 403 } });
        return;
      }
      // A new event, as Google answers one: the event back with its id, the account as its
      // organiser and its guests as sent, and a conflict for an id already made, as a retry gets
      // (scenario 17's hold, SXS2-C2-15's cold check).
      if (method === "POST" && url.pathname.endsWith("/events")) {
        const asked = jsonObjectSchema.parse(JSON.parse(body));
        const made =
          z.string().min(1).safeParse(asked.id).data ??
          `ev-${String(google.events.size + 1)}`;
        if (google.events.has(made)) {
          json(response, 409, { error: { code: 409 } });
          return;
        }
        const event: JsonObject = {
          ...asked,
          id: made,
          status: "confirmed",
          organizer: {
            email: `person-${grant.account}@example.com`,
            self: true,
          },
          htmlLink: `https://www.google.com/calendar/event?eid=${made}`,
        };
        google.events.set(made, event);
        json(response, 200, event);
        return;
      }
      if (method === "PATCH") {
        const event = google.events.get(id);
        if (!event) {
          json(response, 404, {});
          return;
        }
        const changed = {
          ...event,
          ...jsonObjectSchema.parse(JSON.parse(body)),
        };
        google.events.set(id, changed);
        json(response, 200, changed);
        return;
      }
      if (method === "DELETE") {
        const existed = google.events.delete(id);
        response.writeHead(existed ? 204 : 410);
        response.end();
        return;
      }
    }
    if (host === "people.googleapis.com") {
      json(response, 200, {
        results: [
          {
            person: {
              names: [{ displayName: "Ana Ruiz" }],
              emailAddresses: [{ value: "ana@example.com" }],
            },
          },
        ],
      });
      return;
    }
    json(response, 404, {});
  }

  return { world: google, answer: answerGoogle, consent, grant: grantFor };
}
