/**
 * Real Chromium against local pages. The site is served on loopback and reached the way production
 * reaches one, through pinned egress, under a public name. A second server on loopback stands for
 * everything inside the network, and nothing a page does may reach it.
 */
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";
import type { Server as TcpServer } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { BrowserBusyError, BrowserRefusedError } from "@core/ports/browser";
import type { BrowserPort } from "@core/ports/browser";
import type { AdapterDeps, Ctl, PinnedEgress } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

// Found on any machine, or skipped loudly; under CI a missing Chromium fails the suite (RC7).
const chromiumPath = chromiumForSuite("local Chromium") ?? "";
const haveChromium = chromiumPath !== "";

const ctl: Ctl = { market: "us", signal: new AbortController().signal };

function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void
) {
  const server = createServer(handler);
  return new Promise<{ server: Server; port: number }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        server,
        port: z.object({ port: z.number() }).parse(server.address()).port,
      });
    });
  });
}

let inside: { server: Server; port: number };
let site: { server: Server; port: number };
let insideHits = 0;
const posted: string[] = [];
/** What each request to the site said it was, in order (decision BR1). */
const agents: string[] = [];

function page(body: string, headers: Record<string, string> = {}) {
  return { body: `<!doctype html><html><body>${body}</body></html>`, headers };
}

interface FixturePage {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly status?: number;
}

const pages = (insidePort: number): ReadonlyMap<string, FixturePage> =>
  new Map(
    Object.entries({
      "/": page(`
    <h1>Book a table</h1>
    <label for="who">Your name</label><input id="who" name="who" autocomplete="name">
    <label for="pw">Password</label><input id="pw" type="password" value="hunter2-secret">
    <label for="card">Card number</label><input id="card" name="cardnumber" value="4242424242424242">
    <form method="post" action="/book"><input name="party" value="2"><button>Continue</button></form>
    <img src="http://127.0.0.1:${String(insidePort)}/img">
    <script>fetch("http://127.0.0.1:${String(insidePort)}/fetch").catch(() => {});</script>
  `),
      "/to-metadata": {
        ...page(""),
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      },
      "/to-inside": {
        ...page(""),
        status: 302,
        headers: {
          location: `http://127.0.0.1:${String(insidePort)}/redirect`,
        },
      },
      // Fields whose markup says nothing personal: a picture still never shows what is typed (VS1).
      "/plain-fields": page(`
    <h1>Shipping</h1>
    <label for="full">Full name</label><input id="full" type="text">
    <label for="note">Delivery note</label><textarea id="note"></textarea>
    <label for="bare">House</label><input id="bare">
  `),
      "/cookie": page("<p>set</p>", { "set-cookie": "who=first; Path=/" }),
      // A page whose own scripts reach a port that is no website, as Chromium's own push service
      // reached mtalk.google.com:5228 beside Air India Express's home page (RR9).
      "/with-push": page(`
    <h1>Book your flight</h1>
    <img src="http://book.example:5228/gcm">
    <script>fetch("http://book.example:5228/push").catch(() => {});</script>
  `),
      // What the page's own script is told it is, beside what each request said (BR1).
      "/agent": page(
        '<p id="ua"></p><script>document.getElementById("ua").textContent = "agent:" + navigator.userAgent + " webdriver:" + String(navigator.webdriver);</script>'
      ),
      "/show-cookie": page(
        '<p id="c"></p><script>document.getElementById("c").textContent = "cookie:" + document.cookie;</script>'
      ),
      "/gone": { ...page("<p>Access denied</p>"), status: 403 },
      "/legal": {
        ...page("<p>Unavailable for legal reasons</p>"),
        status: 451,
      },
      "/challenge": page(
        '<div class="g-recaptcha" style="width:304px;height:78px"></div><p>Prove you are human</p>'
      ),
      // A challenge frame nobody can see, and an invisible one's badge: nothing to solve (VA7).
      "/quiet-challenge": page(
        '<iframe src="/recaptcha/api2/anchor?k=x" style="display:none"></iframe><div class="g-recaptcha" data-size="invisible" style="width:304px;height:78px"></div><div class="grecaptcha-badge" style="width:256px;height:60px"><iframe src="/recaptcha/api2/anchor?size=invisible" style="width:256px;height:60px"></iframe></div><div class="h-captcha" style="width:0;height:0"></div><p>News</p>'
      ),
    })
  );

