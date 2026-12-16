/**
 * What the sign-up form needs before any way into a chat: since the founder's word of 2026-11-26
 * (SMS1, superseding OBW1's three required fields), a valid mobile number alone. A name and an email
 * are the chat's to ask (SMS7), so neither is ever missing here.
 */
import { describe, expect, it } from "vitest";
import { domainOfEmail, emailOf, isUnderDomain, signUpGaps } from "../form";

describe("the sign-up form's one field (SMS1)", () => {
  it("is whole with a mobile number alone, typed in full or in the country shown", () => {
    expect(signUpGaps({ number: "+61 412 345 678" })).toEqual([]);
    expect(signUpGaps({ number: "0412 345 678", country: "AU" })).toEqual([]);
  });

  it("is short of the number only, never of a name or an email", () => {
    expect(signUpGaps({})).toEqual(["number"]);
    expect(signUpGaps({ number: "+1555" })).toEqual(["number"]);
    // A number without its country is no number until the page shows one.
    expect(signUpGaps({ number: "0412 345 678" })).toEqual(["number"]);
  });

  it("reads an email in lower case, trimmed, and nothing past 254 characters", () => {
    expect(emailOf("  Yash@Example.COM ")).toBe("yash@example.com");
    expect(emailOf("")).toBeUndefined();
    expect(emailOf(undefined)).toBeUndefined();
    expect(emailOf("two words@example.com")).toBeUndefined();
    expect(emailOf(`${"a".repeat(250)}@x.co`)).toBeUndefined();
  });

  // D2 (WLA20): a trailing dot passed a block on the domain without it, and made a second lead for
  // the same mailbox.
  it("reads no address that ends in a dot, and a stored one's domain without it", () => {
    expect(emailOf("X@Corp.Example.")).toBeUndefined();
    expect(emailOf("x@corp.example..")).toBeUndefined();
    expect(domainOfEmail("x@corp.example.")).toBe("corp.example");
    expect(domainOfEmail("x@corp.example..")).toBe("corp.example");
    expect(
      isUnderDomain(domainOfEmail("x@corp.example.") ?? "", "corp.example")
    ).toBe(true);
  });
});
