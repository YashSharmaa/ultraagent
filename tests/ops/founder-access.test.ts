/**
 * A founder's own say on the operator console (the registry design's D1, step 2; decisions PRG117
 * and PRG125), on the real functions: the sitting's ticket, the founder's cookie and a form's token
 * each prove themselves and nothing else, each ends with its sitting, a new operator token or a new
 * server secret ends them all, and the console's token alone signs none of them.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  founderChanges,
  founderCookie,
  founderFormTokenOf,
  isFounderFormToken,
  mintFounderAccess,
  readFounderAccess,
  readSittingTicket,
  sittingTicketOf,
  waitlistChanges,
} from "@shared/identity/founder-access";
import {
  mintOperatorSession,
  readOperatorSession,
} from "@shared/identity/operator-access";

const token = "operator-token-for-a-test-0123456789";
/** The server's own sign-in secret, which the console's token never gives (PRG125). */
const serverSecret = "a-server-sign-in-secret-for-a-test-0123456789";
const now = Date.parse("2026-11-26T12:00:00Z");
const minute = 60 * 1000;
const founder = "0123456789abcdef";

beforeEach(() => {
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
  vi.stubEnv("BETTER_AUTH_SECRET", serverSecret);
});

afterEach(() => {
  vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
});

function sitting(at = now) {
  const minted = mintOperatorSession(at);
  const read = readOperatorSession(minted?.value, at);
  if (!read) throw new Error("The console should be on.");
  return read;
}

function flipped(text: string) {
  return `${text.slice(0, -1)}${text.endsWith("A") ? "B" : "A"}`;
}

describe("the sitting's ticket", () => {
  it("stands for its sitting until the sitting ends, and holds no token", () => {
    const held = sitting();
    const ticket = sittingTicketOf(held);
    expect(ticket).toBeDefined();
    expect(ticket).not.toContain(token);
    expect(readSittingTicket(ticket, now)).toEqual(held);
    expect(readSittingTicket(ticket, held.expiresAt - 1)).toEqual(held);
    expect(readSittingTicket(ticket, held.expiresAt)).toBeUndefined();
  });

  it("is nothing changed, nothing at all, and nothing once the token changes", () => {
    const ticket = sittingTicketOf(sitting()) ?? "";
    expect(readSittingTicket(flipped(ticket), now)).toBeUndefined();
    expect(readSittingTicket(undefined, now)).toBeUndefined();
    expect(readSittingTicket("", now)).toBeUndefined();
    // A session cookie is not a ticket, though both are signed under the same token.
    expect(
      readSittingTicket(mintOperatorSession(now)?.value, now)
    ).toBeUndefined();
    vi.stubEnv("OPS_ACCESS_TOKEN", "another-operator-token-0123456789abc");
    expect(readSittingTicket(ticket, now)).toBeUndefined();
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
    expect(
      sittingTicketOf({ id: "a".repeat(32), expiresAt: now + minute })
    ).toBeUndefined();
  });
});

describe("the founder's cookie", () => {
  it("proves the founder for its own sitting alone, and ends with it", () => {
    const held = sitting();
    const access = mintFounderAccess({ sitting: held, founder, now });
    if (!access) throw new Error("A founder's cookie should be made.");
    expect(access.value).not.toContain(token);
    expect(access.expiresAt).toBe(held.expiresAt);
    expect(access.maxAgeSeconds).toBe(founderCookie.maxAgeSeconds);
    expect(readFounderAccess(access.value, held.id, now)).toEqual({
      founder,
      expiresAt: held.expiresAt,
    });
    expect(readFounderAccess(access.value, sitting().id, now)).toBeUndefined();
    expect(
      readFounderAccess(access.value, held.id, held.expiresAt)
    ).toBeUndefined();
  });

  it("never outlives the sitting it was made in", () => {
    const held = sitting(now - 20 * minute);
    const access = mintFounderAccess({ sitting: held, founder, now });
    expect(access?.expiresAt).toBe(held.expiresAt);
    expect(access?.maxAgeSeconds).toBe(10 * 60);
    expect(
      mintFounderAccess({ sitting: held, founder, now: held.expiresAt })
    ).toBeUndefined();
  });

  it("is made for nothing that is not a founder's reference, and read as nothing changed", () => {
    const held = sitting();
    expect(
      mintFounderAccess({ sitting: held, founder: "yash", now })
    ).toBeUndefined();
    const access = mintFounderAccess({ sitting: held, founder, now });
    expect(
      readFounderAccess(flipped(access?.value ?? ""), held.id, now)
    ).toBeUndefined();
    // Another founder's reference in the same cookie does not verify.
    const swapped = (access?.value ?? "").replace(founder, "fedcba9876543210");
    expect(readFounderAccess(swapped, held.id, now)).toBeUndefined();
    vi.stubEnv("OPS_ACCESS_TOKEN", "another-operator-token-0123456789abc");
    expect(readFounderAccess(access?.value, held.id, now)).toBeUndefined();
  });

  it("lives on the console's own path, as the session does", () => {
    expect(founderCookie).toMatchObject({
      name: "ops_founder",
      path: "/ops",
      maxAgeSeconds: 1800,
    });
  });
});

