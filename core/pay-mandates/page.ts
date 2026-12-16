/**
 * The mandate's trusted surface (agent protocols, P6; AP2 v0.2's "the Trusted Surface MUST be
 * non-agentic"; decision AGB-p6-p7-3). With `ap2Mandates` on, a drafted mandate is turned on only
 * on a page our code writes, `/pay/mandate/<token>`, which shows its terms as `mandateSummary`
 * words them and takes the person's yes there, never in words a model wrote. The chat carries the
 * link, sent by code straight to the person, and each payment under it still asks in chat (R2X8).
 *
 * The link's token is the desk's own: the draft's id, the hash of exactly the terms it shows, the
 * market and an end, signed with the ledger's key under a text of its own, so it can never pass
 * for a record or a receipt. It names nobody. It is good once: the desk confirms only a draft, so a
 * second tap finds the mandate already on. Pure.
 */
import { z } from "zod";
import { base64url } from "../agent-protocols/discovery";
import type { PaymentCrypto } from "./canonical";
import type { Mandate } from "./types";

const prefix = "mandate-page-v1\n";
const encoder = new TextEncoder();

/** What a link says. Short names, since it rides in an address. */
const pageClaimsSchema = z.strictObject({
  /** The draft mandate's id. */
  m: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/u),
  /** The terms hash the page shows and a yes binds to. */
  h: z.string().regex(/^[a-f0-9]{64}$/u),
  /** The market whose desk confirms it. */
  k: z.string().regex(/^[a-z0-9-]{2,24}$/u),
  /** Its end, in seconds since 1970. */
  e: z.number().int().nonnegative(),
});
type PageClaims = z.infer<typeof pageClaimsSchema>;

function encoded(claims: PageClaims) {
  return base64url(encoder.encode(JSON.stringify(claims)));
}

/** A link's token for this draft, good until `endsAt`. */
export function mandatePageToken(input: {
  readonly crypto: PaymentCrypto;
  readonly mandate: Pick<Mandate, "id" | "termsHash">;
  readonly market: string;
  readonly endsAt: number;
}) {
  const body = encoded({
    m: input.mandate.id,
    h: input.mandate.termsHash,
    k: input.market,
    e: Math.floor(input.endsAt / 1000),
  });
  return `${body}.${input.crypto.sign(`${prefix}${body}`)}`;
}

/** A link's body, read back through its schema; undefined when it is not one of ours. */
function decoded(body: string): PageClaims | undefined {
  try {
    const standard = body.replaceAll("-", "+").replaceAll("_", "/");
    const binary = atob(
      standard.padEnd(Math.ceil(standard.length / 4) * 4, "=")
    );
    const read = pageClaimsSchema.safeParse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0)
        )
      )
    );
    return read.success ? read.data : undefined;
  } catch {
    return undefined;
  }
}

export type PageTokenReading =
  | {
      readonly ok: true;
      readonly mandateId: string;
      readonly termsHash: string;
      readonly market: string;
    }
  | { readonly ok: false; readonly why: "unreadable" | "ended" };

/** What a link's token says, once its signature holds and its end has not passed. */
export function readMandatePageToken(
  crypto: PaymentCrypto,
  token: string,
  now: number
): PageTokenReading {
  if (token.length > 600) return { ok: false, why: "unreadable" };
  const [body = "", signature = "", ...rest] = token.split(".");
  if (rest.length > 0 || body === "" || signature === "") {
    return { ok: false, why: "unreadable" };
  }
  if (!crypto.verify(`${prefix}${body}`, signature, crypto.keyId)) {
    return { ok: false, why: "unreadable" };
  }
  const claims = decoded(body);
  if (claims === undefined) return { ok: false, why: "unreadable" };
  if (claims.e * 1000 <= now) return { ok: false, why: "ended" };
  return {
    ok: true,
    mandateId: claims.m,
    termsHash: claims.h,
    market: claims.k,
  };
}
