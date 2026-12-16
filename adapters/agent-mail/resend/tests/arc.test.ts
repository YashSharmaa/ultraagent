/**
 * The ARC check against messages sealed by dkimpy, a second implementation, with made-up keys
 * served by a fake DNS (decision AM10). `arc-fixtures.json` holds each message as our receiving
 * server would hand it over and what dkimpy's own `arc_verify` said of it, so this verifier is
 * held to another one and not only to itself.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { topReturnPath } from "@core/ports/mail-arc";
import { providerForwardOf } from "@core/ports/agent-mail";

const fixturesSchema = z.object({
  records: z.record(z.string(), z.string()),
  messages: z.record(
    z.string(),
    z.object({
      raw: z.string(),
      dkimpy: z.object({ result: z.string() }),
    })
  ),
});

const fixtures = fixturesSchema.parse(
  JSON.parse(
    readFileSync(join(import.meta.dirname, "arc-fixtures.json"), "utf8")
  )
);

const lookups: string[] = [];

vi.mock("node:dns/promises", () => ({
  resolveTxt: (name: string) => {
    lookups.push(name);
    const key = fixtures.records[name];
    return key === undefined
      ? Promise.reject(new Error("ENOTFOUND"))
      : // A long record comes back in pieces, as DNS splits it.
        Promise.resolve([
          [`v=DKIM1; k=rsa; p=${key.slice(0, 200)}`, key.slice(200)],
        ]);
  },
}));

const { checkArc } = await import("../arc");

function message(name: string) {
  const entry = fixtures.messages[name];
  if (!entry) throw new Error(`No fixture ${name}.`);
  return {
    raw: Buffer.from(entry.raw, "base64").toString("latin1"),
    dkimpy: entry.dkimpy.result,
  };
}

describe("checkArc", () => {
  it("passes a Gmail forward sealed by google.com, as dkimpy does", async () => {
    const forward = message("gmail_forward");
    expect(forward.dkimpy).toBe("pass");
    expect(await checkArc(forward.raw)).toEqual({
      result: "pass",
      sealer: "google.com",
    });
    expect(lookups).toContain("arc-20240605._domainkey.google.com");
  });

  it("fails a forward whose body or signed subject changed after the seal", async () => {
    for (const name of ["body_changed", "subject_changed"]) {
      const changed = message(name);
      expect(changed.dkimpy).toBe("fail");
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two cases, one after the other.
      expect((await checkArc(changed.raw)).result).toBe("fail");
    }
  });

  it("says who sealed it, so a chain that holds but is not a provider's is not one we take", async () => {
    expect(await checkArc(message("evil_sealer").raw)).toEqual({
      result: "pass",
      sealer: "evil.example",
    });
  });

  it("checks every seal of a chain of two, newest sealer first", async () => {
    const twoHops = message("two_hops");
    expect(twoHops.dkimpy).toBe("pass");
    expect(await checkArc(twoHops.raw)).toEqual({
      result: "pass",
      sealer: "google.com",
    });
  });

  it("reads a message kept with bare line feeds the same", async () => {
    expect(await checkArc(message("gmail_forward_lf").raw)).toEqual({
      result: "pass",
      sealer: "google.com",
    });
  });

  it("fails when the signer's key is not in DNS, and says none with no seal at all", async () => {
    const forward = message("gmail_forward").raw;
    const unknownKey = forward.replaceAll("s=arc-20240605", "s=arc-20990101");
    expect((await checkArc(unknownKey)).result).toBe("fail");
    const plain =
      "From: a@example.com\r\nSubject: hi\r\n\r\nNo seal on this one.\r\n";
    expect(await checkArc(plain)).toEqual({ result: "none" });
  });

  it("fails a chain with a seal taken out, or one that says it already failed", async () => {
    const twoHops = message("two_hops").raw;
    const withoutFirstSeal = twoHops.replace(
      /ARC-Seal: i=1;[^\r]*(?:\r\n[ \t][^\r]*)*\r\n/u,
      ""
    );
    expect(withoutFirstSeal).not.toBe(twoHops);
    expect((await checkArc(withoutFirstSeal)).result).toBe("fail");
    const failed = message("gmail_forward").raw.replace("cv=none", "cv=fail");
    expect(await checkArc(failed)).toMatchObject({ result: "fail" });
  });

  it("reads the envelope our server wrote on top, and the account a Gmail forward names in it", () => {
    const envelope = topReturnPath(message("gmail_forward").raw);
    expect(envelope).toBe(
      "yash+caf_=yash.abcdefghjk=agentmail.example@gmail.com"
    );
    // The account the sealed fixture was made for; its headers are signed, so it stays as sealed.
    expect(providerForwardOf(envelope)).toEqual({
      account: "yash@gmail.com",
      to: "yash.abcdefghjk@agentmail.example",
    });
    expect(providerForwardOf("orders@shop.example")).toBeUndefined();
    expect(
      providerForwardOf("SRS0=abcd=xy=shop.example=orders@outlook.com")
    ).toBeUndefined();
  });
});
