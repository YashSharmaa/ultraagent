/**
 * The upload link for a file too large for the chat (decision HX19), through its real routes and
 * a real store: the page spends nothing; the first start spends the link and the second gets
 * nothing; only the session that started it can add parts, each capped; the end seals the parts,
 * in order and hashed, into one kept file of that conversation, which a code job can find. A part
 * missing, or a request from anywhere but the page, keeps nothing.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as EveChannels from "eve/channels";
import { z } from "zod";
import { localFsDefinition } from "@adapters/blob/local-fs/definition";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import { findOriginal, listOriginals } from "@agent/lib/media/originals";

interface State {
  store: BlobPort | undefined;
}

const state = vi.hoisted((): State => ({ store: undefined }));

vi.mock("eve/channels", async (importOriginal) => ({
  ...(await importOriginal<typeof EveChannels>()),
  defineChannel: <T>(definition: T) => definition,
}));
vi.mock("@compose/production", () => ({
  productionComposition: { stackFor: () => ({ blob: state.store }) },
}));
vi.mock("@agent/lib/messaging/trace", () => ({
  traceMetric: () => undefined,
  logFailure: () => undefined,
}));

const { default: channel } = await import("@agent/channels/uploads");
const { mintUploadLink, uploadLinkLimits } =
  await import("@agent/lib/compute/large-intake/links");
const { uploadPageHeaders, uploadScript } =
  await import("@agent/lib/compute/large-intake/page");

interface CapturedDefinition {
  readonly routes: readonly {
    readonly path: string;
    readonly method: string;
    handler(
      request: Request,
      context: { params: Record<string, string> }
    ): Promise<Response>;
  }[];
}
// SAFETY: `defineChannel` is mocked above to return its definition unchanged.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The channel value is opaque by design.
const { routes } = channel as unknown as CapturedDefinition;

const ctl: Ctl = { market: "in", signal: new AbortController().signal };
const startedSchema = z.object({ session: z.string(), partBytes: z.number() });
const conversationId = "0b0e1f6e-3c3a-4f6f-8c2e-9a1d2b3c4d5e";
const fromPage = { "x-page-action": "1", "sec-fetch-site": "same-origin" };

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "upload-link-"));
  state.store = localFsDefinition.create({
    env: { BLOB_LOCAL_DIR: root },
    fetch: () => Promise.reject(new Error("no network")),
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function call(
  method: string,
  path: string,
  params: Record<string, string>,
  init: { headers?: Record<string, string>; body?: BodyInit } = {}
) {
  const route = routes.find(
    (candidate) => candidate.method === method && candidate.path === path
  );
  if (!route) throw new Error(`No route ${method} ${path}`);
  return route.handler(
    new Request("https://files.example/files/upload", {
      method,
      headers: init.headers,
      body: init.body,
    }),
    { params }
  );
}

async function mint() {
  if (!state.store) throw new Error("no store");
  return (await mintUploadLink({ conversationId }, state.store, ctl)).token;
}

const page = "/files/upload/:market/:token";
const start = "/files/upload/:market/:token/start";
const part = "/files/upload/:market/:token/part/:index";
const done = "/files/upload/:market/:token/done";

describe("the upload link", () => {
  it("opens a page that spends nothing, runs only its own script, and goes once spent", async () => {
    const token = await mint();
    const opened = await call("GET", page, { market: "in", token });
    expect(opened.status).toBe(200);
    const hash = createHash("sha256").update(uploadScript).digest("base64");
    expect(opened.headers.get("content-security-policy")).toContain(
      `'sha256-${hash}'`
    );
    expect(uploadPageHeaders["content-security-policy"]).toContain(
      "connect-src 'self'"
    );
    // Opening it twice still spends nothing.
    expect((await call("GET", page, { market: "in", token })).status).toBe(200);
    expect(
      (
        await call(
          "POST",
          start,
          { market: "in", token },
          { headers: fromPage }
        )
      ).status
    ).toBe(200);
    expect((await call("GET", page, { market: "in", token })).status).toBe(410);
  });

  it("sends a file in parts into the conversation's kept files, sealed by its hash", async () => {
    const token = await mint();
    const started = await call(
      "POST",
      start,
      { market: "in", token },
      { headers: fromPage }
    );
    const { session, partBytes } = startedSchema.parse(await started.json());
    expect(partBytes).toBe(uploadLinkLimits.partBytes);
    // A second start, by anyone, gets nothing.
    expect(
      (
        await call(
          "POST",
          start,
          { market: "in", token },
          { headers: fromPage }
        )
      ).status
    ).toBe(410);
    const parts = ["date,amount\n", "2026-01-01,4\n", "2026-01-02,5\n"];
    for (const [index, text] of parts.entries()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Parts are sent in order, as the page sends them.
      const sent = await call(
        "PUT",
        part,
        { market: "in", token, index: String(index) },
        {
          headers: { ...fromPage, "x-upload-session": session },
          body: text,
        }
      );
      expect(sent.status).toBe(204);
    }
    const total = parts.join("");
    const sealed = await call(
      "POST",
      done,
      { market: "in", token },
      {
        headers: { ...fromPage, "x-upload-session": session },
        body: JSON.stringify({
          parts: 3,
          bytes: total.length,
          extension: "csv",
        }),
      }
    );
    expect(sealed.status).toBe(200);
    const store = state.store;
    if (!store) throw new Error("no store");
    const [kept] = await listOriginals(conversationId, store, ctl);
    expect(kept).toMatchObject({
      source: "link",
      kind: "sheet",
      extension: "csv",
      bytes: total.length,
    });
    expect(kept?.sha256).toBe(createHash("sha256").update(total).digest("hex"));
    expect(
      await findOriginal(conversationId, kept?.name ?? "", store, ctl)
    ).toBeDefined();
  });

  it("takes nothing from anywhere but the page, or without the session that started it", async () => {
    const token = await mint();
    expect((await call("POST", start, { market: "in", token })).status).toBe(
      403
    );
    expect(
      (
        await call(
          "POST",
          start,
          { market: "in", token },
          { headers: { ...fromPage, "sec-fetch-site": "cross-site" } }
        )
      ).status
    ).toBe(403);
    const started = await call(
      "POST",
      start,
      { market: "in", token },
      { headers: fromPage }
    );
    const { session } = startedSchema.parse(await started.json());
    const wrongSession = await call(
      "PUT",
      part,
      { market: "in", token, index: "0" },
      {
        headers: { ...fromPage, "x-upload-session": "x".repeat(43) },
        body: "abc",
      }
    );
    expect(wrongSession.status).toBe(403);
    const tooBig = await call(
      "PUT",
      part,
      { market: "in", token, index: "0" },
      {
        headers: { ...fromPage, "x-upload-session": session },
        body: new Uint8Array(uploadLinkLimits.partBytes + 1),
      }
    );
    expect(tooBig.status).toBe(413);
    expect((await call("GET", page, { market: "zz", token })).status).toBe(410);
  });

  it("keeps nothing when a part never arrived", async () => {
    const token = await mint();
    const started = await call(
      "POST",
      start,
      { market: "in", token },
      { headers: fromPage }
    );
    const { session } = startedSchema.parse(await started.json());
    await call(
      "PUT",
      part,
      { market: "in", token, index: "1" },
      {
        headers: { ...fromPage, "x-upload-session": session },
        body: "second half",
      }
    );
    const sealed = await call(
      "POST",
      done,
      { market: "in", token },
      {
        headers: { ...fromPage, "x-upload-session": session },
        body: JSON.stringify({ parts: 2, bytes: 20 }),
      }
    );
    expect(sealed.status).toBe(400);
    const store = state.store;
    if (!store) throw new Error("no store");
    expect(await listOriginals(conversationId, store, ctl)).toEqual([]);
  });
});
