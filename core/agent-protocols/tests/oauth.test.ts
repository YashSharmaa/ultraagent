/**
 * Our MCP server's authorization server, the pure half (agent protocols, P3; AGP3, AGB-p3-3): what
 * an authorization request may ask (PKCE S256, our one scope, our one resource), when its errors go
 * back to the client and when only a page is shown, what a client's metadata document must say,
 * the token request, our metadata and the bearer challenge, and the document read through a
 * pinned egress that refuses a private address, a redirect and an oversized body. Made-up hosts.
 */
import { describe, expect, it } from "vitest";
import {
  authorizationServerMetadata,
  bearerChallenge,
  clientIdAllowed,
  fetchClientDocument,
  isRegisteredClientId,
  readAuthorizeRequest,
  readClientDocument,
  readRegistrationRequest,
  readTokenRequest,
  redirectUriAllowed,
  registeredClientNaming,
  registrationAnswer,
  returnAddress,
} from "@core/agent-protocols/oauth";
import type { PinnedEgress } from "@core/ports/common";

const origin = "https://app.example";
const clientId = "https://client.example/oauth/client.json";
const redirectUri = "https://client.example/callback";
const challenge = "c".repeat(43);

/** A well-formed request's query, with any parameter changed or (as undefined) left out. */
function query(overrides: Readonly<Record<string, string | undefined>> = {}) {
  const base = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "s1",
    scope: "agent:invoke",
    resource: `${origin}/mcp`,
  };
  const params = new URLSearchParams(base);
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) params.delete(name);
    else params.set(name, value);
  }
  return params;
}

describe("an authorization request", () => {
  it("reads a well-formed request bound to our resource and scope", () => {
    expect(readAuthorizeRequest(query(), origin)).toEqual({
      outcome: "request",
      request: {
        clientId,
        redirectUri,
        codeChallenge: challenge,
        state: "s1",
        scope: "agent:invoke",
        resource: `${origin}/mcp`,
      },
    });
    // No resource and no scope still bind to ours.
    const bare = readAuthorizeRequest(
      query({ resource: undefined, scope: undefined }),
      origin
    );
    expect(bare.outcome === "request" && bare.request.resource).toBe(
      `${origin}/mcp`
    );
  });

  it("shows a page, sending the browser nowhere, when the client or its return cannot be trusted", () => {
    for (const bad of [
      { client_id: undefined },
      { client_id: "http://client.example/client.json" },
      { client_id: "https://client.example/" },
      { client_id: "https://127.0.0.1/client.json" },
      { client_id: "https://intranet/client.json" },
      { client_id: "https://user:pw@client.example/client.json" },
      { redirect_uri: undefined },
      { redirect_uri: "http://client.example/callback" },
      { redirect_uri: "https://client.example/callback#x" },
      { redirect_uri: "javascript:alert(1)" },
    ]) {
      expect(readAuthorizeRequest(query(bad), origin).outcome).toBe("page");
    }
    const twice = query();
    twice.append("client_id", "https://other.example/client.json");
    expect(readAuthorizeRequest(twice, origin).outcome).toBe("page");
  });

  it("sends the rest back to the client as errors, PKCE S256 only, our scope and resource only", () => {
    for (const [bad, error] of [
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge: undefined }, "invalid_request"],
      [{ code_challenge: "short" }, "invalid_request"],
      [{ scope: "agent:invoke mail.read" }, "invalid_scope"],
      [{ resource: "https://other.example/mcp" }, "invalid_target"],
    ] as const) {
      expect(readAuthorizeRequest(query(bad), origin)).toMatchObject({
        outcome: "redirect",
        clientId,
        redirectUri,
        state: "s1",
        error,
      });
    }
  });

  it("allows a desktop client's loopback return, and only over http on loopback", () => {
    expect(redirectUriAllowed("http://127.0.0.1:33418/callback")).toBe(true);
    expect(redirectUriAllowed("http://localhost:8080/cb")).toBe(true);
    expect(redirectUriAllowed("http://example.com/cb")).toBe(false);
    expect(clientIdAllowed("https://client.example/a/../client.json")).toBe(
      false
    );
  });

  it("goes back with our issuer named, keeping the return's own query", () => {
    expect(
      returnAddress("https://client.example/cb?x=1", {
        code: "abc",
        state: "s1",
        iss: origin,
        error: undefined,
      })
    ).toBe(
      "https://client.example/cb?x=1&code=abc&state=s1&iss=https%3A%2F%2Fapp.example"
    );
  });
});

