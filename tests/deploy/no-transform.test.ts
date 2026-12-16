/**
 * The ingress says `no-transform` exactly once on every answer (LND13). A network edge in front
 * rewrites an answer that lacks the word (LND11), and since OPH45 the app says it itself on its
 * pages, so the ingress must add it only where the app's own words lack it: alone where the app
 * sent no Cache-Control, after the framework's own 404 words, and never a second time. Checked two
 * ways: both Caddyfiles' lines applied as Caddy applies them, to every Cache-Control value the app
 * sends; and, where a Caddy binary is installed (`CADDY_PATH`, or a usual place), the tunnelled
 * host's real Caddyfile run in front of an upstream that answers with those values.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { getAuthSession } from "@db/services/auth/session";
import { accountHeaders } from "@agent/lib/account/pages";
import { uploadPageHeaders } from "@agent/lib/compute/large-intake/page";
import { proxy } from "../../proxy";

vi.mock("@db/services/auth/session", () => ({
  getAuthSession: vi.fn<typeof getAuthSession>(async () => null),
}));

const files = ["deploy/Caddyfile", "deploy/au-host/Caddyfile"] as const;

/** Next's own words on a page it never keeps, such as its 404 for an unknown path. */
const frameworkNever =
  "private, no-cache, no-store, max-age=0, must-revalidate";

/** Every Cache-Control value the app answers with, `undefined` for none at all. */
async function appValues() {
  vi.stubEnv("OPS_ACCESS_TOKEN", "operator-token-for-a-test-0123456789");
  const answers = await Promise.all(
    ["/trust/privacy", "/waitlist", "/vault", "/memory", "/ops/login"].map(
      (path) => proxy(new NextRequest(`https://example.com${path}`))
    )
  );
  vi.unstubAllEnvs();
  const fromProxy = answers.map(
    (answer) => answer.headers.get("cache-control") ?? undefined
  );
  return [
    ...new Set([
      ...fromProxy,
      accountHeaders["cache-control"],
      uploadPageHeaders["cache-control"],
      frameworkNever,
      "public, max-age=31536000, immutable",
      "no-transform",
      "no-transform, private",
    ]),
    undefined,
  ];
}

/** A Cache-Control value's directives, as a cache reads them (case does not matter). */
const directivesOf = (value: string) =>
  value.split(",").map((part) => part.trim().toLowerCase());

/** One `>Cache-Control "find" "replace"` line, as the regular expression Caddy compiles. */
function replacement(find: string, replace: string) {
  const unquoted = find.replaceAll('\\"', '"');
  const insensitive = unquoted.startsWith("(?i)");
  return {
    pattern: new RegExp(
      insensitive ? unquoted.slice(4) : unquoted,
      insensitive ? "giu" : "gu"
    ),
    replace,
  };
}

/**
 * The main site's Cache-Control lines of a Caddyfile: its default, and its replacements in the
 * order Caddy applies them. Each `header` directive wraps the answer around the next, so the later
 * directive's change comes first; inside one directive's block, the lines run in the order written.
 */
