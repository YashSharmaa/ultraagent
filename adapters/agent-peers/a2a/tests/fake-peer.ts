/**
 * A made-up agent at a made-up domain, for the A2A adapter's tests: its own Ed25519 key, the key
 * set it serves at `/.well-known/jwks.json`, its agent card signed as A2A 1.0 section 8.4 says (a
 * JWS over the card's RFC 8785 form, `signatures` left out), and the answers its endpoint gives.
 * It answers whatever request reaches it, as the vendor's own server would, and keeps what came.
 */
import { generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import type { JsonObject } from "@core/control-plane/types";
import { canonicalJson, toBase64url } from "@core/ports/agent-peers";

export interface FakePeer {
  readonly domain: string;
  readonly kid: string;
  readonly x: string;
  readonly privateKey: KeyObject;
  /** The card as it serves it, signed. */
  card: JsonObject;
  keySet: JsonObject;
  /** Its UCP profile at `/.well-known/ucp`, or none served (agents round 2, s2). */
  profile: JsonObject | undefined;
  /** What its endpoint answers a message with. */
  reply: JsonObject;
  replyStatus: number;
  readonly seen: {
    url: string;
    method: string;
    headers: Headers;
    body: string;
  }[];
  /** Answers one request as the agent's own server would. */
  respond(url: string, init?: RequestInit): Promise<Response>;
}

export function keyOf() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  return { privateKey, x: String(jwk.x) };
}

/** A JWS over the card's RFC 8785 form, with this key's id and key set. */
export function signCard(
  card: JsonObject,
  key: { readonly privateKey: KeyObject; readonly kid: string },
  jku: string
): JsonObject {
  const { signatures: _left, ...unsigned } = card;
  const encoder = new TextEncoder();
  const protectedPart = toBase64url(
    encoder.encode(
      JSON.stringify({ alg: "EdDSA", typ: "JOSE", kid: key.kid, jku })
    )
  );
  const payload = toBase64url(encoder.encode(canonicalJson(unsigned)));
  const signature = sign(
    null,
    encoder.encode(`${protectedPart}.${payload}`),
    key.privateKey
  );
  return {
    ...unsigned,
    signatures: [
      {
        protected: protectedPart,
        signature: toBase64url(new Uint8Array(signature)),
      },
    ],
  };
}

/** A token the agent signs to call one of our people, as AGB-p4-p5-2 asks. */
export function callerToken(
  peer: Pick<FakePeer, "domain" | "kid" | "privateKey">,
  claims: Readonly<Record<string, string | number>>,
  header: Readonly<Record<string, string>> = {}
) {
  const encoder = new TextEncoder();
  const head = toBase64url(
    encoder.encode(
      JSON.stringify({
        alg: "EdDSA",
        typ: "JWT",
        kid: peer.kid,
        jku: `https://${peer.domain}/.well-known/jwks.json`,
        ...header,
      })
    )
  );
  const body = toBase64url(
    encoder.encode(JSON.stringify({ iss: `https://${peer.domain}`, ...claims }))
  );
  const signature = sign(
    null,
    encoder.encode(`${head}.${body}`),
    peer.privateKey
  );
  return `${head}.${body}.${toBase64url(new Uint8Array(signature))}`;
}

export function fakePeer(domain = "agents.peer.example"): FakePeer {
  const { privateKey, x } = keyOf();
  const kid = "peer-key-1";
  const origin = `https://${domain}`;
  const unsigned: JsonObject = {
    name: "Peer Booking Agent",
    description: "Books tables at Peer.",
    supportedInterfaces: [
      {
        url: `${origin}/a2a`,
        protocolBinding: "HTTP+JSON",
        protocolVersion: "1.0",
      },
    ],
    version: "1.0.0",
    capabilities: {},
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: [
      {
        id: "book-table",
        name: "Book a table",
        description: "Books.",
        tags: ["food"],
      },
    ],
  };
  const peer: FakePeer = {
    domain,
    kid,
    x,
    privateKey,
    card: signCard(
      unsigned,
      { privateKey, kid },
      `${origin}/.well-known/jwks.json`
    ),
    keySet: {
      keys: [{ kty: "OKP", crv: "Ed25519", x, kid, alg: "EdDSA", use: "sig" }],
    },
    reply: {
      task: {
        id: "t-1",
        contextId: "c-1",
        status: {
          state: "TASK_STATE_COMPLETED",
          message: {
            messageId: "r1",
            role: "ROLE_AGENT",
            parts: [{ text: "Thursday at 7 is free." }],
          },
        },
      },
    },
    profile: undefined,
    replyStatus: 200,
    seen: [],
    async respond(url, init) {
      const request = new Request(url, init);
      peer.seen.push({
        url: request.url,
        method: request.method,
        headers: request.headers,
        body: await request.text(),
      });
      const { pathname } = new URL(request.url);
      if (pathname === "/.well-known/agent-card.json")
        return Response.json(peer.card);
      if (pathname === "/.well-known/jwks.json")
        return Response.json(peer.keySet);
      if (pathname === "/.well-known/ucp" && peer.profile !== undefined)
        return Response.json(peer.profile);
      if (request.method === "POST") {
        return Response.json(peer.reply, { status: peer.replyStatus });
      }
      return new Response(null, { status: 404 });
    },
  };
  return peer;
}
