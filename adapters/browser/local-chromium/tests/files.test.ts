/**
 * Files into a page and out of one on real Chromium (decisions FN2 and FN3): a file the person gave
 * goes into a file field, or into the chooser a button opens, from memory and never a path; a file
 * the page offers comes back in memory with Chromium's copy deleted; a download nobody asked for is
 * cancelled. A made-up site on loopback, reached through pinned egress under a public-looking name.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { createLocalChromiumPort } from "../port";
import { chromiumForSuite } from "@tests/helpers/chromium";

const chromiumPath = chromiumForSuite("files into and out of a page") ?? "";
const have = chromiumPath !== "";
const ctl: Ctl = { market: "us", signal: new AbortController().signal };

const bill = Buffer.from(
  "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n",
  "latin1"
);
let server: Server;
let sitePort = 0;
let billFetches = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    if (path === "/bill.pdf") {
      billFetches += 1;
      res.writeHead(200, {
        "content-type": "application/pdf",
        "content-disposition": 'attachment; filename="bill-october.pdf"',
      });
      res.end(bill);
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><html><body><h1>Apply</h1>
<label for="cv">Your CV</label><input type="file" id="cv">
<button id="pick">Attach a photo</button><input type="file" id="hidden" style="display:none">
<p id="out">nothing yet</p>
<a href="/bill.pdf" id="dl">Download October bill</a>
<script>
const show = (input) => input.addEventListener("change", () => {
  const file = input.files[0];
  document.getElementById("out").textContent = "got " + file.name + " " + file.size + " " + file.type;
});
show(document.getElementById("cv"));
show(document.getElementById("hidden"));
document.getElementById("pick").addEventListener("click", () => document.getElementById("hidden").click());
</script></body></html>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  sitePort = z.object({ port: z.number() }).parse(server.address()).port;
});
afterAll(() => server.close());

function port(): BrowserPort {
  return createLocalChromiumPort({
    env: { CHROMIUM_PATH: chromiumPath },
    fetch,
    routeFor: () => ({ model: "none" }),
    now: Date.now,
    pinnedEgress: {
      resolve: (h) =>
        h === "jobs.example"
          ? Promise.resolve([{ address: "93.184.216.34", family: 4 as const }])
          : Promise.reject(new Error("no")),
      fetch: (url, init) =>
        fetch(
          `http://127.0.0.1:${String(sitePort)}${url.pathname}${url.search}`,
          init
        ),
    },
  });
}

async function refOf(p: BrowserPort, id: string, name: string) {
  const snap = await p.observe(id, ctl);
  const el = snap.elements.find((e) => e.name.includes(name));
  if (!el) throw new Error(`no ${name}`);
  return el.ref;
}

async function textOf(p: BrowserPort, id: string) {
  return (await p.observe(id, ctl)).text;
}

describe.skipIf(!have)("files into and out of a page", () => {
  it("puts their file into a file field from memory, and into the chooser a button opens", async () => {
    const p = port();
    const s = await p.create(
      {
        workspaceId: "f1",
        persistProfile: false,
        startUrl: "http://jobs.example/",
      },
      ctl
    );
    try {
      const cv = {
        name: "cv.pdf",
        mediaType: "application/pdf",
        bytes: new Uint8Array(bill),
      };
      if (!p.upload) throw new Error("no upload");
      await p.upload(
        s.id,
        { ref: await refOf(p, s.id, "Your CV"), files: [cv] },
        ctl
      );
      expect(await textOf(p, s.id)).toContain(
        `got cv.pdf ${String(bill.byteLength)} application/pdf`
      );
      await p.upload(
        s.id,
        {
          ref: await refOf(p, s.id, "Attach a photo"),
          files: [{ ...cv, name: "photo.jpg", mediaType: "image/jpeg" }],
        },
        ctl
      );
      expect(await textOf(p, s.id)).toContain("got photo.jpg");
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 60_000);

  it("refuses no file, or a button that opens no chooser", async () => {
    const p = port();
    const s = await p.create(
      {
        workspaceId: "f2",
        persistProfile: false,
        startUrl: "http://jobs.example/",
      },
      ctl
    );
    try {
      if (!p.upload) throw new Error("no upload");
      await expect(
        p.upload(s.id, { ref: await refOf(p, s.id, "Your CV"), files: [] }, ctl)
      ).rejects.toThrow(/no file was given/u);
      await expect(
        p.upload(
          s.id,
          {
            ref: await refOf(p, s.id, "Download October bill"),
            files: [{ name: "a.txt", mediaType: "text/plain", bytes: bill }],
          },
          ctl
        )
      ).rejects.toThrow(/opened no file chooser|started no|not moved/u);
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 60_000);

  it("keeps a file the page offers in memory, by the press that downloads it", async () => {
    const p = port();
    const s = await p.create(
      {
        workspaceId: "f3",
        persistProfile: false,
        startUrl: "http://jobs.example/",
      },
      ctl
    );
    try {
      if (!p.download) throw new Error("no download");
      const file = await p.download(
        s.id,
        await refOf(p, s.id, "Download October bill"),
        ctl
      );
      expect(file.name).toBe("bill-october.pdf");
      expect(file.mediaType).toBe("application/pdf");
      expect(Buffer.from(file.bytes).equals(bill)).toBe(true);
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 60_000);

  it("cancels a download nobody asked for, and the page stays where it was", async () => {
    const p = port();
    const s = await p.create(
      {
        workspaceId: "f4",
        persistProfile: false,
        startUrl: "http://jobs.example/",
      },
      ctl
    );
    try {
      const before = billFetches;
      await p.act(
        s.id,
        { type: "click", ref: await refOf(p, s.id, "Download October bill") },
        ctl
      );
      expect(billFetches).toBeGreaterThan(before);
      expect(await textOf(p, s.id)).toContain("Apply");
    } finally {
      await p.destroy(s.id, ctl);
    }
  }, 60_000);
});
