/**
 * What both sides of the agent-peers port agree on (agent protocols, P4 and P5; AGB-p4-p5-2): a
 * domain a person may name, base64url both ways, a compact JWS taken apart, and the rules a
 * caller's token is held to before any key is fetched, each way a token can fail named. Our own
 * outbound token has the same shape. Made-up domains.
 */
import { describe, expect, it } from "vitest";
import {
  fromBase64url,
  peerDomainOf,
  peerTokenHolds,
  peerTokenSigningInput,
  readCompactJws,
  toBase64url,
} from "@core/ports/agent-peers";

/** A header's or claims' fields; a field set to null is left out. */
type Fields = Readonly<Record<string, string | number | null>>;

const encode = (value: Fields) =>
  toBase64url(new TextEncoder().encode(JSON.stringify(value)));

const audience = "https://ours.example/a2a/v1/u/AAAAAAAAAAAAAAAAAAAAAA";
const now = 1_800_000_000;

const present = (fields: Fields) =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== null)
  );

function token(header: Fields = {}, claims: Fields = {}, signature = "c2ln") {
  return readCompactJws(
    [
      encode(
        present({
          alg: "EdDSA",
          kid: "k1",
          jku: "https://peer.example/.well-known/jwks.json",
          ...header,
        })
      ),
      encode(
        present({
          iss: "https://peer.example",
          aud: audience,
          iat: now,
          exp: now + 120,
          jti: "j".repeat(20),
          ...claims,
        })
      ),
      signature,
    ].join(".")
  );
}

describe("a domain a person may name", () => {
  it.each([
    ["example.com", "example.com"],
    ["Example.COM", "example.com"],
    ["https://agents.example.com/card", "agents.example.com"],
    ["example.com.", "example.com"],
  ])("%s is %s", (raw, domain) => {
    expect(peerDomainOf(raw)).toBe(domain);
  });

  it.each([
    "localhost",
    "router.local",
    "10.0.0.1",
    "[::1]",
    "example",
    "http://example.com",
    "exa mple.com",
    "example.com:8443",
  ])("%s is not one", (raw) => {
    expect(peerDomainOf(raw)).toBe(undefined);
  });
});

describe("base64url", () => {
  it("goes both ways on RFC 4648's vectors", () => {
    for (const [text, encoded] of [
      ["", ""],
      ["f", "Zg"],
      ["fo", "Zm8"],
      ["foo", "Zm9v"],
      ["foobar", "Zm9vYmFy"],
    ] as const) {
      const bytes = new TextEncoder().encode(text);
      expect(toBase64url(bytes)).toBe(encoded);
      expect(fromBase64url(encoded)).toEqual(bytes);
    }
    expect(fromBase64url("a+b")).toBe(undefined);
    expect(fromBase64url("a")).toBe(undefined);
  });
});

describe("a caller's token (AGB-p4-p5-2)", () => {
  it("holds with its origin, key, key set and id", () => {
    const read = token();
    if (!read) throw new Error("not read");
    expect(peerTokenHolds(read, { audience, nowSeconds: now + 5 })).toEqual({
      ok: true,
      origin: "https://peer.example",
      domain: "peer.example",
      kid: "k1",
      jku: "https://peer.example/.well-known/jwks.json",
      jti: "j".repeat(20),
      expiresAt: now + 120,
    });
  });

  it.each([
    ["algorithm", { alg: "HS256" }, {}],
    ["issuer", {}, { iss: "http://peer.example" }],
    ["issuer", {}, { iss: "https://peer.example/path" }],
    ["issuer", {}, { iss: "https://10.0.0.1" }],
    ["key_set", { jku: "https://elsewhere.example/.well-known/jwks.json" }, {}],
    ["key_set", { jku: "https://peer.example/keys.json" }, {}],
    ["audience", {}, { aud: "https://ours.example/a2a/v1/u/other" }],
    ["time", {}, { exp: now + 301 }],
    ["time", {}, { iat: now - 1000, exp: now - 900 }],
    ["time", {}, { iat: now + 200, exp: now + 300 }],
    ["id", {}, { jti: "short" }],
    ["malformed", { kid: null }, {}],
  ])("is refused for its %s", (reason, header, claims) => {
    const read = token(header, claims);
    if (!read) throw new Error("not read");
    expect(peerTokenHolds(read, { audience, nowSeconds: now })).toEqual({
      ok: false,
      reason,
    });
  });

  it("is nothing where it is not a compact JWS", () => {
    expect(readCompactJws("a.b")).toBe(undefined);
    expect(readCompactJws("not.json.here")).toBe(undefined);
    expect(readCompactJws(`${"a".repeat(5000)}.b.c`)).toBe(undefined);
    expect(token({}, { iat: "now" })).toBe(undefined);
  });

  it("is the shape our own outbound token takes, so ours holds where we check theirs", () => {
    const built = peerTokenSigningInput({
      origin: "https://peer.example",
      kid: "k1",
      audience,
      nowSeconds: now,
      jti: "j".repeat(32),
    });
    const read = readCompactJws(built.token(new Uint8Array([1, 2, 3])));
    if (!read) throw new Error("not read");
    expect(new TextDecoder().decode(read.signingInput)).toBe(
      new TextDecoder().decode(built.bytes)
    );
    expect(peerTokenHolds(read, { audience, nowSeconds: now })).toMatchObject({
      ok: true,
      origin: "https://peer.example",
    });
  });
});
