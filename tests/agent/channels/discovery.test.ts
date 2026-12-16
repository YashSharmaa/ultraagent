/**
 * Discovery for other agents and MCP clients (agent protocols, P2; AGB-p1-p2-2), on the real
 * channel and a real composition on the real config: the agent card verifies against the key set
 * on its own origin, over its JCS form with its signatures left out (A2A 1.0, 8.4), names no vendor,
 * and goes away with its switch, its origin or its key. The origin and the seed are made up.
 */
import { createPublicKey, verify } from "node:crypto";
import type * as EveChannels from "eve/channels";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { readAgentIdentity } from "@compose/agent-identity";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { canonicalJson } from "@core/agent-protocols/jcs";
import type { JsonObject } from "@core/control-plane/types";

const origin = "https://agent.example";
const seed = Buffer.alloc(32, 7).toString("base64");

interface State {
  /** The deployment's public address, or none, as `publicOrigin` reads it. */
  origin: string | undefined;
  /** Whether this process holds its signing key. */
  signing: boolean;
  /** Database rows over the file, as `pnpm ctl set` writes them. */
  rows: { path: string; value: boolean }[];
}

const state = vi.hoisted((): State => ({
  origin: "https://agent.example",
  signing: true,
  rows: [],
}));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  // The channel value hides its parts. A test needs to call them.
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@shared/environment/origin", () => ({
  publicOrigin: () => state.origin,
}));
vi.mock("@compose/production", async () => {
  const identity = readAgentIdentity(
    (name) =>
      name === "AGENT_CARD_SIGNING_KEY"
        ? Buffer.alloc(32, 7).toString("base64")
        : undefined,
    true
  ).identity;
  return {
    agentIdentity: () => (state.signing ? identity : undefined),
    productionComposition: {
      source: {
        effective: async () => {
          const { adapterRegistry: registry } =
            await import("@compose/registry");
          const { buildEffectiveControlPlane } =
            await import("@core/control-plane/overrides");
          const { default: file } = await import("@config/control-plane");
          return buildEffectiveControlPlane({
            file,
            declarations: registry.map((definition) => definition.handling),
            layers: [{ source: "db", entries: state.rows }],
          });
        },
      },
    },
  };
});

const { default: channel } = await import("@agent/channels/discovery");

