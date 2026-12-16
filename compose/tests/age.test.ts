/**
 * The age envelope a project snapshot travels in (decision HX24), held to the C2SP CCTV vectors
 * other age implementations pass, and to the properties a snapshot relies on: what one project's
 * key sealed, another's cannot open; a cut or changed file is refused; and a stream never has to
 * fit in memory.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  ageIdentityOf,
  ageRecipientOf,
  isAgeRecipient,
  publicKeyOfRecipient,
  secretKeyOfIdentity,
} from "@core/compute/age-keys";
import {
  AgeError,
  decryptWith,
  encryptTo,
  newAgeKeyPair,
  recipientOfIdentity,
} from "../age";

const vectors = new URL("fixtures/age/", import.meta.url);

interface Vector {
  readonly name: string;
  readonly expect: string;
  readonly payload: string | undefined;
  readonly identities: readonly string[];
  readonly file: Buffer;
}

function readVector(name: string): Vector {
  const raw = readFileSync(new URL(name, vectors));
  const split = raw.indexOf("\n\n");
  const fields = raw.subarray(0, split).toString("utf8").split("\n");
  const value = (key: string) =>
    fields
      .filter((line) => line.startsWith(`${key}: `))
      .map((line) => line.slice(key.length + 2));
  const body = raw.subarray(split + 2);
  return {
    name,
    expect: value("expect")[0] ?? "",
    payload: value("payload")[0],
    identities: value("identity"),
    file: value("compressed")[0] === "zlib" ? inflateSync(body) : body,
  };
}

async function* once(bytes: Uint8Array) {
  yield bytes;
}

async function* inPieces(bytes: Uint8Array, size: number) {
  for (let at = 0; at < bytes.length; at += size) {
    yield bytes.subarray(at, at + size);
  }
}

async function collect(stream: AsyncIterable<Uint8Array>) {
  const parts: Uint8Array[] = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
}

/** What a vector says its outcome is, in our codes. */
const outcomes = new Map([
  ["success", "success"],
  ["no match", "age.no_match"],
  ["HMAC failure", "age.hmac_failure"],
  ["header failure", "age.header_failure"],
  ["payload failure", "age.payload_failure"],
]);

const names = readdirSync(vectors).filter((name) => !name.endsWith(".md"));

describe("the C2SP CCTV age vectors", () => {
  it("has the vectors this suite reads", () => {
    expect(names.length).toBe(67);
  });

  it.each(names)("%s", async (name) => {
    const vector = readVector(name);
    // A vector that fails before any key is used names none, so any key will do.
    const identity = vector.identities[0] ?? newAgeKeyPair().identity;
    const released: Uint8Array[] = [];
    let outcome = "success";
    try {
      // One byte at a time is the hardest way to be handed a file: every boundary is a split.
      const source =
        vector.file.length < 4096
          ? inPieces(vector.file, 1)
          : once(vector.file);
      for await (const part of decryptWith(identity, source))
        released.push(part);
    } catch (cause) {
      if (!(cause instanceof AgeError)) throw cause;
      outcome = cause.code;
    }
    expect(outcome).toBe(outcomes.get(vector.expect));
    // Whatever was released before a failure is exactly what the vector says was sealed.
    const hash = createHash("sha256")
      .update(Buffer.concat(released))
      .digest("hex");
    expect(hash).toBe(vector.payload ?? hash);
  });
});

describe("a project's key pair", () => {
  it("encodes and decodes as age writes keys", () => {
    const { recipient, identity } = newAgeKeyPair();
    expect(recipient).toMatch(/^age1[0-9a-z]{58}$/u);
    expect(identity).toMatch(/^AGE-SECRET-KEY-1[0-9A-Z]{58}$/u);
    expect(recipientOfIdentity(identity)).toBe(recipient);
    expect(ageRecipientOf(publicKeyOfRecipient(recipient))).toBe(recipient);
    expect(ageIdentityOf(secretKeyOfIdentity(identity))).toBe(identity);
  });

  it("refuses a key with one character changed, mixed case, or the wrong kind", () => {
    const { recipient, identity } = newAgeKeyPair();
    const flipped = `${recipient.slice(0, 10)}${recipient[10] === "q" ? "p" : "q"}${recipient.slice(11)}`;
    expect(isAgeRecipient(flipped)).toBe(false);
    expect(isAgeRecipient(recipient.toUpperCase())).toBe(false);
    expect(isAgeRecipient(identity)).toBe(false);
    expect(() => secretKeyOfIdentity(recipient)).toThrow(
      "not an age X25519 key"
    );
  });

  it("reads the CCTV vectors' identity", () => {
    const { identities } = readVector("x25519");
    expect(recipientOfIdentity(identities[0] ?? "")).toMatch(/^age1/u);
  });
});

describe("sealing and opening", () => {
  it("round-trips sizes either side of every chunk boundary", async () => {
    const { recipient, identity } = newAgeKeyPair();
    const sizes = [0, 1, 65_535, 65_536, 65_537, 131_072, 200_001];
    const results = await Promise.all(
      sizes.map(async (size) => {
        const plain = Buffer.alloc(size, size % 251);
        const sealed = await collect(
          encryptTo(recipient, inPieces(plain, 7919))
        );
        const opened = await collect(
          decryptWith(identity, inPieces(sealed, 4093))
        );
        return opened.equals(plain);
      })
    );
    expect(results).toEqual(sizes.map(() => true));
  });

  it("opens with no key but the project's own", async () => {
    const ours = newAgeKeyPair();
    const theirs = newAgeKeyPair();
    const sealed = await collect(
      encryptTo(ours.recipient, once(Buffer.from("their bank rows")))
    );
    await expect(
      collect(decryptWith(theirs.identity, once(sealed)))
    ).rejects.toMatchObject({
      code: "age.no_match",
    });
  });

  it("refuses a file cut short or with one byte changed, after the header or in it", async () => {
    const { recipient, identity } = newAgeKeyPair();
    const plain = Buffer.alloc(100_000, 7);
    const sealed = await collect(encryptTo(recipient, once(plain)));
    const cut = sealed.subarray(0, sealed.length - 1);
    await expect(
      collect(decryptWith(identity, once(cut)))
    ).rejects.toMatchObject({
      code: "age.payload_failure",
    });
    const changed = Buffer.from(sealed);
    changed[changed.length - 20] = (changed.at(-20) ?? 0) ^ 1;
    await expect(
      collect(decryptWith(identity, once(changed)))
    ).rejects.toMatchObject({
      code: "age.payload_failure",
    });
    const header = Buffer.from(sealed);
    const share = header.indexOf("X25519 ") + 7;
    header[share] = header[share] === 0x41 ? 0x42 : 0x41;
    await expect(
      collect(decryptWith(identity, once(header)))
    ).rejects.toBeInstanceOf(AgeError);
  });

  it("never holds more than a chunk of plaintext ahead of what it has sealed", async () => {
    const { recipient } = newAgeKeyPair();
    let pulled = 0;
    async function* endless() {
      for (;;) {
        pulled += 1024;
        yield Buffer.alloc(1024, 1);
      }
    }
    const sealed = encryptTo(recipient, endless());
    let out = 0;
    for await (const part of sealed) {
      out += part.length;
      if (out > 1_000_000) break;
    }
    // It reads at most one chunk and one piece beyond what it has let out.
    expect(pulled - out).toBeLessThan(66 * 1024);
  });
});
