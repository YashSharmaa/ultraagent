/**
 * Our agent's own signing key (agent protocols, P2; design section 4): a dedicated Ed25519 key,
 * never the audit ledger's or the mandate desk's, that signs the A2A agent card and is published in
 * our key set. `AGENT_CARD_SIGNING_KEY` is base64 of a 32-byte seed, read through the env module.
 * Unset, nothing is signed and the card and the key set are not served. A development process
 * with none signs with a key of its own made at start, which nothing outside it ever trusts.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import type { KeyObject } from "node:crypto";
import { base64url } from "@core/agent-protocols/discovery";

/** Where a raw Ed25519 seed goes in a PKCS8 document (RFC 8410). */
const ed25519Pkcs8Prefix = Buffer.from(
  "302e020100300506032b657004220420",
  "hex"
);
const seedBytes = 32;

interface AgentIdentity {
  readonly publicJwk: {
    readonly kty: string;
    readonly crv: string;
    readonly x: string;
    readonly kid: string;
  };
  sign(bytes: Uint8Array): Uint8Array;
}

/** The key's id: its JWK thumbprint (RFC 7638), so anyone can work it out from the key set. */
function thumbprintOf(x: string) {
  return base64url(
    createHash("sha256")
      .update(`{"crv":"Ed25519","kty":"OKP","x":"${x}"}`)
      .digest()
  );
}

/** An Ed25519 public key's DER SPKI ends in its 32 raw bytes, which are the JWK's `x` (RFC 8037). */
const rawPublicBytes = 32;

function identityOf(privateKey: KeyObject): AgentIdentity {
  const spki = createPublicKey(privateKey).export({
    format: "der",
    type: "spki",
  });
  const x = base64url(new Uint8Array(spki.subarray(-rawPublicBytes)));
  return {
    publicJwk: { kty: "OKP", crv: "Ed25519", x, kid: thumbprintOf(x) },
    sign: (bytes) => new Uint8Array(sign(null, bytes, privateKey)),
  };
}

/** What reading the key found: the identity, or the issues, by name and shape only. */
export interface AgentIdentityReading {
  readonly identity: AgentIdentity | undefined;
  readonly issues: readonly string[];
}

/** Names and shapes only: a key's value never appears in an issue. */
export function readAgentIdentity(
  readEnv: (name: string) => string | undefined,
  production: boolean
): AgentIdentityReading {
  const text = readEnv("AGENT_CARD_SIGNING_KEY");
  if (text === undefined) {
    if (production) return { identity: undefined, issues: [] };
    return {
      identity: identityOf(generateKeyPairSync("ed25519").privateKey),
      issues: [],
    };
  }
  const seed = Buffer.from(text, "base64");
  if (seed.length !== seedBytes) {
    return {
      identity: undefined,
      issues: ["AGENT_CARD_SIGNING_KEY must be base64 for a 32-byte seed."],
    };
  }
  return {
    identity: identityOf(
      createPrivateKey({
        key: Buffer.concat([ed25519Pkcs8Prefix, seed]),
        format: "der",
        type: "pkcs8",
      })
    ),
    issues: [],
  };
}