describe("a founder's form token", () => {
  const binding = {
    sitting: "a".repeat(32),
    founder,
    artifactId: "question/signs-as-them",
    change: "approve",
  } as const;

  it("asks for exactly the change, the artifact, the founder and the sitting it was drawn for", () => {
    const drawn = founderFormTokenOf(binding);
    expect(isFounderFormToken(drawn, binding)).toBe(true);
    for (const other of [
      { ...binding, change: "activate" as const },
      { ...binding, artifactId: "question/other" },
      { ...binding, founder: "fedcba9876543210" },
      { ...binding, sitting: "b".repeat(32) },
    ]) {
      expect(isFounderFormToken(drawn, other)).toBe(false);
    }
    expect(isFounderFormToken(undefined, binding)).toBe(false);
    expect(isFounderFormToken(null, binding)).toBe(false);
    expect(isFounderFormToken("", binding)).toBe(false);
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
    expect(founderFormTokenOf(binding)).toBeUndefined();
    expect(isFounderFormToken(drawn, binding)).toBe(false);
  });

  it("covers the four changes the console offers, and no kill", () => {
    expect([...founderChanges]).toEqual([
      "propose",
      "approve",
      "activate",
      "rollback",
    ]);
  });

  it("covers the waitlist's six changes and no other (WLA35)", () => {
    expect([...waitlistChanges]).toEqual([
      "invite",
      "remove",
      "block",
      "unblock",
      "block-domain",
      "unblock-domain",
    ]);
  });
});

// The cold check's forgery (PRG125): each value below is what someone who holds only the console's
// token can work out, as the founder's values were first signed, under a key derived from the token
// alone. None of them is anyone's now, so a sitting gives no founder's say without their code.
describe("what the console's token alone can sign", () => {
  const byTokenAlone = (purpose: string, body: string) =>
    createHmac("sha256", createHmac("sha256", token).update(purpose).digest())
      .update(body)
      .digest("base64url");
  const binding = {
    sitting: "a".repeat(32),
    founder: "aaaaaaaaaaaaaaaa",
    artifactId: "question/design.overlap",
    change: "approve",
  } as const;

  it("is no founder's cookie, no sitting's ticket and no form's token: each takes the server's own secret too", () => {
    const held = sitting();
    const access = `f1.${String(held.expiresAt)}.${held.id}.${binding.founder}`;
    expect(
      readFounderAccess(
        `${access}.${byTokenAlone("operator-founder-access-v1", access)}`,
        held.id,
        now
      )
    ).toBeUndefined();
    const ticket = `t1.${String(held.expiresAt)}.${held.id}`;
    expect(
      readSittingTicket(
        `${ticket}.${byTokenAlone("operator-founder-ticket-v1", ticket)}`,
        now
      )
    ).toBeUndefined();
    const form = { ...binding, sitting: held.id };
    expect(
      isFounderFormToken(
        byTokenAlone(
          "operator-founder-form-v1",
          [form.sitting, form.founder, form.artifactId, form.change].join(
            "\u0000"
          )
        ),
        form
      )
    ).toBe(false);
  });

  it("ends every one with a new server secret, and makes or reads none without one", () => {
    const held = sitting();
    const access = mintFounderAccess({ sitting: held, founder, now });
    const ticket = sittingTicketOf(held);
    const drawn = founderFormTokenOf(binding);
    expect(readFounderAccess(access?.value, held.id, now)).toMatchObject({
      founder,
    });
    vi.stubEnv(
      "BETTER_AUTH_SECRET",
      "another-server-sign-in-secret-0123456789"
    );
    expect(readFounderAccess(access?.value, held.id, now)).toBeUndefined();
    expect(readSittingTicket(ticket, now)).toBeUndefined();
    expect(isFounderFormToken(drawn, binding)).toBe(false);
    // Unset, or too short to be a server's secret (production's boot asks for 32 characters).
    for (const secret of [undefined, "a-secret-of-31-characters-01234"]) {
      vi.stubEnv("BETTER_AUTH_SECRET", secret);
      expect(
        mintFounderAccess({ sitting: held, founder, now })
      ).toBeUndefined();
      expect(sittingTicketOf(held)).toBeUndefined();
      expect(founderFormTokenOf(binding)).toBeUndefined();
      expect(readFounderAccess(access?.value, held.id, now)).toBeUndefined();
      expect(readSittingTicket(ticket, now)).toBeUndefined();
    }
  });
});
