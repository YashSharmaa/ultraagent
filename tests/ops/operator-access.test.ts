/**
 * Who may open the console, on the real functions. A token is compared in constant time, a
 * cookie proves itself and nothing else, and the whole thing is off with no token or a weak one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  holdsOperatorBearer,
  isOperatorToken,
  mintOperatorSession,
  operatorCookie,
  operatorToken,
  readOperatorSession,
} from "@shared/identity/operator-access";

const token = "operator-token-for-a-test-0123456789";
const now = Date.parse("2026-11-05T12:00:00Z");
const halfHour = 30 * 60 * 1000;

beforeEach(() => {
  vi.stubEnv("OPS_ACCESS_TOKEN", token);
});

afterEach(() => {
  vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
});

describe("the operator token", () => {
  it("does not exist while it is unset", () => {
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
    expect(operatorToken()).toBeUndefined();
    expect(isOperatorToken("")).toBe(false);
    expect(isOperatorToken(token)).toBe(false);
    expect(mintOperatorSession(now)).toBeUndefined();
  });

  it("does not exist while it is too short to be worth guessing at", () => {
    vi.stubEnv("OPS_ACCESS_TOKEN", "short-token");
    expect(operatorToken()).toBeUndefined();
    expect(isOperatorToken("short-token")).toBe(false);
  });

  it("is the whole token and nothing near it", () => {
    expect(isOperatorToken(token)).toBe(true);
    expect(isOperatorToken(`${token}x`)).toBe(false);
    expect(isOperatorToken(token.slice(0, -1))).toBe(false);
    expect(isOperatorToken("")).toBe(false);
  });

  it("reaches a server's route only as a bearer", () => {
    expect(holdsOperatorBearer(`Bearer ${token}`)).toBe(true);
    expect(holdsOperatorBearer(token)).toBe(false);
    expect(holdsOperatorBearer("Bearer wrong")).toBe(false);
    expect(holdsOperatorBearer(null)).toBe(false);
  });
});

function flipped(text: string | undefined) {
  return `${(text ?? "").slice(0, -1)}${(text ?? "").endsWith("0") ? "1" : "0"}`;
}

describe("the operator session", () => {
  function minted() {
    const session = mintOperatorSession(now);
    if (!session) throw new Error("The console should be on.");
    return session;
  }

  it("is a cookie that proves itself, and lasts 30 minutes", () => {
    const { id, value } = minted();
    expect(readOperatorSession(value, now)?.id).toBe(id);
    expect(readOperatorSession(value, now + halfHour - 1)?.id).toBe(id);
    expect(readOperatorSession(value, now + halfHour)).toBeUndefined();
    expect(operatorCookie.maxAgeSeconds).toBe(1800);
  });

  it("holds no token", () => {
    expect(minted().value).not.toContain(token);
  });

  it("gets a new id each time, so a sitting can be told from another", () => {
    expect(minted().id).not.toBe(minted().id);
  });

  it("refuses anything edited, in any part of it", () => {
    const { value } = minted();
    const [version, expires, id, signature] = value.split(".");
    for (const edited of [
      [version, String(Number(expires) + 1000), id, signature],
      [version, expires, flipped(id), signature],
      [version, expires, id, flipped(signature)],
      [version, expires, id, ""],
      [version, expires, id],
      ["v2", expires, id, signature],
    ]) {
      expect(readOperatorSession(edited.join("."), now)).toBeUndefined();
    }
    expect(readOperatorSession("", now)).toBeUndefined();
    expect(readOperatorSession(undefined, now)).toBeUndefined();
    expect(readOperatorSession(token, now)).toBeUndefined();
  });

  it("refuses one that claims to last longer than any session can", () => {
    // Signed by whoever holds the token, so only a mistake can do this. It still fails closed.
    const later = mintOperatorSession(now + 10 * halfHour);
    expect(later && readOperatorSession(later.value, now)).toBeUndefined();
  });

  it("ends the moment the token changes", () => {
    const { value } = minted();
    vi.stubEnv("OPS_ACCESS_TOKEN", "another-operator-token-0123456789");
    expect(readOperatorSession(value, now)).toBeUndefined();
  });

  it("ends the moment the console is switched off", () => {
    const { value } = minted();
    vi.stubEnv("OPS_ACCESS_TOKEN", undefined);
    expect(readOperatorSession(value, now)).toBeUndefined();
  });
});
