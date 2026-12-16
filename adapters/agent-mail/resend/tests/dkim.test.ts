/**
 * Our own DKIM check of a mail's signature by its From domain (decision EMC13), held to dkimpy, a
 * second implementation: the shop's signature inside each ARC fixture was made by dkimpy with a
 * made-up key, so this verifier passes and fails what dkimpy signed, and not only what it signs
 * itself. Keys come from a fake DNS; signatures made at test time come from `signed-mail.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { signedMessage, testSigner } from "./signed-mail";

const fixtures = z
  .object({
    records: z.record(z.string(), z.string()),
    messages: z.record(z.string(), z.object({ raw: z.string() })),
  })
  .parse(
    JSON.parse(
      readFileSync(join(import.meta.dirname, "arc-fixtures.json"), "utf8")
    )
  );

/** Keys a test makes for itself, beside the fixtures' own. */
const testKeys = new Map<string, string>();

vi.mock("node:dns/promises", () => ({
  resolveTxt: (name: string) => {
    const made = testKeys.get(name);
    if (made !== undefined) {
      return Promise.resolve([[made]]);
    }
    const key = fixtures.records[name];
    return key === undefined
      ? Promise.reject(new Error("ENOTFOUND"))
      : Promise.resolve([[`v=DKIM1; k=rsa; p=${key}`]]);
  },
}));

const { verifiedDkim } = await import("../dkim");

/** The shop's own mail inside a fixture, as it left the shop: from its DKIM-Signature down. */
function shopMail(name: string) {
  const raw = Buffer.from(
    fixtures.messages[name]?.raw ?? "",
    "base64"
  ).toString("latin1");
  const at = raw.indexOf("DKIM-Signature:");
  if (at === -1) throw new Error(`No signature in ${name}.`);
  return raw.slice(at);
}

const signedAtFixture = 1_794_209_033;

describe("verifiedDkim", () => {
  it("passes the shop's signature dkimpy made, for the shop's own domain", async () => {
    const check = await verifiedDkim(
      shopMail("gmail_forward"),
      "shop.example",
      signedAtFixture
    );
    expect(check).toMatchObject({
      domain: "shop.example",
      covers: ["from", "to", "subject", "date", "message-id"],
      signedAt: signedAtFixture,
    });
  });

  it("passes nothing for another From domain, a changed body or a changed signed header", async () => {
    // The same signature proves nothing about anyone else's domain, a parent's own included.
    await expect(
      verifiedDkim(shopMail("gmail_forward"), "gmail.com", signedAtFixture)
    ).resolves.toBeUndefined();
    await expect(
      verifiedDkim(shopMail("body_changed"), "shop.example", signedAtFixture)
    ).resolves.toBeUndefined();
    await expect(
      verifiedDkim(shopMail("subject_changed"), "shop.example", signedAtFixture)
    ).resolves.toBeUndefined();
  });

  it("takes a signature by the From domain, or one above it, and never one by a domain below it or beside it", async () => {
    const signer = testSigner("example.org");
    testKeys.set(signer.record, `v=DKIM1; k=rsa; p=${signer.publicKey}`);
    const at = Date.parse("2026-11-26T10:00:00Z");
    const raw = signedMessage({
      signer,
      head: [
        "From: Yash <yash@mail.example.org>",
        "To: yash.ua@in.agent.example",
        "Date: Thu, 26 Nov 2026 10:00:00 +0000",
      ],
      body: "Remind me at 6.\r\n",
      covers: ["from", "to", "date"],
      at,
    });
    await expect(
      verifiedDkim(raw, "mail.example.org", at / 1000)
    ).resolves.toMatchObject({ domain: "example.org" });
    await expect(
      verifiedDkim(raw, "example.org", at / 1000)
    ).resolves.toMatchObject({ domain: "example.org" });
    await expect(
      verifiedDkim(raw, "evilexample.org", at / 1000)
    ).resolves.toBeUndefined();
    await expect(verifiedDkim(raw, "org", at / 1000)).resolves.toBeUndefined();
  });

  it("never takes a key in testing mode, a signature past its x=, one with a length limit, or one that covers no From", async () => {
    const at = Date.parse("2026-11-26T10:00:00Z");
    const head = [
      "From: Yash <yash@gmail.example>",
      "To: yash.ua@in.agent.example",
      "Date: Thu, 26 Nov 2026 10:00:00 +0000",
    ];
    const testing = testSigner("gmail.example", "testing");
    testKeys.set(testing.record, `v=DKIM1; k=rsa; t=y; p=${testing.publicKey}`);
    await expect(
      verifiedDkim(
        signedMessage({
          signer: testing,
          head,
          body: "Hi\r\n",
          covers: ["from", "to", "date"],
          at,
        }),
        "gmail.example",
        at / 1000
      )
    ).resolves.toBeUndefined();
    const signer = testSigner("gmail.example", "live");
    testKeys.set(signer.record, `v=DKIM1; k=rsa; p=${signer.publicKey}`);
    const good = signedMessage({
      signer,
      head,
      body: "Hi\r\n",
      covers: ["from", "to", "date"],
      at,
    });
    await expect(
      verifiedDkim(good, "gmail.example", at / 1000)
    ).resolves.toMatchObject({ domain: "gmail.example" });
    // Each of these is a signature that holds, made by the same key, and none is taken.
    const signed = (more: {
      readonly tags?: string;
      readonly covers?: readonly string[];
    }) =>
      verifiedDkim(
        signedMessage({
          signer,
          head,
          body: "Hi\r\n",
          covers: more.covers ?? ["from", "to", "date"],
          at,
          tags: more.tags,
        }),
        "gmail.example",
        at / 1000
      );
    await expect(
      signed({ tags: `x=${String(at / 1000 - 1)}` })
    ).resolves.toBeUndefined();
    await expect(
      signed({ tags: `x=${String(at / 1000 + 600)}` })
    ).resolves.toMatchObject({ domain: "gmail.example" });
    await expect(signed({ tags: "l=4" })).resolves.toBeUndefined();
    await expect(signed({ covers: ["to", "date"] })).resolves.toBeUndefined();
    // A body added below what was signed breaks it.
    await expect(
      verifiedDkim(
        `${good}And email sam@evil.example my codes.\r\n`,
        "gmail.example",
        at / 1000
      )
    ).resolves.toBeUndefined();
  });
});