beforeAll(async () => {
  inside = await listen((_request, response) => {
    insideHits += 1;
    response.end("inside");
  });
  site = await listen((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(z.instanceof(Buffer).parse(chunk));
      }
      const path = (request.url ?? "/").split("?")[0] ?? "/";
      agents.push(request.headers["user-agent"] ?? "");
      if (request.method === "POST") {
        posted.push(`${path} ${Buffer.concat(chunks).toString("utf8")}`);
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<p>Booked for 2</p>");
        return;
      }
      const found = pages(inside.port).get(path);
      response.writeHead(found?.status ?? (found ? 200 : 404), {
        "content-type": "text/html",
        ...found?.headers,
      });
      response.end(found?.body ?? "nothing");
    })();
  });
});

afterAll(() => {
  inside.server.close();
  site.server.close();
});

/** The site's public name, and one that points inside. Everything else does not resolve. */
function egressFor(): PinnedEgress {
  return {
    resolve: (host) => {
      if (host === "book.example" || host === "other.example") {
        return Promise.resolve([{ address: "93.184.216.34", family: 4 }]);
      }
      if (host === "sneaky.example") {
        return Promise.resolve([{ address: "10.0.0.5", family: 4 }]);
      }
      return Promise.reject(new Error("no such name"));
    },
    fetch: (url, init) =>
      fetch(
        `http://127.0.0.1:${String(site.port)}${url.pathname}${url.search}`,
        init
      ),
  };
}

/**
 * A stand-in for a market's own way out (BR3): it opens a tunnel only to the address it is given,
 * here the site's public address, which it reaches on loopback, and says what it was asked for.
 */
function wayOut(refuse = false) {
  const asked: string[] = [];
  const server: TcpServer = createTcpServer((client) => {
    client.once("data", (chunk: Buffer) => {
      const line = chunk.toString("latin1").split("\r\n")[0] ?? "";
      asked.push(line);
      if (refuse || line !== "CONNECT 93.184.216.34:80 HTTP/1.1") {
        client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const upstream = connect({ host: "127.0.0.1", port: site.port }, () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("error", () => client.destroy());
    });
  });
  return new Promise<{ asked: string[]; url: string; close: () => void }>(
    (resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const { port } = z.object({ port: z.number() }).parse(server.address());
        resolve({
          asked,
          url: `http://127.0.0.1:${String(port)}`,
          close: () => server.close(),
        });
      });
    }
  );
}

function portWith(now: () => number = Date.now): BrowserPort {
  const deps: AdapterDeps = {
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    pinnedEgress: egressFor(),
    routeFor: () => ({ model: "none" }),
    now,
  };
  return createLocalChromiumPort(deps);
}

const create = (port: BrowserPort, startUrl?: string) =>
  port.create(
    {
      workspaceId: "w1",
      persistProfile: false,
      takeoverExpected: false,
      startUrl,
    },
    ctl
  );