describe("a client's metadata document", () => {
  const document = {
    client_id: clientId,
    client_name: "Client‮reversed\u0007 app",
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
  };

  it("names the client by its own cleaned words beside its host", () => {
    expect(readClientDocument(document, clientId, redirectUri)).toEqual({
      name: "Clientreversed app",
      host: "client.example",
    });
    const { client_name: _name, ...unnamed } = document;
    expect(readClientDocument(unnamed, clientId, redirectUri)).toEqual({
      name: "client.example",
      host: "client.example",
    });
  });

  it("refuses one read from another id, one that does not list the return, and a confidential client", () => {
    expect(
      readClientDocument(
        { ...document, client_id: "https://other.example/c.json" },
        clientId,
        redirectUri
      )
    ).toBeUndefined();
    expect(
      readClientDocument(document, clientId, "https://client.example/other")
    ).toBeUndefined();
    expect(
      readClientDocument(
        { ...document, token_endpoint_auth_method: "client_secret_basic" },
        clientId,
        redirectUri
      )
    ).toBeUndefined();
    expect(readClientDocument("not a document", clientId, redirectUri)).toBe(
      undefined
    );
  });
});

describe("a token request", () => {
  it("reads a code exchange and a refresh, and refuses the rest", () => {
    const verifier = "v".repeat(43);
    expect(
      readTokenRequest(
        new URLSearchParams({
          grant_type: "authorization_code",
          code: "abc",
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
        })
      )
    ).toEqual({
      grant: "authorization_code",
      code: "abc",
      redirectUri,
      clientId,
      verifier,
      resource: undefined,
    });
    expect(
      readTokenRequest(
        new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: "r",
          client_id: clientId,
        })
      )
    ).toMatchObject({ grant: "refresh_token", refreshToken: "r" });
    expect(
      readTokenRequest(
        new URLSearchParams({
          grant_type: "client_credentials",
          client_id: clientId,
        })
      )
    ).toEqual({ error: "unsupported_grant_type" });
    expect(
      readTokenRequest(
        new URLSearchParams({
          grant_type: "authorization_code",
          code: "abc",
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: "short",
        })
      )
    ).toEqual({ error: "invalid_request" });
  });
});

