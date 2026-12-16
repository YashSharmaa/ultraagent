/**
 * Our pages say `no-transform` themselves (OPH45). Behind Cloudflare the edge rewrites an HTML
 * answer that lacks it: it injected a third-party analytics script into /trust, /waitlist and
 * /files/<token> on a phone, and it would hide every address on a page behind its own script,
 * which our policy then blocks. Sent by our code on every HTML answer of the app, the portal,
 * /trust, /waitlist and /files, no edge rule is needed for it, and each page keeps its own
 * private and no-store words.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import type { getAuthSession } from "@db/services/auth/session";
import { accountHeaders } from "@agent/lib/account/pages";
import { uploadPageHeaders } from "@agent/lib/compute/large-intake/page";
import { portalResponse } from "../../app/_portal/page";
import { proxy } from "../../proxy";

vi.mock("@db/services/auth/session", () => ({
  getAuthSession: vi.fn<typeof getAuthSession>(async () => null),
}));

/** Every source file under a folder, tests left out. */
function sources(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) {
      return name === "_tests" || name === "tests" || name === "node_modules"
        ? []
        : sources(path);
    }
    return /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name) ? [path] : [];
  });
}

/** A file that answers with HTML: it sets that content type itself. */
const servesHtml = (text: string) =>
  /["']content-type["']\s*:\s*["'`]text\/html/u.test(text);

/** Every string in a file that is a cache directive list (what a `cache-control` header holds). */
function cacheValues(source: string) {
  const text = source
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .replaceAll(/^\s*\/\/.*$/gmu, "");
  return [
    ...text.matchAll(
      /["'`]((?:public|private|no-store|no-cache)(?:,\s*(?:public|private|no-store|no-cache|no-transform|must-revalidate|max-age=[^,"'`]+))*)["'`]/gu
    ),
  ].map((match) => match[1] ?? "");
}

describe("every HTML answer of ours says no-transform (OPH45)", () => {
  const files = [...sources("agent"), ...sources("app"), "proxy.ts"].filter(
    (path) => servesHtml(readFileSync(path, "utf8")) || path === "proxy.ts"
  );

  it("finds the pages it is about", () => {
    for (const page of [
      "agent/channels/files.ts",
      "agent/channels/app.ts",
      "agent/channels/portal.ts",
      "agent/lib/account/pages.ts",
      "app/_portal/page.ts",
      "app/status/route.ts",
    ]) {
      expect(files).toContain(page);
    }
  });

  it("in every cache-control value a file that serves HTML sets, keeping its own words", () => {
    const missing = files.flatMap((path) =>
      cacheValues(readFileSync(path, "utf8"))
        .filter((value) => !value.split(/,\s*/u).includes("no-transform"))
        .map((value) => `${path}: ${value}`)
    );
    expect(missing).toEqual([]);
  });

  it("on the account screens, the upload page and the sign-up page", async () => {
    expect(accountHeaders["cache-control"]).toBe("no-store, no-transform");
    expect(uploadPageHeaders["cache-control"]).toBe(
      "private, no-store, no-transform"
    );
    const pages = await Promise.all(
      [false, true].map((invite) => portalResponse({ invite }))
    );
    for (const page of pages) {
      expect(page.headers.get("cache-control")).toBe("no-store, no-transform");
    }
  });

  it.each([
    "/trust",
    "/trust/privacy",
    "/trust/terms",
    "/trust/health",
    "/trust/crisis",
    "/waitlist",
  ])(
    "on %s, with the words the framework gives a page that is never kept",
    async (path) => {
      const response = await proxy(
        new NextRequest(`https://example.com${path}`)
      );
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("cache-control")).toBe(
        "private, no-cache, no-store, max-age=0, must-revalidate, no-transform"
      );
    }
  );

  it("on the console, the one-time links and the vault, behind the proxy's own headers", async () => {
    vi.stubEnv("OPS_ACCESS_TOKEN", "operator-token-for-a-test-0123456789");
    const paths = [
      "/grant/some-token",
      "/vault/expired",
      "/ops/login",
      "/vault",
    ];
    const answers = await Promise.all(
      paths.map((path) => proxy(new NextRequest(`https://example.com${path}`)))
    );
    expect(
      answers.map((response) => response.headers.get("cache-control"))
    ).toEqual(paths.map(() => "no-store, no-transform"));
    vi.unstubAllEnvs();
  });

  // Cold review E4: a route's own `no-store` replaced the proxy's `no-store, no-transform` on these,
  // and the dashboard's script said nothing on a HEAD (RAP10).
  it("on the routes behind the proxy's own words, which say both themselves", async () => {
    for (const path of [
      "app/ops/api/v1/_lib/shape.ts",
      "app/ops/(console)/dashboard/live.js/route.ts",
      "app/grant/[token]/open/route.ts",
      "app/api/link/route.ts",
      "app/memory/entries/route.ts",
      "app/memory/export/route.ts",
    ]) {
      const values = cacheValues(readFileSync(path, "utf8"));
      expect(values.map((value) => `${path}: ${value}`)).toEqual([
        `${path}: no-store, no-transform`,
      ]);
    }
    const { GET, HEAD } =
      await import("../../app/ops/(console)/dashboard/live.js/route");
    for (const answer of [GET(), HEAD()]) {
      expect(answer.headers.get("cache-control")).toBe(
        "no-store, no-transform"
      );
      expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("and leaves a route's own answer alone where it is not a page", async () => {
    const paths = [
      "/waitlist/join",
      "/webhooks/telegram",
      "/trustee",
      "/status",
    ];
    const answers = await Promise.all(
      paths.map((path) =>
        proxy(
          new NextRequest(`https://example.com${path}`, {
            method: path === "/status" ? "GET" : "POST",
          })
        )
      )
    );
    expect(
      answers.map((response) => response.headers.get("cache-control"))
    ).toEqual(paths.map(() => null));
  });
});
