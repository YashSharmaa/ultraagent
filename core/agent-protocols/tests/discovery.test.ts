/**
 * Our discovery documents, pure (agent protocols, P2): the A2A card's shape for 1.0 and 0.3, its
 * signing input as A2A 1.0 section 8.4.2 builds it, base64url on RFC 4648's vectors, and the two
 * OAuth metadata documents bound to our own origin. Made-up origin.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  agentCard,
  base64url,
  cardSignatureHeader,
  cardSigningInput,
  clientMetadataDocument,
  protectedResourceMetadata,
  signedAgentCard,
} from "@core/agent-protocols/discovery";
import { canonicalJson } from "@core/agent-protocols/jcs";
import type { JsonValue } from "@core/control-plane/types";

const origin = "https://agent.example";
const card = agentCard({ product: "Product", origin, version: "1.0.0" });

/** Every value a document holds that A2A would leave out of the signed form as a default. */
function defaults(value: JsonValue, at = "$"): string[] {
  if (value === false || value === "" || value === 0) return [at];
  if (Array.isArray(value)) {
    return value.length === 0
      ? [at]
      : value.flatMap((item, index) =>
          defaults(item, `${at}[${String(index)}]`)
        );
  }
  if (value instanceof Object) {
    return Object.entries(value).flatMap(([name, item]) =>
      defaults(item, `${at}.${name}`)
    );
  }
  return [];
}

const encode = (value: JsonValue) =>
  base64url(new TextEncoder().encode(canonicalJson(value)));

const skillIds = z.array(z.looseObject({ id: z.string() }));

describe("base64url (RFC 4648, section 10, without padding)", () => {
  it.each([
    ["", ""],
    ["f", "Zg"],
    ["fo", "Zm8"],
    ["foo", "Zm9v"],
    ["foob", "Zm9vYg"],
    ["fooba", "Zm9vYmE"],
    ["foobar", "Zm9vYmFy"],
  ])("%s", (text, encoded) => {
    expect(base64url(new TextEncoder().encode(text))).toBe(encoded);
  });

  it("uses the URL-safe alphabet", () => {
    expect(base64url(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe("-_-_");
  });
});

describe("the agent card", () => {
  it("advertises A2A 1.0 and 0.3 at one endpoint on our own origin", () => {
    expect(card.supportedInterfaces).toEqual([
      {
        url: `${origin}/a2a/v1`,
        protocolBinding: "HTTP+JSON",
        protocolVersion: "1.0",
      },
      {
        url: `${origin}/a2a/v1`,
        protocolBinding: "HTTP+JSON",
        protocolVersion: "0.3",
      },
    ]);
    expect(card.url).toBe(`${origin}/a2a/v1`);
    expect(card.protocolVersion).toBe("0.3.0");
    expect(card.preferredTransport).toBe("HTTP+JSON");
  });

  it("holds A2A 1.0's required fields, and the three skills of the design", () => {
    for (const field of [
      "name",
      "description",
      "supportedInterfaces",
      "version",
      "capabilities",
      "defaultInputModes",
      "defaultOutputModes",
      "skills",
    ]) {
      expect(card).toHaveProperty(field);
    }
    expect(skillIds.parse(card.skills).map((skill) => skill.id)).toEqual([
      "request-meeting",
      "send-offer",
      "ask-availability",
    ]);
  });

  it("holds no default value, which A2A would drop from the signed form and break the signature", () => {
    expect(defaults(card)).toEqual([]);
  });

  it("signs BASE64URL(protected) '.' BASE64URL(JCS(card)), with its signatures left out", () => {
    const header = cardSignatureHeader({ origin, kid: "key-1" });
    expect(header).toEqual({
      alg: "EdDSA",
      typ: "JOSE",
      kid: "key-1",
      jku: `${origin}/.well-known/jwks.json`,
    });
    const { protectedPart, bytes } = cardSigningInput(card, header);
    expect(new TextDecoder().decode(bytes)).toBe(
      `${encode(header)}.${encode(card)}`
    );
    const signed = signedAgentCard(card, protectedPart, new Uint8Array([1, 2]));
    expect(signed.signatures).toEqual([
      { protected: protectedPart, signature: "AQI" },
    ]);
    // A signed card's input is the unsigned card's: the signatures are never signed over.
    expect(cardSigningInput(signed, header).bytes).toEqual(bytes);
  });
});

describe("the OAuth metadata documents", () => {
  it("binds the MCP server's resource to /mcp on our origin, with us as its authorization server and its one scope (P3)", () => {
    expect(protectedResourceMetadata({ product: "Product", origin })).toEqual({
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      scopes_supported: ["agent:invoke"],
      resource_name: "Product",
    });
  });

  it("names our client by its own URL, a public client with one return on our origin", () => {
    expect(clientMetadataDocument({ product: "Product", origin })).toEqual({
      client_id: `${origin}/oauth/client.json`,
      client_name: "Product",
      client_uri: origin,
      redirect_uris: [`${origin}/connect/mcp/callback`],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });
});