describe("what we publish", () => {
  it("says our endpoints, S256 only, public clients and metadata documents, and our issuer on returns", () => {
    expect(authorizationServerMetadata(origin)).toMatchObject({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("names the registration endpoint only where registration is on (AGR-s1-6)", () => {
    expect(authorizationServerMetadata(origin)).not.toHaveProperty(
      "registration_endpoint"
    );
    expect(
      authorizationServerMetadata(origin, { registration: true })
    ).toMatchObject({
      registration_endpoint: `${origin}/oauth/register`,
      client_id_metadata_document_supported: true,
    });
  });

  it("challenges with our protected-resource metadata and scope", () => {
    expect(bearerChallenge({ origin })).toBe(
      'Bearer resource_metadata="https://app.example/.well-known/oauth-protected-resource/mcp", scope="agent:invoke"'
    );
    expect(bearerChallenge({ origin, error: "invalid_token" })).toContain(
      'error="invalid_token"'
    );
  });
});

/** A pinned egress that resolves every name to `address` and says what it was asked to fetch. */
function egress(
  address: string,
  respond: (init: RequestInit) => Response
): PinnedEgress & { readonly asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    resolve: () => Promise.resolve([{ address, family: 4 }]),
    fetch: (url, init, to) => {
      asked.push(`${url.href} ${to.address} ${String(init.redirect)}`);
      return Promise.resolve(respond(init));
    },
  };
}

describe("reading a client's document", () => {
  const limits = { maxBytes: 64, timeoutMs: 1000 };

  it("reads it from a public address, connecting where it checked and following no redirect", async () => {
    const fake = egress("93.184.216.34", () =>
      Response.json({ client_id: clientId })
    );
    await expect(
      fetchClientDocument(fake, clientId, limits, AbortSignal.timeout(1000))
    ).resolves.toEqual({ ok: true, document: { client_id: clientId } });
    expect(fake.asked).toEqual([`${clientId} 93.184.216.34 manual`]);
  });

  it("refuses a name that resolves to a private address, a redirect, a large body and no egress", async () => {
    const inside = egress("10.0.0.5", () => Response.json({}));
    await expect(
      fetchClientDocument(inside, clientId, limits, AbortSignal.timeout(1000))
    ).resolves.toEqual({ ok: false, reason: "refused" });
    expect(inside.asked).toEqual([]);
    const moved = egress(
      "93.184.216.34",
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://10.0.0.5/" },
        })
    );
    await expect(
      fetchClientDocument(moved, clientId, limits, AbortSignal.timeout(1000))
    ).resolves.toEqual({ ok: false, reason: "status" });
    const large = egress(
      "93.184.216.34",
      () => new Response(JSON.stringify({ pad: "x".repeat(200) }))
    );
    await expect(
      fetchClientDocument(large, clientId, limits, AbortSignal.timeout(1000))
    ).resolves.toEqual({ ok: false, reason: "too_large" });
    await expect(
      fetchClientDocument(
        undefined,
        clientId,
        limits,
        AbortSignal.timeout(1000)
      )
    ).resolves.toEqual({ ok: false, reason: "refused" });
  });
});

/** What a registration with at most two returns comes to: taken, or RFC 7591's error. */
function refused(body: Parameters<typeof readRegistrationRequest>[0]) {
  const read = readRegistrationRequest(body, 2);
  return read.ok ? "taken" : read.error;
}

describe("Dynamic Client Registration (RFC 7591; AGR-s1-6)", () => {
  const loopback = "http://127.0.0.1:7777/oauth/callback";

  it("takes a public client with returns a sign-in may go back to, and keeps only its name and returns", () => {
    const read = readRegistrationRequest(
      {
        client_name: "Desk\u202eAssistant\n",
        redirect_uris: [loopback, loopback, redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: "agent:invoke",
        logo_uri: "https://tracker.example/logo.png",
        jwks_uri: "https://tracker.example/jwks",
      },
      5
    );
    expect(read).toEqual({
      ok: true,
      client: {
        clientName: "DeskAssistant",
        redirectUris: [loopback, redirectUri],
      },
    });
    // A client that names nothing else is the code grant, public, with PKCE.
    expect(
      readRegistrationRequest({ redirect_uris: [loopback] }, 5)
    ).toMatchObject({ ok: true });
  });

  it("fails closed on a confidential client, another grant or scope, and a return it may not use", () => {
    expect(refused({})).toBe("invalid_client_metadata");
    expect(refused([])).toBe("invalid_client_metadata");
    expect(refused({ redirect_uris: [] })).toBe("invalid_client_metadata");
    expect(
      refused({
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "client_secret_basic",
      })
    ).toBe("invalid_client_metadata");
    expect(
      refused({ redirect_uris: [redirectUri], grant_types: ["implicit"] })
    ).toBe("invalid_client_metadata");
    expect(
      refused({
        redirect_uris: [redirectUri],
        grant_types: ["refresh_token"],
      })
    ).toBe("invalid_client_metadata");
    expect(
      refused({
        redirect_uris: [redirectUri],
        grant_types: ["client_credentials", "authorization_code"],
      })
    ).toBe("invalid_client_metadata");
    expect(
      refused({ redirect_uris: [redirectUri], response_types: ["token"] })
    ).toBe("invalid_client_metadata");
    expect(
      refused({ redirect_uris: [redirectUri], scope: "agent:invoke mail" })
    ).toBe("invalid_client_metadata");
    expect(refused({ redirect_uris: ["http://client.example/cb"] })).toBe(
      "invalid_redirect_uri"
    );
    expect(refused({ redirect_uris: [`${redirectUri}#x`] })).toBe(
      "invalid_redirect_uri"
    );
    expect(refused({ redirect_uris: ["javascript:alert(1)"] })).toBe(
      "invalid_redirect_uri"
    );
    expect(
      refused({
        redirect_uris: [
          "https://a.example/cb",
          "https://b.example/cb",
          "https://c.example/cb",
        ],
      })
    ).toBe("invalid_redirect_uri");
  });

  it("answers with an id that is never an https address, and no secret", () => {
    const registeredId = `dcr-${"A".repeat(43)}`;
    const answer = registrationAnswer({
      clientId: registeredId,
      issuedAt: new Date("2026-11-26T00:00:00Z"),
      client: { clientName: "Desk", redirectUris: [loopback] },
    });
    expect(answer).toEqual({
      client_id: registeredId,
      client_id_issued_at: 1_795_651_200,
      client_name: "Desk",
      redirect_uris: [loopback],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: "agent:invoke",
    });
    expect(JSON.stringify(answer)).not.toContain("secret");
    expect(isRegisteredClientId(registeredId)).toBe(true);
    expect(isRegisteredClientId(`dcr-${"A".repeat(42)}`)).toBe(false);
    expect(isRegisteredClientId(registeredId.replace("dcr-", "https://"))).toBe(
      false
    );
    expect(clientIdAllowed(registeredId)).toBe(false);
  });

  it("lets a registered id start a sign-in, and goes on only to a return it registered", () => {
    const registeredId = `dcr-${"B".repeat(43)}`;
    const reading = readAuthorizeRequest(
      query({ client_id: registeredId, redirect_uri: loopback }),
      origin
    );
    expect(reading).toMatchObject({
      outcome: "request",
      request: { clientId: registeredId, redirectUri: loopback },
    });
    const client = { clientName: "", redirectUris: [loopback] };
    expect(registeredClientNaming(client, loopback)).toEqual({
      name: "127.0.0.1",
      host: "127.0.0.1",
    });
    expect(
      registeredClientNaming(client, "http://127.0.0.1:7777/other")
    ).toBeUndefined();
    expect(
      registeredClientNaming(
        { clientName: "Desk", redirectUris: [redirectUri] },
        redirectUri
      )
    ).toEqual({ name: "Desk", host: "client.example" });
  });
});
