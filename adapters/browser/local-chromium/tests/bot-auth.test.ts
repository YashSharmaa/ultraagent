/**
 * Web Bot Auth on the browser (agent protocols, P7; AGP12, AGB-p6-p7-6): with `botAuth` set and our
 * agent's key here, every request the page makes carries a signature over its own authority and
 * our `Signature-Agent`, which verifies under the key our directory lists; with either missing, the
 * browser runs unsigned as before; and the request policy still holds a page's own request back.
 * Real Chromium through the adapter, made-up sites on loopback through pinned egress.
 */
import { createPrivateKey, createPublicKey, verify } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserPort, CreateBrowser } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { chromiumForSuite } from "@tests/helpers/chromium";
import { botSignerOf } from "../bot-auth";
import { createLocalChromiumPort } from "../port";

const chromiumPath =
  chromiumForSuite("requests signed with Web Bot Auth") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };
const seed = Buffer.alloc(32, 9).toString("base64");
const agent = "https://agent.example";

/** Each request that reached a made-up site: its address and the headers it came with. */
let hits: { url: string; headers: Headers }[] = [];
afterEach(() => {
  hits = [];
});

const shop = `<!doctype html><html><body><h1>Shop</h1>
<img src="http://cdn.example/logo.png" alt="">
<button id="send">Send</button>
<script>
document.getElementById("send").addEventListener("click", () => {
  new Image().src = "http://tracker.example/leak.png";
});
</script></body></html>`;

function port(withKey: boolean): BrowserPort {
  return createLocalChromiumPort({
    env: {
      CHROMIUM_PATH: chromiumPath,
      AGENT_CARD_SIGNING_KEY: withKey ? seed : undefined,
    },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: {
      resolve: (host) =>
        host.endsWith(".example")
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 as const }])
          : Promise.reject(new Error("no")),
      fetch: (url, init) => {
        hits.push({ url: url.href, headers: new Headers(init.headers) });
        const page = url.hostname === "shop.example" && url.pathname === "/";
        return Promise.resolve(
          new Response(page ? shop : "<p>ok</p>", {
            status: 200,
            headers: { "content-type": "text/html" },
          })
        );
      },
    },
  });
}

function request(extra: Partial<CreateBrowser>): CreateBrowser {
  return {
    workspaceId: `bot-auth-${String(Math.random()).slice(2, 8)}`,
    persistProfile: false,
    takeoverExpected: false,
    startUrl: "http://shop.example/",
    ...extra,
  };
}

/** The signature base RFC 9421 would build from what arrived, and whether it verifies. */
function verifies(hit: { url: string; headers: Headers }) {
  const input = hit.headers.get("signature-input") ?? "";
  const agentHeader = hit.headers.get("signature-agent") ?? "";
  const signature = /^sig1=:([^:]+):$/u.exec(
    hit.headers.get("signature") ?? ""
  )?.[1];
  const params = input.replace(/^sig1=/u, "");
  const base = [
    `"@authority": ${new URL(hit.url).host}`,
    `"signature-agent";key="sig1": ${agentHeader.replace(/^sig1=/u, "")}`,
    `"@signature-params": ${params}`,
  ].join("\n");
  if (signature === undefined) return false;
  return verify(
    null,
    Buffer.from(base),
    publicKey,
    Buffer.from(signature, "base64")
  );
}

/** The public half of the seed, as our key directory lists it. */
const publicKey = createPublicKey(
  createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      Buffer.from(seed, "base64"),
    ]),
    format: "der",
    type: "pkcs8",
  })
);

describe("our agent's key for Web Bot Auth", () => {
  it("reads a 32-byte seed, names its key by its JWK thumbprint, and nothing else", () => {
    const signer = botSignerOf(seed);
    expect(signer?.keyid).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(botSignerOf(undefined)).toBeUndefined();
    expect(botSignerOf(Buffer.alloc(16).toString("base64"))).toBeUndefined();
  });
});

describe.skipIf(!have)("requests signed with Web Bot Auth (P7)", () => {
  it("signs the page and what it loads, each over its own authority, verifying under our key", async () => {
    const p = port(true);
    const s = await p.create(
      request({ botAuth: { agent, seconds: 300 } }),
      ctl
    );
    try {
      await p.observe(s.id, ctl);
      const page = hits.find((hit) => hit.url === "http://shop.example/");
      const logo = hits.find(
        (hit) => hit.url === "http://cdn.example/logo.png"
      );
      for (const hit of [page, logo]) {
        expect(hit?.headers.get("signature-agent")).toBe(`sig1="${agent}"`);
        expect(hit?.headers.get("signature-input")).toContain(
          'tag="web-bot-auth"'
        );
        expect(hit?.headers.get("signature-input")).toContain(
          `keyid="${botSignerOf(seed)?.keyid ?? ""}"`
        );
        expect(hit && verifies(hit)).toBe(true);
      }
    } finally {
      await p.destroy(s.id, ctl);
    }
  });

  it.each([
    ["without the switch", true, {}],
    ["without our key", false, { botAuth: { agent, seconds: 300 } }],
  ] as const)("stays unsigned %s", async (_case, withKey, extra) => {
    const p = port(withKey);
    const s = await p.create(request(extra), ctl);
    try {
      await p.observe(s.id, ctl);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.every((hit) => !hit.headers.has("signature"))).toBe(true);
    } finally {
      await p.destroy(s.id, ctl);
    }
  });

  it("leaves the request policy deciding: a page's own request to an unlisted site is still held", async () => {
    const p = port(true);
    const s = await p.create(
      request({
        botAuth: { agent, seconds: 300 },
        requestPolicy: { sites: [] },
      }),
      ctl
    );
    try {
      const snap = await p.observe(s.id, ctl);
      const ref = snap.elements.find((e) => e.name === "Send")?.ref;
      if (ref === undefined) throw new Error("no Send");
      await p.act(s.id, { type: "click", ref }, ctl);
      await new Promise((done) => setTimeout(done, 600));
      expect(
        hits.some((hit) => hit.url.startsWith("http://tracker.example"))
      ).toBe(false);
      expect(
        hits
          .find((hit) => hit.url === "http://shop.example/")
          ?.headers.has("signature")
      ).toBe(true);
    } finally {
      await p.destroy(s.id, ctl);
    }
  });
});
