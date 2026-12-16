/**
 * The one rule for which of our addresses a link in chat may use (decision RH3): the agent's own
 * routes, the web app's pages and made files, each only where a phone can open it.
 */
import { describe, expect, it } from "vitest";
import {
  filesOriginOf,
  isEphemeralOrigin,
  phoneReachableOrigin,
  publicOriginsOf,
} from "../origin";

const facts = {
  application: "https://t.example.com",
  files: undefined,
  production: false,
  behindIngress: false,
  webServed: false,
  ownTls: false,
};

describe("which address a link may use", () => {
  it("uses none of them where the application's address does not open on a phone", () => {
    for (const application of [
      undefined,
      "http://localhost:3000",
      "https://127.0.0.1:4310",
      "https://mac.local",
      "http://t.example.com",
    ]) {
      expect(publicOriginsOf({ ...facts, application })).toEqual({
        app: undefined,
        web: undefined,
        files: undefined,
        vault: undefined,
        connect: undefined,
      });
    }
  });

  it("opens the web app's pages on a deployment, on a run with no ingress, and behind one only with the web app beside it", () => {
    expect(publicOriginsOf({ ...facts, production: true }).web).toBe(
      "https://t.example.com"
    );
    expect(publicOriginsOf(facts).web).toBe("https://t.example.com");
    expect(publicOriginsOf({ ...facts, behindIngress: true }).web).toBe(
      undefined
    );
    expect(
      publicOriginsOf({ ...facts, behindIngress: true, webServed: true }).web
    ).toBe("https://t.example.com");
  });

  it("gives made things their own host when one is set, and never the app's in place of a broken one", () => {
    expect(publicOriginsOf(facts).files).toBe("https://t.example.com");
    expect(
      publicOriginsOf({ ...facts, files: "https://files.example.com" }).files
    ).toBe("https://files.example.com");
    expect(
      publicOriginsOf({ ...facts, files: "https://files.local" }).files
    ).toBeUndefined();
    expect(
      filesOriginOf({ application: "http://localhost:3000", files: undefined })
    ).toBe("http://localhost:3000");
    expect(
      filesOriginOf({
        application: "https://app.example.com",
        files: "https://files.example.com/x",
      })
    ).toBe("https://files.example.com");
    expect(filesOriginOf({ application: undefined, files: "not a url" })).toBe(
      undefined
    );
    expect(phoneReachableOrigin("https://t.example.com/path")).toBe(
      "https://t.example.com"
    );
  });
});

describe("the vault and connecting", () => {
  it("opens the vault only where our own TLS is in front, or on a run with no ingress, and never behind a vendor's edge", () => {
    // A deployment is no proof by itself: one behind a vendor's edge refuses /vault (LND5).
    expect(
      publicOriginsOf({ ...facts, production: true }).vault
    ).toBeUndefined();
    expect(
      publicOriginsOf({ ...facts, production: true, ownTls: true }).vault
    ).toBe("https://t.example.com");
    expect(publicOriginsOf(facts).vault).toBe("https://t.example.com");
    const behindVendor = { ...facts, behindIngress: true, webServed: true };
    expect(publicOriginsOf(behindVendor).web).toBe("https://t.example.com");
    expect(publicOriginsOf(behindVendor).vault).toBeUndefined();
    expect(publicOriginsOf({ ...behindVendor, ownTls: true }).vault).toBe(
      "https://t.example.com"
    );
    expect(
      publicOriginsOf({ ...facts, behindIngress: true, ownTls: true }).vault
    ).toBeUndefined();
  });

  it("sends a connect link only to an address whose return can be registered", () => {
    expect(publicOriginsOf(facts).connect).toBe("https://t.example.com");
    for (const quick of [
      "https://quiet-river-1234.trycloudflare.com",
      "https://ab12-34.ngrok-free.app",
    ]) {
      expect(isEphemeralOrigin(quick)).toBe(true);
      const origins = publicOriginsOf({ ...facts, application: quick });
      expect(origins.app).toBe(quick);
      expect(origins.connect).toBeUndefined();
    }
    expect(isEphemeralOrigin("https://mac.tail1234.ts.net")).toBe(false);
    expect(isEphemeralOrigin("not an address")).toBe(false);
  });
});

describe("the wallet's link (AF12, as LK6)", () => {
  it("never goes behind a development ingress, even our own TLS with the web app beside it", () => {
    const edge = {
      ...facts,
      behindIngress: true,
      webServed: true,
      ownTls: true,
    };
    expect(publicOriginsOf(edge).web).toBe("https://t.example.com");
    expect(publicOriginsOf(edge).wallet).toBeUndefined();
    const production = publicOriginsOf({ ...edge, production: true });
    expect(production.wallet).toBe(production.web);
    expect(publicOriginsOf(facts).wallet).toBe("https://t.example.com");
  });
});