function cacheLines(text: string) {
  const start = text.indexOf("{$PUBLIC_HOST}");
  const site = text.slice(start, text.indexOf("\n}", start));
  const fallback = /\n\theader \?Cache-Control "([^"]*)"/u.exec(site)?.[1];
  const line = />Cache-Control "((?:[^"\\]|\\.)*)" "([^"]*)"/gu;
  const directives = [
    ...site.matchAll(
      /\n\theader (?:\{\n((?:\t\t.*\n)+?)\t\}|(>Cache-Control .*))/gu
    ),
  ].map((match) =>
    [...(match[1] ?? match[2] ?? "").matchAll(line)].map((found) =>
      replacement(found[1] ?? "", found[2] ?? "")
    )
  );
  return { fallback, replacements: directives.toReversed().flat() };
}

/** What Caddy sends on for an upstream's value: the replacements in the order written, then the default where none was sent. */
function throughCaddyfile(text: string, value: string | undefined) {
  const { fallback, replacements } = cacheLines(text);
  if (value === undefined) return fallback;
  return replacements.reduce(
    (current, { pattern, replace }) => current.replace(pattern, replace),
    value
  );
}

/** Each value as it reaches a browser, and whether it says no-transform once and keeps the app's words. */
function verdicts(
  values: (string | undefined)[],
  answer: (value: string | undefined) => string | undefined
) {
  return values.map((value) => {
    const sent = answer(value) ?? "";
    const words = directivesOf(sent);
    return {
      value,
      once: words.filter((word) => word === "no-transform").length === 1,
      kept: directivesOf(value ?? "no-transform").every((word) =>
        words.includes(word)
      ),
    };
  });
}

describe("the ingress says no-transform once (LND13)", () => {
  it("in both Caddyfiles, the same lines", () => {
    const [base, tunnelled] = files.map((file) =>
      cacheLines(readFileSync(file, "utf8"))
    );
    expect(base?.fallback).toBe("no-transform");
    expect(base?.replacements.length).toBeGreaterThan(0);
    expect(
      String(
        tunnelled?.replacements.map((line) => [line.pattern, line.replace])
      )
    ).toBe(
      String(base?.replacements.map((line) => [line.pattern, line.replace]))
    );
  });

  it.each(files)(
    "on every Cache-Control the app sends, through %s",
    async (file) => {
      const text = readFileSync(file, "utf8");
      const values = await appValues();
      expect(values).toContain(frameworkNever);
      expect(values).toContain("no-store, no-transform");
      expect(
        verdicts(values, (value) => throughCaddyfile(text, value))
      ).toEqual(values.map((value) => ({ value, once: true, kept: true })));
    }
  );
});

/** The first Caddy binary that exists: `CADDY_PATH`, then the usual places. */
function findCaddy(
  // oxlint-disable-next-line eslint/no-restricted-properties -- A test's own setting, and no part of what runs in production.
  env: Readonly<Record<string, string | undefined>> = process.env
) {
  return [
    env.CADDY_PATH ?? "",
    "/opt/homebrew/bin/caddy",
    "/usr/local/bin/caddy",
    "/usr/bin/caddy",
  ].find((path) => path !== "" && existsSync(path));
}
const caddyPath = findCaddy();
if (caddyPath === undefined) {
  process.stderr.write(
    "SKIPPED the ingress in real Caddy: no Caddy binary (set CADDY_PATH). The Caddyfile lines are still checked above.\n"
  );
}

let upstream: Server | undefined;
let caddy: ChildProcess | undefined;
let folder = "";

afterAll(async () => {
  caddy?.kill();
  if (upstream) {
    await new Promise((resolve) => {
      upstream?.close(resolve);
    });
  }
  if (folder !== "") rmSync(folder, { recursive: true, force: true });
});

/** A free port on this machine's loopback, under 60000. */
async function freePort() {
  const probe = createServer();
  await new Promise<void>((resolve) => {
    probe.listen(0, "127.0.0.1", resolve);
  });
  const { port } = z
    .object({ port: z.number().max(65_535) })
    .parse(probe.address());
  await new Promise((resolve) => {
    probe.close(resolve);
  });
  return port;
}

describe.skipIf(caddyPath === undefined)(
  "the ingress in real Caddy (LND13)",
  () => {
    it("answers every value the app sends with no-transform once", async () => {
      const values = await appValues();
      upstream = createServer((request, response) => {
        const index = Number(
          new URL(request.url ?? "/", "http://up.invalid").pathname.slice(3)
        );
        const value = values[index];
        response.writeHead(
          200,
          value === undefined ? {} : { "cache-control": value }
        );
        response.end("up");
      });
      await new Promise<void>((resolve) => {
        upstream?.listen(0, "127.0.0.1", resolve);
      });
      const { port: upPort } = z
        .object({ port: z.number() })
        .parse(upstream.address());
      const [front, filesPort, other] = await Promise.all([
        freePort(),
        freePort(),
        freePort(),
      ]);
      folder = mkdtempSync(join(tmpdir(), "ingress-no-transform-"));
      const config = readFileSync("deploy/au-host/Caddyfile", "utf8")
        .replace(
          "reverse_proxy web:3000",
          `reverse_proxy 127.0.0.1:${String(upPort)}`
        )
        .replace("\n:80 {", `\nhttp://127.0.0.1:${String(other)} {`);
      writeFileSync(join(folder, "Caddyfile"), config);
      caddy = spawn(
        caddyPath ?? "",
        [
          "run",
          "--config",
          join(folder, "Caddyfile"),
          "--adapter",
          "caddyfile",
        ],
        {
          env: {
            NODE_ENV: "test",
            PATH: "/usr/bin:/bin",
            HOME: folder,
            XDG_DATA_HOME: folder,
            XDG_CONFIG_HOME: folder,
            PUBLIC_HOST: `127.0.0.1:${String(front)}`,
            PUBLIC_FILES_HOST: `http://127.0.0.1:${String(filesPort)}`,
          },
          stdio: "ignore",
        }
      );
      const origin = `http://127.0.0.1:${String(front)}`;
      const ready = async (tries: number): Promise<void> => {
        try {
          await fetch(`${origin}/p/0`);
        } catch (error) {
          if (tries <= 0) throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
          await ready(tries - 1);
        }
      };
      await ready(100);
      const sent = await Promise.all(
        values.map(async (_, index) => {
          const answer = await fetch(`${origin}/p/${String(index)}`);
          return answer.headers.get("cache-control") ?? undefined;
        })
      );
      expect(verdicts(values, (value) => sent[values.indexOf(value)])).toEqual(
        values.map((value) => ({ value, once: true, kept: true }))
      );
    }, 30_000);
  }
);
