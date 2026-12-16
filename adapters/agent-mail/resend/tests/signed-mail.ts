/**
 * A mail signed with DKIM at test time, by a key made for the test, as a mail provider's own
 * outbound server signs it (RFC 6376, relaxed/relaxed, rsa-sha256), so a test can date it now.
 * Its canonical forms are written here on their own, not taken from the code that checks them,
 * and that code is checked against dkimpy's own signatures as well (`dkim.test.ts`). Nothing here
 * reaches a real domain: every name is on a reserved test domain.
 */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";

export interface TestSigner {
  readonly domain: string;
  readonly selector: string;
  /** Where DNS would hold its key, and the `p=` it would hold there. */
  readonly record: string;
  readonly publicKey: string;
  readonly privateKey: KeyObject;
}

/** A key of its own for `domain`, under `selector`. */
export function testSigner(domain: string, selector = "t1"): TestSigner {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  return {
    domain,
    selector,
    record: `${selector}._domainkey.${domain}`,
    publicKey: publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
    privateKey,
  };
}

/** RFC 6376 3.4.4, relaxed body: runs of space as one, none at a line's end, no empty tail. */
function relaxedBody(body: string) {
  const lines = body
    .split("\r\n")
    .map((line) => line.replaceAll(/[ \t]+/gu, " ").replace(/ +$/u, ""));
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  return lines.length === 0 ? "" : `${lines.join("\r\n")}\r\n`;
}

/** RFC 6376 3.4.2, relaxed header: lower-case name, unfolded, runs of space as one, trimmed. */
function relaxedHeader(line: string) {
  const colon = line.indexOf(":");
  const name = line.slice(0, colon).trim().toLowerCase();
  const value = line
    .slice(colon + 1)
    .replaceAll(/\r\n(?=[ \t])/gu, "")
    .replaceAll(/[ \t]+/gu, " ")
    .trim();
  return `${name}:${value}`;
}

/**
 * The message with a DKIM-Signature on top, over the header fields `covers` names (each the one
 * the message has, a name it lacks signing nothing) and its body. `head` is one line a field.
 */
export function signedMessage(input: {
  readonly signer: TestSigner;
  readonly head: readonly string[];
  readonly body: string;
  readonly covers: readonly string[];
  readonly at: number;
  /** More tags, signed with the rest, such as `x=` or `l=`. */
  readonly tags?: string | undefined;
}) {
  const body = input.body.replaceAll(/\r?\n/gu, "\r\n");
  const bodyHash = createHash("sha256")
    .update(Buffer.from(relaxedBody(body), "latin1"))
    .digest("base64");
  const signedHead = input.covers.flatMap((name) => {
    const line = input.head.findLast((each) =>
      each.toLowerCase().startsWith(`${name.toLowerCase()}:`)
    );
    return line === undefined ? [] : [`${relaxedHeader(line)}\r\n`];
  });
  const more = input.tags === undefined ? "" : ` ${input.tags};`;
  const unsigned = `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=${input.signer.domain}; s=${input.signer.selector}; t=${String(Math.floor(input.at / 1000))};${more} h=${input.covers.join(":")}; bh=${bodyHash}; b=`;
  const signature = sign(
    "sha256",
    Buffer.from([...signedHead, relaxedHeader(unsigned)].join(""), "latin1"),
    input.signer.privateKey
  ).toString("base64");
  return `${[`${unsigned}${signature}`, ...input.head].join("\r\n")}\r\n\r\n${body}`;
}
