/**
 * Authenticator codes in the vault (founder ruling N6, decision FN1): the code is RFC 6238's, made
 * on the server from the saved setup key, for the saved site only, and typed into the page's own
 * code field by the debugging protocol, never by a model. A real Chromium checks the typing.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { totpCodeAt } from "@db/services/vault";
import {
  parseOtpauthAddress,
  parseTotpVaultPayload,
  serializeTotpVaultPayload,
  totpSecretSchema,
  vaultCreateItemSchema,
} from "@shared/vault/schema";
import {
  codeBoxes,
  fillNativeOneTimeCode,
  takesOneTimeCode,
} from "@agent/subagents/browser-agent/lib/autofill/native";
import { chromiumForSuite } from "@tests/helpers/chromium";

const ascii = (text: string) => new TextEncoder().encode(text);

describe("RFC 6238's own test vectors", () => {
  // Appendix B: the seeds are ASCII "1234567890" repeated to the hash's length, 8 digits, 30 s.
  const seeds = {
    SHA1: ascii("12345678901234567890"),
    SHA256: ascii("12345678901234567890123456789012"),
    SHA512: ascii(
      "1234567890123456789012345678901234567890123456789012345678901234"
    ),
  } as const;
  const vectors = [
    [59, "94287082", "46119246", "90693936"],
    [1_111_111_109, "07081804", "68084774", "25091201"],
    [1_111_111_111, "14050471", "67062674", "99943326"],
    [1_234_567_890, "89005924", "91819424", "93441116"],
    [2_000_000_000, "69279037", "90698825", "38618901"],
    [20_000_000_000, "65353130", "77737706", "47863826"],
  ] as const;

  it.each(vectors)("at %i s", (seconds, sha1, sha256, sha512) => {
    const at = seconds * 1000;
    const eightDigits = { digits: 8, period: 30 };
    expect(
      totpCodeAt(seeds.SHA1, { ...eightDigits, algorithm: "SHA1" }, at)
    ).toBe(sha1);
    expect(
      totpCodeAt(seeds.SHA256, { ...eightDigits, algorithm: "SHA256" }, at)
    ).toBe(sha256);
    expect(
      totpCodeAt(seeds.SHA512, { ...eightDigits, algorithm: "SHA512" }, at)
    ).toBe(sha512);
  });

  it("keeps a code's leading zeros at six digits", () => {
    expect(
      totpCodeAt(
        seeds.SHA1,
        { algorithm: "SHA1", digits: 6, period: 30 },
        1_111_111_109_000
      )
    ).toBe("081804");
  });
});

describe("the setup key as a site shows it", () => {
  it("is read in any case, with spaces, dashes and padding", () => {
    expect(totpSecretSchema.parse("jbsw y3dp-ehpk 3pxp====")).toBe(
      "JBSWY3DPEHPK3PXP"
    );
  });

  it("refuses what is not base32, or too short to be a whole key", () => {
    expect(totpSecretSchema.safeParse("JBSWY3DPEHPK3PX1").success).toBe(false);
    expect(totpSecretSchema.safeParse("JBSWY3DP").success).toBe(false);
  });

  it("reads an otpauth address, its issuer and account, and refuses a counter", () => {
    expect(
      parseOtpauthAddress(
        "otpauth://totp/Example%20Shop:sam@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example%20Shop&digits=8&period=60&algorithm=sha256"
      )
    ).toEqual({
      secret: "JBSWY3DPEHPK3PXP",
      algorithm: "SHA256",
      digits: 8,
      period: 60,
      issuer: "Example Shop",
      accountName: "sam@example.com",
    });
    expect(
      parseOtpauthAddress(
        "otpauth://hotp/Example?secret=JBSWY3DPEHPK3PXP&counter=1"
      )
    ).toBeUndefined();
    expect(parseOtpauthAddress("https://example.com")).toBeUndefined();
  });

  it("is saved as a vault item bound to one site, with the defaults filled in", () => {
    const secret = serializeTotpVaultPayload({
      kind: "totp",
      version: 1,
      origin: "https://github.com",
      secret: "jbswy3dpehpk3pxp",
    });
    expect(parseTotpVaultPayload(secret)).toMatchObject({
      origin: "https://github.com",
      secret: "JBSWY3DPEHPK3PXP",
      algorithm: "SHA1",
      digits: 6,
      period: 30,
    });
    expect(
      vaultCreateItemSchema.safeParse({ kind: "totp", label: "GitHub", secret })
        .success
    ).toBe(true);
    expect(
      vaultCreateItemSchema.safeParse({
        kind: "totp",
        label: "GitHub",
        secret: JSON.stringify({ kind: "totp", version: 1, secret: "X" }),
      }).success
    ).toBe(false);
  });
});

const field = (over: Partial<Parameters<typeof takesOneTimeCode>[0]>) => ({
  autocomplete: "",
  label: "",
  type: "text",
  ...over,
});

const box = (index: number, focused = false) => ({
  autocomplete: "",
  focused,
  index,
  label: "",
  maxLength: 1,
  type: "text",
});

describe("which field takes the code", () => {
  it("is one its markup or its words name", () => {
    expect(takesOneTimeCode(field({ autocomplete: "one-time-code" }))).toBe(
      true
    );
    expect(takesOneTimeCode(field({ label: "Authentication code" }))).toBe(
      true
    );
    expect(takesOneTimeCode(field({ label: "Enter your 2FA code" }))).toBe(
      true
    );
    expect(takesOneTimeCode(field({ label: "Search" }))).toBe(false);
  });

  it("is never a card's field or a password", () => {
    expect(takesOneTimeCode(field({ label: "Gift card code" }))).toBe(false);
    expect(
      takesOneTimeCode(field({ autocomplete: "cc-number", label: "Code" }))
    ).toBe(false);
    expect(
      takesOneTimeCode(
        field({ autocomplete: "current-password", label: "Passcode" })
      )
    ).toBe(false);
  });

  it("is a row of one-character boxes from the focused one, only when the row is whole", () => {
    const row = [box(3, true), box(4), box(5), box(6), box(7), box(8)];
    expect(codeBoxes(row, 6).map(({ index }) => index)).toEqual([
      3, 4, 5, 6, 7, 8,
    ]);
    expect(codeBoxes(row.slice(0, 5), 6)).toEqual([]);
    expect(codeBoxes([box(3, true), box(4), box(9)], 3)).toEqual([]);
  });
});

const chromiumPath = chromiumForSuite("authenticator codes on Chromium") ?? "";
const haveChromium = chromiumPath !== "";

describe.skipIf(!haveChromium)("typing the code on a real page", () => {
  let server: Server;
  let origin = "";
  let process: ChildProcess | undefined;
  let profile = "";
  let endpoint = "";
  let browser: Browser;
  let page: Page;

  const pages = new Map<string, string>(
    Object.entries({
      "/one": `<form><label for="c">Authentication code</label><input id="c" autocomplete="one-time-code" inputmode="numeric"><button>Verify</button></form>`,
      "/boxes": `<form><p>Enter the 6-digit code</p>${[0, 1, 2, 3, 4, 5]
        .map((index) => `<input id="b${String(index)}" maxlength="1">`)
        .join("")}</form>`,
      "/search": `<form><label for="s">Search</label><input id="s"></form>`,
    })
  );

  beforeAll(async () => {
    server = createServer((request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(
        `<!doctype html><title>t</title>${pages.get(request.url ?? "") ?? ""}`
      );
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = z.object({ port: z.number() }).parse(server.address());
    origin = `http://127.0.0.1:${String(port)}`;
    profile = mkdtempSync(join(tmpdir(), "totp-"));
    process = spawn(
      chromiumPath,
      [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] }
    );
    endpoint = await new Promise<string>((resolve, reject) => {
      let seen = "";
      process?.stderr?.on("data", (chunk: Buffer) => {
        seen += chunk.toString();
        const found = /DevTools listening on (ws:\/\/\S+)/u.exec(seen)?.[1];
        if (found) resolve(found);
      });
      setTimeout(() => {
        reject(new Error("Chromium did not start"));
      }, 15_000);
    });
    browser = await chromium.connectOverCDP(endpoint);
    const context = browser.contexts()[0];
    if (!context) throw new Error("no context");
    page = context.pages()[0] ?? (await context.newPage());
  }, 30_000);

  afterAll(async () => {
    await browser.close().catch(() => undefined);
    process?.kill("SIGKILL");
    server.close();
    // A killed Chromium's helpers can still be writing its profile for a moment, which a whole
    // suite under load showed as ENOTEMPTY; the removal is tried again rather than failing a pass.
    rmSync(profile, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });

  it("types the code made for this page's own origin into the focused field, and marks it the vault's", async () => {
    await page.goto(`${origin}/one`);
    await page.focus("#c");
    const asked: string[] = [];
    const filled = await fillNativeOneTimeCode({
      debugEndpoint: endpoint,
      codeFor: async (frameOrigin) => {
        asked.push(frameOrigin);
        return { code: "492039", digits: 6 };
      },
    });
    expect(filled).toEqual({ filledFields: 1, origin });
    expect(asked).toEqual([origin]);
    expect(await page.inputValue("#c")).toBe("492039");
    expect(await page.getAttribute("#c", "data-vault-secret")).toBe("true");
  });

  it("types one digit a box across a row of boxes", async () => {
    await page.goto(`${origin}/boxes`);
    await page.focus("#b0");
    await fillNativeOneTimeCode({
      debugEndpoint: endpoint,
      codeFor: async () => ({ code: "730155", digits: 6 }),
    });
    const values = await Promise.all(
      [0, 1, 2, 3, 4, 5].map((index) => page.inputValue(`#b${String(index)}`))
    );
    expect(values.join("")).toBe("730155");
  });

  it("types nothing into a field that does not ask for a code", async () => {
    await page.goto(`${origin}/search`);
    await page.focus("#s");
    await expect(
      fillNativeOneTimeCode({
        debugEndpoint: endpoint,
        codeFor: async () => ({ code: "111111", digits: 6 }),
      })
    ).rejects.toThrow(/does not ask for a one-time code/u);
    expect(await page.inputValue("#s")).toBe("");
  });

  it("types nothing when the vault refuses this page's site", async () => {
    await page.goto(`${origin}/one`);
    await page.focus("#c");
    await expect(
      fillNativeOneTimeCode({
        debugEndpoint: endpoint,
        codeFor: () => Promise.reject(new Error("other site")),
      })
    ).rejects.toThrow(/other site/u);
    expect(await page.inputValue("#c")).toBe("");
  });
});