interface CapturedDefinition {
  readonly routes: readonly {
    readonly path: string;
    readonly method: string;
    handler(
      request: Request,
      context: { params: Record<string, string> }
    ): Promise<Response>;
  }[];
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged, and these are the
// parts of that definition a channel hands to the framework.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const { routes } = channel as unknown as CapturedDefinition;

async function get(path: string) {
  const route = routes.find((candidate) => candidate.path === path);
  if (!route) throw new Error(`No route ${path}`);
  return route.handler(new Request(`${origin}${path}`), { params: {} });
}

const jsonObject = z.record(z.string(), z.json());
const signatureSchema = z.strictObject({
  protected: z.string(),
  signature: z.string(),
});
const jwkSchema = z.looseObject({
  kty: z.literal("OKP"),
  crv: z.literal("Ed25519"),
  x: z.string(),
  kid: z.string(),
  alg: z.literal("EdDSA"),
  use: z.literal("sig"),
});

const fromBase64url = (text: string) => Buffer.from(text, "base64url");

beforeEach(() => {
  state.origin = origin;
  state.signing = true;
  state.rows = [];
});

describe("our agent card (A2A 1.0, 8.4)", () => {
  it("verifies against the one key in the key set on its own origin, over its JCS form without its signatures", async () => {
    const cardResponse = await get("/.well-known/agent-card.json");
    expect(cardResponse.status).toBe(200);
    const card = jsonObject.parse(await cardResponse.json());
    const [signature] = z
      .array(signatureSchema)
      .length(1)
      .parse(card.signatures);
    if (!signature) throw new Error("No signature");
    const header = z
      .strictObject({
        alg: z.literal("EdDSA"),
        typ: z.literal("JOSE"),
        kid: z.string(),
        jku: z.string(),
      })
      .parse(JSON.parse(fromBase64url(signature.protected).toString("utf8")));
    // The key set it names is on the card's own origin, and holds the key it names.
    expect(new URL(header.jku).origin).toBe(origin);
    expect(new URL(header.jku).pathname).toBe("/.well-known/jwks.json");
    const keys = z
      .strictObject({ keys: z.array(jwkSchema).length(1) })
      .parse(await (await get("/.well-known/jwks.json")).json()).keys;
    const [jwk] = keys;
    if (!jwk) throw new Error("No key");
    expect(jwk.kid).toBe(header.kid);
    // RFC 7638's thumbprint, worked out by the reader alone.
    const { createHash } = await import("node:crypto");
    expect(
      createHash("sha256")
        .update(`{"crv":"Ed25519","kty":"OKP","x":"${jwk.x}"}`)
        .digest("base64url")
    ).toBe(jwk.kid);
    const { signatures: _signatures, ...signed } = card;
    const payload = Buffer.from(canonicalJson(signed)).toString("base64url");
    const key = createPublicKey({
      key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x },
      format: "jwk",
    });
    expect(
      verify(
        null,
        Buffer.from(`${signature.protected}.${payload}`),
        key,
        fromBase64url(signature.signature)
      )
    ).toBe(true);
    // A changed card no longer verifies.
    const changed = Buffer.from(
      canonicalJson({ ...signed, name: "Someone else" })
    ).toString("base64url");
    expect(
      verify(
        null,
        Buffer.from(`${signature.protected}.${changed}`),
        key,
        fromBase64url(signature.signature)
      )
    ).toBe(false);
  });

  it("names our product and its skills, and no vendor of ours", async () => {
    // Its words, not its signature's base64, where any three letters can turn up.
    const { signatures: _signatures, ...words } = jsonObject.parse(
      await (await get("/.well-known/agent-card.json")).json()
    );
    const text = JSON.stringify(words);
    expect(text).toContain(controlPlane.product.name);
    const vendors = [
      ...new Set(
        adapterRegistry
          .map((definition) => definition.handling.vendor)
          .filter((vendor) => vendor.kind === "third-party")
          .map((vendor) => vendor.name)
      ),
    ];
    expect(vendors.length).toBeGreaterThan(20);
    expect(
      vendors.filter((name) =>
        new RegExp(
          `\\b${name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\b`,
          "iu"
        ).test(text)
      )
    ).toEqual([]);
  });

  it("is cached an hour by whoever reads it, and readable from any page", async () => {
    const response = await get("/.well-known/agent-card.json");
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("the OAuth metadata documents", () => {
  it("serves the MCP server's protected-resource metadata and our client's metadata document, on our origin", async () => {
    const resource = jsonObject.parse(
      await (await get("/.well-known/oauth-protected-resource/mcp")).json()
    );
    expect(resource.resource).toBe(`${origin}/mcp`);
    expect(resource.authorization_servers).toEqual([origin]);
    const client: JsonObject = jsonObject.parse(
      await (await get("/oauth/client.json")).json()
    );
    expect(client.client_id).toBe(`${origin}/oauth/client.json`);
    expect(client.redirect_uris).toEqual([`${origin}/connect/mcp/callback`]);
    expect(client.token_endpoint_auth_method).toBe("none");
  });
});

describe("what takes discovery down", () => {
  const paths = [
    "/.well-known/agent-card.json",
    "/.well-known/jwks.json",
    "/.well-known/oauth-protected-resource/mcp",
    "/oauth/client.json",
  ];

  it("serves exactly these four paths, and Web Bot Auth's key directory beside them (P7)", () => {
    expect(
      routes.map((route) => `${route.method} ${route.path}`).toSorted()
    ).toEqual(
      [...paths, "/.well-known/http-message-signatures-directory"]
        .map((path) => `GET ${path}`)
        .toSorted()
    );
  });

  it("is a 404 everywhere once agentDiscovery is off in every market", async () => {
    const declaring = Object.entries(controlPlane.markets)
      .filter(([, market]) => market.features.agentDiscovery === true)
      .map(([id]) => id);
    expect(declaring.length).toBeGreaterThan(0);
    state.rows = declaring.map((id) => ({
      path: `markets.${id}.features.agentDiscovery`,
      value: false,
    }));
    const statuses = await Promise.all(
      paths.map(async (path) => (await get(path)).status)
    );
    expect(statuses).toEqual(paths.map(() => 404));
  });

  it("is a 404 with no public address to name", async () => {
    state.origin = undefined;
    const statuses = await Promise.all(
      paths.map(async (path) => (await get(path)).status)
    );
    expect(statuses).toEqual(paths.map(() => 404));
  });

  it("serves no card and no key set where this process holds no signing key", async () => {
    state.signing = false;
    expect((await get("/.well-known/agent-card.json")).status).toBe(404);
    expect((await get("/.well-known/jwks.json")).status).toBe(404);
    expect((await get("/oauth/client.json")).status).toBe(200);
  });
});

describe("the signing key (AGENT_CARD_SIGNING_KEY)", () => {
  it("is read from a 32-byte seed, and a wrong one is named by its shape and never its value", () => {
    expect(readAgentIdentity(() => seed, true).identity).toBeDefined();
    const wrong = "c2hvcnQ=";
    const reading = readAgentIdentity(() => wrong, true);
    expect(reading.identity).toBeUndefined();
    expect(reading.issues).toEqual([
      "AGENT_CARD_SIGNING_KEY must be base64 for a 32-byte seed.",
    ]);
    expect(reading.issues.join(" ")).not.toContain(wrong);
  });

  it("signs nothing in production without it, and with a key of its own in development", () => {
    expect(readAgentIdentity(() => undefined, true).identity).toBeUndefined();
    expect(readAgentIdentity(() => undefined, false).identity).toBeDefined();
  });

  it("is the same key for the same seed, so a restart keeps the card's key", () => {
    const one = readAgentIdentity(() => seed, true).identity?.publicJwk;
    const two = readAgentIdentity(() => seed, true).identity?.publicJwk;
    expect(one).toEqual(two);
  });
});

describe("Web Bot Auth's key directory (P7; AGB-p6-p7-6)", () => {
  const directory = "/.well-known/http-message-signatures-directory";

  it("lists our agent's one key by its thumbprint, in the draft's media type, the response signed over our authority", async () => {
    const response = await get(directory);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/http-message-signatures-directory+json"
    );
    const body = await response.text();
    const keys = z
      .object({ keys: z.array(jwkSchema.omit({ alg: true, use: true })) })
      .parse(JSON.parse(body)).keys;
    expect(keys).toHaveLength(1);
    const card = z
      .object({ keys: z.array(jwkSchema) })
      .parse(await (await get("/.well-known/jwks.json")).json()).keys[0];
    // The same key as the card's key set: both say "this is our agent".
    expect(keys[0]?.x).toBe(card?.x);
    expect(keys[0]?.kid).toBe(card?.kid);
    const { createHash } = await import("node:crypto");
    const digest = createHash("sha256").update(body).digest("base64");
    expect(response.headers.get("content-digest")).toBe(`sha-256=:${digest}:`);
    const input = response.headers.get("signature-input") ?? "";
    expect(input).toContain('tag="http-message-signatures-directory"');
    const params = input.replace(/^binding=/u, "");
    const base = [
      `"@authority";req: agent.example`,
      `"content-digest": sha-256=:${digest}:`,
      `"@signature-params": ${params}`,
    ].join("\n");
    const signature =
      /^binding=:([^:]+):$/u.exec(
        response.headers.get("signature") ?? ""
      )?.[1] ?? "";
    const publicKey = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: keys[0]?.x ?? "" },
      format: "jwk",
    });
    expect(
      verify(
        null,
        Buffer.from(base),
        publicKey,
        Buffer.from(signature, "base64")
      )
    ).toBe(true);
  });

  it("is a 404 once webBotAuth is off in every market, or with no key here", async () => {
    state.signing = false;
    expect((await get(directory)).status).toBe(404);
    state.signing = true;
    state.rows = Object.entries(controlPlane.markets)
      .filter(([, market]) => market.features.webBotAuth === true)
      .map(([id]) => ({
        path: `markets.${id}.features.webBotAuth`,
        value: false,
      }));
    expect(state.rows.length).toBeGreaterThan(0);
    expect((await get(directory)).status).toBe(404);
  });
});