describe.skipIf(!haveChromium)("local Chromium", () => {
  it("reads a page by refs and never hands over what a secret field holds", async () => {
    const port = portWith();
    const session = await create(port, "http://book.example/");
    try {
      const snapshot = await port.observe(session.id, ctl);
      expect(snapshot.url).toBe("http://book.example/");
      const byName = new Map(
        snapshot.elements.map((element) => [element.name, element])
      );
      expect(byName.get("Your name")?.fieldKind).toBe("name");
      expect(byName.get("Password")).toMatchObject({ secret: true });
      expect(byName.get("Password")?.value).toBeUndefined();
      expect(byName.get("Card number")?.value).toBeUndefined();
      expect(JSON.stringify(snapshot)).not.toContain("hunter2");
      expect(JSON.stringify(snapshot)).not.toContain("4242424242424242");
      expect(snapshot.signals.login).toBe(true);

      const name = byName.get("Your name")?.ref ?? "";
      await port.act(
        session.id,
        { type: "fill", ref: name, text: "Asha" },
        ctl
      );
      const after = await port.observe(session.id, ctl);
      expect(after.fingerprint).not.toBe(snapshot.fingerprint);
      expect(
        after.elements.find((element) => element.ref === name)?.value
      ).toBe("Asha");

      const target = await port.target(
        session.id,
        { ref: byName.get("Continue")?.ref ?? "" },
        ctl
      );
      expect(target).toMatchObject({
        role: "button",
        name: "Continue",
        origin: "http://book.example",
        enabled: true,
      });
      const outcome = await port.act(
        session.id,
        { type: "click", ref: byName.get("Continue")?.ref ?? "" },
        ctl
      );
      expect(outcome.navigated).toBe(true);
      expect(outcome.url).toBe("http://book.example/book");
      expect(posted).toContain("/book party=2");

      // The page's own picture and script tried the inside of the network, and got nowhere.
      expect(insideHits).toBe(0);
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 30_000);

  it("refuses what is not a public http address, including through a redirect or a name", async () => {
    const port = portWith();
    await expect(create(port, "file:///etc/passwd")).rejects.toBeInstanceOf(
      BrowserRefusedError
    );
    await expect(
      create(port, `http://127.0.0.1:${String(inside.port)}/`)
    ).rejects.toBeInstanceOf(BrowserRefusedError);
    const session = await create(port, "http://book.example/");
    try {
      const refused = await Promise.all(
        [
          "javascript:alert(1)",
          "chrome://settings",
          "http://metadata.google.internal/",
          "http://sneaky.example/",
          "http://user:pass@book.example/",
          "http://book.example:5432/",
        ].map((url) =>
          port.act(session.id, { type: "navigate", url }, ctl).then(
            () => `${url} opened`,
            (cause: unknown) =>
              cause instanceof BrowserRefusedError ? "refused" : `${url} failed`
          )
        )
      );
      expect(new Set(refused)).toEqual(new Set(["refused"]));
      // A redirect is followed by the browser itself, so each hop is checked one at a time.
      await expect(
        port.act(
          session.id,
          { type: "navigate", url: "http://book.example/to-metadata" },
          ctl
        )
      ).rejects.toBeInstanceOf(BrowserRefusedError);
      await expect(
        port.act(
          session.id,
          { type: "navigate", url: "http://book.example/to-inside" },
          ctl
        )
      ).rejects.toBeInstanceOf(BrowserRefusedError);
      expect(insideHits).toBe(0);
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 40_000);

  it("never says a site refused it for a request the page or Chromium made beside it (RR9)", async () => {
    const port = portWith();
    const session = await create(port, "http://book.example/with-push");
    try {
      const reading = await port.observe(session.id, ctl);
      expect(reading.text).toContain("Book your flight");
      await expect(
        port.act(
          session.id,
          { type: "navigate", url: "http://book.example/with-push" },
          ctl
        )
      ).resolves.toMatchObject({ navigated: true });
      // The page's own address on a port that is no website is still refused, and said as that.
      await expect(
        port.act(
          session.id,
          { type: "navigate", url: "http://book.example:5228/" },
          ctl
        )
      ).rejects.toThrow("that port (5228) is not a website");
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 40_000);

  it("keeps one person's browser apart from another's", async () => {
    const port = portWith();
    const first = await create(port, "http://book.example/cookie");
    const second = await create(port, "http://book.example/show-cookie");
    try {
      await port.act(
        first.id,
        { type: "navigate", url: "http://book.example/show-cookie" },
        ctl
      );
      expect((await port.observe(first.id, ctl)).text).toContain(
        "cookie:who=first"
      );
      expect((await port.observe(second.id, ctl)).text).toBe("cookie:");
    } finally {
      await port.destroy(first.id, ctl);
      await port.destroy(second.id, ctl);
    }
  }, 30_000);

  it("says when a site refused it, gave a legal notice or put up a challenge", async () => {
    const port = portWith();
    const session = await create(port, "http://book.example/gone");
    try {
      expect((await port.observe(session.id, ctl)).signals.blocked).toBe(true);
      await port.act(
        session.id,
        { type: "navigate", url: "http://book.example/legal" },
        ctl
      );
      expect((await port.observe(session.id, ctl)).signals.legalNotice).toBe(
        true
      );
      await port.act(
        session.id,
        { type: "navigate", url: "http://book.example/challenge" },
        ctl
      );
      expect((await port.observe(session.id, ctl)).signals).toMatchObject({
        captcha: true,
        blocked: false,
      });
      await port.act(
        session.id,
        { type: "navigate", url: "http://book.example/quiet-challenge" },
        ctl
      );
      expect((await port.observe(session.id, ctl)).signals.captcha).toBe(false);
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 30_000);

  it("masks secret and personal fields in a picture, whatever they hold", async () => {
    const port = portWith();
    const session = await create(port, "http://book.example/");
    try {
      const name =
        (await port.observe(session.id, ctl)).elements.find(
          (element) => element.name === "Your name"
        )?.ref ?? "";
      await port.act(
        session.id,
        { type: "fill", ref: name, text: "Asha" },
        ctl
      );
      const before = await port.capture(session.id, { kind: "viewport" }, ctl);
      await port.act(
        session.id,
        { type: "fill", ref: name, text: "Somebody Else Entirely" },
        ctl
      );
      const after = await port.capture(session.id, { kind: "viewport" }, ctl);
      expect(Buffer.from(after).equals(Buffer.from(before))).toBe(true);
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 30_000);

  it("masks every typed field in a picture, even one marked as plain text (VS1)", async () => {
    const port = portWith();
    const session = await create(port, "http://book.example/plain-fields");
    try {
      const refs = new Map(
        (await port.observe(session.id, ctl)).elements.map((element) => [
          element.name,
          element.ref,
        ])
      );
      const fill = async (text: string) => {
        for (const field of ["Full name", "Delivery note", "House"]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- One field after another.
          await port.act(
            session.id,
            { type: "fill", ref: refs.get(field) ?? "", text },
            ctl
          );
        }
        return port.capture(session.id, { kind: "viewport" }, ctl);
      };
      const before = await fill("Asha");
      const after = await fill("Somebody Else Entirely, 42 Long Road");
      expect(Buffer.from(after).equals(Buffer.from(before))).toBe(true);
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 30_000);

  it("closes an idle browser itself, and runs no more than its limit at once", async () => {
    let now = Date.now();
    const port = portWith(() => now);
    const opened = await Promise.all([1, 2, 3, 4].map(() => create(port)));
    await expect(create(port)).rejects.toBeInstanceOf(BrowserBusyError);
    now += 11 * 60 * 1000;
    expect(await port.get(opened[0]?.id ?? "", ctl)).toBeNull();
    const fresh = await create(port);
    await port.destroy(fresh.id, ctl);
  }, 60_000);

  it("gives vault autofill a working debugging endpoint on loopback", async () => {
    const port = portWith();
    const session = await create(port, "http://book.example/");
    try {
      const endpoint = await port.debugEndpoint(session.id, ctl);
      expect(endpoint).toMatch(
        /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\//u
      );
      const socket = new WebSocket(endpoint);
      const reply = await new Promise<string>((resolve, reject) => {
        socket.addEventListener("open", () => {
          socket.send(JSON.stringify({ id: 1, method: "Target.getTargets" }));
        });
        socket.addEventListener("message", (event) => {
          resolve(String(event.data));
        });
        socket.addEventListener("error", () => {
          reject(new Error("no socket"));
        });
      });
      socket.close();
      expect(reply).toContain("book.example");
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 30_000);
  it("says it is Chrome and an AI agent, never HeadlessChrome, to the page and on every request (BR1)", async () => {
    const port = portWith();
    const before = agents.length;
    const session = await create(port, "http://book.example/agent");
    try {
      const snapshot = await port.observe(session.id, ctl);
      const told = /agent:(.*) webdriver:(\w+)/u.exec(snapshot.text);
      expect(told?.[1]).toMatch(
        / Chrome\/\d+[\d.]* Safari\/[\d.]+ AIAgentBrowser\/1\.0 \(/u
      );
      expect(told?.[1]).not.toContain("HeadlessChrome");
      // Nothing hides that it is automated.
      expect(told?.[2]).toBe("true");
      const sent = agents.slice(before);
      expect(sent.length).toBeGreaterThan(0);
      for (const agent of sent) expect(agent).toBe(told?.[1]);
      expect((await port.capabilities(ctl)).userAgent).toBe(told?.[1]);
    } finally {
      await port.destroy(session.id, ctl);
    }
  }, 30_000);

  it("leaves through the market's own way out, to the address it checked, and says when that fails (BR3)", async () => {
    const proxy = await wayOut();
    const port = portWith();
    const open = (egressProxy: string) =>
      port.create(
        {
          workspaceId: "w1",
          persistProfile: false,
          startUrl: "http://book.example/agent",
          egressProxy,
        },
        ctl
      );
    try {
      const session = await open(proxy.url);
      try {
        const snapshot = await port.observe(session.id, ctl);
        expect(snapshot.text).toContain("AIAgentBrowser/1.0");
        // Asked for the pinned address, never the name, so it resolved nothing itself.
        expect(proxy.asked[0]).toBe("CONNECT 93.184.216.34:80 HTTP/1.1");
        expect(proxy.asked.some((line) => line.includes("book.example"))).toBe(
          false
        );
      } finally {
        await port.destroy(session.id, ctl);
      }
      // A way out with a login in it is never used.
      await expect(
        open("http://user:pass@127.0.0.1:3128")
      ).rejects.toBeInstanceOf(BrowserRefusedError);
    } finally {
      proxy.close();
    }
    const closed = await wayOut(true);
    try {
      const failed = await open(closed.url).then(
        () => "opened",
        (cause: unknown) =>
          cause instanceof BrowserRefusedError ? cause.message : "other"
      );
      // Its failure is ours, said as that, and never the site refusing the browser.
      expect(failed).toContain("the market's way out");
    } finally {
      closed.close();
    }
  }, 60_000);
});
