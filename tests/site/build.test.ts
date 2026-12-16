/**
 * What `pnpm site:build` writes for search engines, AI search and browsing agents (decisions SEO1
 * to SEO12). The build runs once into a folder of its own, and each file it writes is checked
 * against the decision that asked for it: a real 404 page, the `_headers` file from the one policy,
 * robots.txt and the sitemap from `landingSite`, a canonical address on every page, the identity
 * markup, the true description, the supporting pages, the landmark, the PNG icon, llms.txt and
 * the IndexNow key. The product's name is read from config, never typed. Since 2026-12-16 the code
 * is public and the hosted beta is gone: the site leads to the repository, holds no form, sends
 * nothing anywhere and links to nothing on the app's old address.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { XMLParser } from "fast-xml-parser";
import { SyntaxValidator } from "fast-xml-validator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { siteCopy } from "@config/copy";
import { contacts } from "@config/public-pages";
import { landingSite } from "@config/settings";
import { fillName } from "@core/turn/entry";
import { entityWords } from "../trust/entity-words";

const name = controlPlane.product.name;
const out = join(tmpdir(), `site-${randomUUID()}`);
// The photographs' widths and size hint (OSS13), as the pictures' contract fixes them.
const pictureWidths = [480, 640, 828, 1024];
const pictureSizes =
  "(min-width: 48rem) and (max-height: 34rem) 18rem, (min-width: 48rem) and (max-height: 55.5rem) calc((100vh - 10rem) * 0.75), (min-width: 48rem) 34rem, 70vw";
const shotIds = siteCopy.story.chapters.flatMap((chapter) =>
  chapter.shots.map((shot) => shot.id)
);
const escapeRegExp = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
let printed = "";

const read = (file: string) => readFileSync(join(out, file), "utf8");
const all = (text: string, pattern: RegExp) =>
  Array.from(text.matchAll(pattern), (match) => match[1] ?? "");
const canonicalOf = (html: string) =>
  all(html, /<link rel="canonical" href="([^"]*)"/gu);
const metaCspOf = (html: string) =>
  /http-equiv="Content-Security-Policy" content="([^"]*)"/u
    .exec(html)?.[1]
    ?.replaceAll("&#39;", "'");

/** The links in a page's header, in order. */
const headerLinks = (html: string) =>
  all(
    /<header class="top">([\s\S]*?)<\/header>/u.exec(html)?.[1] ?? "",
    /<a (?:class="[^"]*" )?href="([^"]*)"/gu
  ).filter((href) => href !== "/");

function filesUnder(folder: string): string[] {
  return readdirSync(folder).flatMap((entry) => {
    const path = join(folder, entry);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

// `_headers` as Cloudflare Pages reads it: a path, then its indented headers.
function headerBlocks(text: string) {
  const blocks = new Map<string, string[]>();
  let current: string[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    if (line.startsWith("  ")) current.push(line.trim());
    else {
      current = [];
      blocks.set(line, current);
    }
  }
  return blocks;
}

const supportingPages = landingSite.sitePages.filter(
  (page) => page.path !== "/"
);
const htmlOutputs = [
  "index.html",
  "404.html",
  ...supportingPages.map((page) => page.file),
];

beforeAll(() => {
  printed = execFileSync(
    join("node_modules", ".bin", "tsx"),
    ["scripts/build-site.ts", "--out", out],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  );
}, 120_000);

afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

describe("the site's build, for search and agents", () => {
  it("answers an unknown address with a real 404 page (SEO1)", () => {
    const page = read("404.html");
    expect(page).toContain('<meta name="robots" content="noindex" />');
    expect(page).not.toContain('rel="canonical"');
    expect(page).not.toContain("<script");
    expect(page).toMatch(/href="\/style\.css\?v=[0-9a-f]{10}"/u);
    expect(page).toContain(`<a class="mark" href="/"`);
  });

  it("writes _headers from the one policy, noindex until the site is opened (SEO2)", () => {
    const blocks = headerBlocks(read("_headers"));
    const everything = blocks.get("/*") ?? [];
    const headerCsp = everything
      .find((line) => line.startsWith("Content-Security-Policy: "))
      ?.slice("Content-Security-Policy: ".length);
    for (const file of htmlOutputs)
      expect(`${metaCspOf(read(file)) ?? ""}; frame-ancestors 'none'`).toBe(
        headerCsp
      );
    expect(everything).toContain("X-Content-Type-Options: nosniff");
    expect(everything).toContain(
      "Referrer-Policy: strict-origin-when-cross-origin"
    );
    expect(everything.includes("X-Robots-Tag: noindex")).toBe(
      !landingSite.indexable
    );
    // The copies on pages.dev, and the two files that are for machines, never a search result,
    // whether or not the site is open.
    for (const host of [
      "https://:project.pages.dev/*",
      "https://:version.:project.pages.dev/*",
      "/llms.txt",
      `/${landingSite.indexNowKey}.txt`,
    ])
      expect(blocks.get(host)).toEqual(["X-Robots-Tag: noindex"]);
    for (const page of landingSite.sitePages) {
      const paths =
        page.path === "/" ? ["/", "/index.html"] : [page.path, `/${page.file}`];
      for (const path of paths) {
        expect(blocks.get(path)?.join()).toMatch(
          /Cache-Control: .*no-transform/u
        );
        // A page is always asked about again, never kept as immutable.
        expect(blocks.get(path)?.join()).not.toMatch(/immutable/u);
      }
    }
    // No file is told to be kept without asking (OSS15, which took back OSS13's year for stamped
    // addresses: while a deployment rolls out, a server still on the one before can answer a new
    // stamped address with the old file, and a browser would then keep that for a year). So no
    // path has a rule of its own for these, and nothing anywhere says immutable or names a year.
    for (const path of [
      "/shots/*",
      "/demo/*",
      "/fonts/*",
      "/style.css",
      "/site.js",
    ])
      expect({ path, headers: blocks.get(path) }).toEqual({
        path,
        headers: undefined,
      });
    expect(read("_headers")).not.toMatch(/immutable|max-age=31536000/u);
    expect(everything.join()).not.toMatch(/Cache-Control/u);
    // And each of those kinds is named by the home page only with its stamp.
    const home = read("index.html");
    const pictureAddresses = home.match(/\/(?:shots|demo)\/[\w.-]+\S*/gu) ?? [];
    expect(pictureAddresses.length).toBeGreaterThan(shotIds.length * 9);
    expect(
      pictureAddresses.filter(
        (address) =>
          !/^\/(?:shots|demo)\/[\w.-]+\?v=[0-9a-f]{10}(?:"|$)/u.test(address)
      )
    ).toEqual([]);
    expect(home).toMatch(/"\/style\.css\?v=[0-9a-f]{10}"/u);
    expect(home).toMatch(/"\/site\.js\?v=[0-9a-f]{10}"/u);
  });

  it("lets every crawler in and points at a dated sitemap (SEO3)", () => {
    const robots = read("robots.txt").split("\n");
    expect(robots).toContain("User-agent: *");
    expect(robots).toContain("Allow: /");
    expect(robots).toContain(`Sitemap: ${landingSite.siteOrigin}/sitemap.xml`);
    expect(robots.join("\n")).not.toMatch(/Disallow/iu);

    const sitemap = read("sitemap.xml");
    expect(SyntaxValidator.validate(sitemap)).toBe(true);
    const parsed = z
      .object({
        urlset: z.object({
          url: z.array(z.object({ loc: z.string(), lastmod: z.string() })),
        }),
      })
      .parse(new XMLParser({ isArray: (tag) => tag === "url" }).parse(sitemap));
    expect(parsed.urlset.url).toEqual(
      landingSite.sitePages.map((page) => ({
        loc: `${landingSite.siteOrigin}${page.path}`,
        lastmod: page.updated,
      }))
    );
    expect(sitemap).not.toMatch(/priority|changefreq|404|llms|indexnow/u);
  });

  it("gives every listed page one canonical address of its own (SEO4)", () => {
    for (const page of landingSite.sitePages) {
      const html = read(page.file);
      const expected = `${landingSite.siteOrigin}${page.path}`;
      expect(canonicalOf(html)).toEqual([expected]);
      expect(html).toContain(
        `<meta property="og:url" content="${expected}" />`
      );
    }
  });

  it("says who it is in one JSON-LD graph, and runs no other inline script (SEO5)", () => {
    const html = read("index.html");
    const blocks = all(
      html,
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/gu
    );
    expect(blocks).toHaveLength(1);
    const text = blocks[0] ?? "";
    expect(text).not.toContain("<");
    const graph = z
      .object({
        "@context": z.literal("https://schema.org"),
        "@graph": z.array(z.record(z.string(), z.unknown())),
      })
      .parse(JSON.parse(text))["@graph"];
    expect(graph.map((node) => node["@type"])).toEqual([
      "WebSite",
      "Organization",
      "SoftwareSourceCode",
    ]);
    for (const node of graph) expect(node.name).toBe(name);
    for (const node of graph.slice(0, 2))
      expect(node.url).toBe(`${landingSite.siteOrigin}/`);
    // The code: where it is and its licence (2026-12-16).
    const code = graph[2] ?? {};
    expect(code.codeRepository).toBe(
      "https://github.com/YashSharmaa/ultraagent"
    );
    expect(code.license).toBe(
      "https://github.com/YashSharmaa/ultraagent/blob/main/LICENSE"
    );
    const organization = graph[1] ?? {};
    expect(organization.logo).toBe(
      `${landingSite.siteOrigin}/brand/icon-512.png`
    );
    const sameAs: readonly string[] = landingSite.sameAs;
    expect("sameAs" in organization).toBe(sameAs.length > 0);
    // The only scripts anywhere: that data block, and the hero's own module from our origin.
    for (const file of htmlOutputs) {
      const scripts = all(read(file), /<script([^>]*)>/gu);
      for (const attributes of scripts)
        expect(attributes).toMatch(
          /^ (?:type="application\/ld\+json"|type="module" src="\/site\.js\?v=[0-9a-f]{10}")$/u
        );
    }
  });

  it("says only what is true, before it is indexed (SEO6)", () => {
    const description =
      /<meta name="description" content="([^"]*)"/u.exec(
        read("index.html")
      )?.[1] ?? "";
    // The code is public and free for personal use (2026-12-16); there is no hosted service to
    // join, so nothing says it is invite only.
    expect(description).toContain("Its code is public on GitHub");
    expect(description).toContain("free for personal use");
    expect(description).not.toMatch(/invite|waitlist|sign up/iu);
    for (const file of [...htmlOutputs, "llms.txt", "manifest.webmanifest"]) {
      expect(read(file)).not.toMatch(
        /voiceover|whatsapp|imessage|check ?out/iu
      );
      // An email always asks (gmail-send is irreversible), but a person's own words to someone
      // they message go at once behind an undo (README, v0.19.0), so no page says it asks before
      // it sends anything at all.
      expect(read(file)).not.toMatch(/sends? anything/iu);
    }
  });

  it("adds one short, dated supporting page, Privacy, and the header's two links on every page (SEO7, OSS7)", () => {
    expect(supportingPages.map((page) => page.path)).toEqual(["/privacy"]);
    for (const page of supportingPages) {
      const html = read(page.file);
      expect(all(html, /<h1>/gu)).toHaveLength(1);
      expect(html).toContain(`<time datetime="${page.updated}">`);
      expect(html).not.toContain("<script");
      expect(html).toContain('<a class="mark" href="/"');
    }
    // The header: the code on GitHub and a word about enterprise, exactly those two, on every
    // page (OSS7).
    for (const file of htmlOutputs)
      expect({ file, links: headerLinks(read(file)) }).toEqual({
        file,
        links: [landingSite.repository, enterpriseMail],
      });
  });

  it("has a main landmark and says where the action leads (SEO8)", () => {
    const html = read("index.html");
    expect(all(html, /(<main)/gu)).toHaveLength(1);
    expect(html).toMatch(/<a\s+class="act"[^>]*aria-describedby="start-note"/u);
    expect(html).toContain(
      `<span class="sr" id="start-note">${siteCopy.startNote}</span>`
    );
  });

  it("names a PNG icon on every page, at a stable address (SEO9)", () => {
    for (const file of htmlOutputs)
      expect(read(file)).toMatch(
        /<link\s+rel="icon"\s+type="image\/png"\s+sizes="192x192"\s+href="\/brand\/icon-192\.png"/u
      );
    expect(existsSync(join(out, "brand/icon-192.png"))).toBe(true);
  });

  it("writes a short, true llms.txt (SEO10)", () => {
    const text = read("llms.txt");
    expect(text.startsWith(`# ${name}\n`)).toBe(true);
    expect(text).toMatch(/^> /mu);
    expect(text).not.toMatch(/\/about|\/questions/u);
    expect(text).toContain(`${landingSite.siteOrigin}/privacy`);
    expect(text).toContain(
      `- [GitHub](${landingSite.repository}): ${siteCopy.llms.code}`
    );
  });

  it("serves the IndexNow key at its own address, out of the sitemap (SEO11)", () => {
    expect(landingSite.indexNowKey).toMatch(/^[A-Za-z0-9-]{8,128}$/u);
    // The whole body is the key, byte for byte: no trailing newline for an engine to compare.
    expect(read(`${landingSite.indexNowKey}.txt`)).toBe(
      landingSite.indexNowKey
    );
    expect(read("sitemap.xml")).not.toContain(landingSite.indexNowKey);
  });

  it("keeps the retired name out, and the new files off the hero's first paint (SEO12)", () => {
    const retired = new RegExp(["inst", "inct"].join(""), "iu");
    const texts = filesUnder(out)
      .map((path) => relative(out, path))
      .filter((file) =>
        /\.(?:html|css|js|txt|xml|webmanifest)$|^_headers$|^_redirects$/u.test(
          file
        )
      );
    expect(texts.length).toBeGreaterThan(10);
    expect(texts.filter((file) => retired.test(read(file)))).toEqual([]);
    // The first paint is the hero's own files alone: none of the new pages or crawl files count,
    // and no photograph of the story, which is fetched apart from it (OSS8). Since OSS13 it counts
    // what a current browser fetches for the hero: the poster as AVIF, never its WebP too (was the
    // WebP, when there was no AVIF), and every photograph's stand-in, which is not lazy.
    const paint = [
      "index.html",
      "style.css",
      "site.js",
      "icon.svg",
      "demo/poster.avif",
      "fonts/ultra-display.woff2",
      "fonts/ultra-text.woff2",
      ...shotIds.map((id) => `shots/${id}-lq.webp`),
    ].reduce((sum, file) => {
      const raw = readFileSync(join(out, file));
      return sum + Math.min(raw.length, gzipSync(raw, { level: 9 }).length);
    }, 0);
    const reported = /([\d.]+) KB first paint/u.exec(printed)?.[1];
    expect(reported).toBe((paint / 1024).toFixed(1));
    expect(paint).toBeLessThan(200 * 1024);
    // Lighter than the live plush it replaced (101 KB on a phone; LND2), with no WebGL shipped.
    expect(paint).toBeLessThan(101 * 1024);
    expect(existsSync(join(out, "fur.js"))).toBe(false);
    expect(existsSync(join(out, "plush.js"))).toBe(false);
  });

  it("holds the page to its budgets: the first paint, and the story's photographs apart from it in each format (cold audit 345, OSS8, OSS13)", () => {
    // A second "whole page on a phone" budget measured the same bytes as the first paint, so there
    // is none. The photographs are fetched apart from the first paint, and since OSS13 have one
    // budget per format, the most one reader can fetch in it: the five at their largest (was one
    // line for every file in the folder, 800 KB, when there were two widths in one format).
    expect(printed.match(/\(budget /gu) ?? []).toHaveLength(4);
    expect(printed).toMatch(/ KB first paint \(budget 200\.0 KB\)/u);
    expect(printed).not.toMatch(/on a phone, the whole page/u);
    for (const [format, budget] of [
      ["AVIF", 200],
      ["WebP", 410],
    ] as const) {
      const largest = shotIds.reduce((sum, id) => {
        const raw = readFileSync(
          join(out, "shots", `${id}-1024.${format.toLowerCase()}`)
        );
        return sum + Math.min(raw.length, gzipSync(raw, { level: 9 }).length);
      }, 0);
      const reported = new RegExp(
        `([\\d.]+) KB photographs as ${format}, the five at their largest, each fetched apart from the first paint \\(budget ${String(budget)}\\.0 KB\\)`,
        "u"
      ).exec(printed)?.[1];
      expect({ format, reported }).toEqual({
        format,
        reported: (largest / 1024).toFixed(1),
      });
      expect(largest).toBeLessThan(budget * 1024);
    }
    // What a phone takes has a budget of its own: the five at 828 wide, as AVIF. Without it the
    // files every phone fetches could double and nothing would fail.
    const phone = shotIds.reduce((sum, id) => {
      const raw = readFileSync(join(out, "shots", `${id}-828.avif`));
      return sum + Math.min(raw.length, gzipSync(raw, { level: 9 }).length);
    }, 0);
    expect(
      /([\d.]+) KB photographs as AVIF on a phone, the five at 828 wide, each fetched apart from the first paint \(budget 160\.0 KB\)/u.exec(
        printed
      )?.[1]
    ).toBe((phone / 1024).toFixed(1));
    expect(phone).toBeLessThan(160 * 1024);
    // Every photograph is lazy, the first too, so none of them is part of the first paint or holds
    // up the page's load event; a browser fetches the first at once on a computer, where its top
    // shows, and the script brings them all in ahead. The hero's poster and the stand-ins are not
    // lazy (OSS13: the stand-ins are new to this list, on purpose).
    const html = read("index.html");
    const pictures = html.match(/<img\b[^>]*>/gu) ?? [];
    expect(
      pictures
        .filter((tag) => !tag.includes('loading="lazy"'))
        .map(
          (tag) =>
            `${/ src="([^"?]+)/u.exec(tag)?.[1] ?? ""} ${/ loading="(\w+)"/u.exec(tag)?.[1] ?? "unsaid"}`
        )
    ).toEqual([
      "/demo/poster.webp unsaid",
      ...shotIds.map((id) => `/shots/${id}-lq.webp unsaid`),
    ]);
    // Every file the page names is in the build.
    const named = [
      ...new Set(
        Array.from(
          html.matchAll(/\/((?:shots|demo)\/[\w.-]+)\?v=/gu),
          (match) => match[1] ?? ""
        )
      ),
    ];
    expect(named.length).toBe(shotIds.length * 9 + 2);
    expect(named.filter((file) => !existsSync(join(out, file)))).toEqual([]);
  });

  it("brings the photographs in ahead of the scroll a moment after the page starts, strictly one at a time, never when saving data (OSS13)", () => {
    const script = read("site.js");
    // It starts a second after the script does, or at the page's load if that comes first, so a
    // file that stalls before the load event cannot hold the whole chain back.
    expect(script).toContain('addEventListener("load", start');
    expect(script).toMatch(/setTimeout\(start, 1000\)/u);
    // It never gives up on one and starts the next beside it: one in flight at a time.
    expect(script).not.toMatch(/10_000|10000/u);
    expect(script).toContain('.shot picture img[loading="lazy"]');
    expect(script).toContain('photograph.loading = "eager"');
    expect(script).toContain("saveData");
    // The script reads the connection's type as `String(link.effectiveType)`, since the DOM's types
    // do not name it, so the call may follow a closing bracket.
    expect(script).toMatch(/effectiveType\)?\.endsWith\("2g"\)/u);
    // The next starts only when the one before has loaded or failed.
    expect(script).toMatch(
      /addEventListener\("load", move[\s\S]*addEventListener\("error", move/u
    );
  });

  it("names each face by one stamped address, in the style sheet and in every page's preload (OSS13)", () => {
    const css = read("style.css");
    const inCss = all(
      css,
      /url\("(\/fonts\/[\w-]+\.woff2\?v=[0-9a-f]{10})"\)/gu
    );
    expect(inCss.toSorted()).toHaveLength(2);
    for (const file of htmlOutputs) {
      const preloaded = all(
        read(file),
        /href="(\/fonts\/[\w-]+\.woff2\?v=[0-9a-f]{10})"/gu
      );
      // A face a page preloads is named exactly as the style sheet names it, or a browser would
      // fetch it twice; the home page preloads both (the 404 preloads none).
      expect({
        file,
        strangers: preloaded.filter((address) => !inCss.includes(address)),
      }).toEqual({ file, strangers: [] });
      // And none is named without its stamp.
      expect(read(file)).not.toMatch(/\/fonts\/[\w-]+\.woff2"/u);
    }
    expect(
      all(
        read("index.html"),
        /href="(\/fonts\/[\w-]+\.woff2\?v=[0-9a-f]{10})"/gu
      ).toSorted()
    ).toEqual(inCss.toSorted());
    expect(css).not.toMatch(/\/fonts\/[\w-]+\.woff2"/u);
    for (const address of inCss)
      expect(existsSync(join(out, address.split("?")[0] ?? ""))).toBe(true);
  });

  // OSS16: a link to the site shows the site as it is now, its headline beside one of its
  // photographs, and no longer the app's mascot card.
  it("names its own share picture, 1200 by 630, and says in words what it shows (OSS16)", () => {
    const html = read("index.html");
    const address = `${landingSite.siteOrigin}/brand/card.jpg`;
    expect(html).toContain(`<meta property="og:image" content="${address}" />`);
    expect(html).toContain(
      `<meta property="og:image:alt" content="${asBuilt(siteCopy.shareAlt)}" />`
    );
    expect(siteCopy.shareAlt).toMatch(/photograph/u);
    const picture = readFileSync(join(out, "brand/card.jpg"));
    // A JPEG's own size, from its start-of-frame marker: what the page tells a preview is true.
    const size = (() => {
      let at = 2;
      while (at + 9 < picture.length && picture[at] === 0xff) {
        const marker = picture[at + 1] ?? 0;
        if (
          marker >= 0xc0 &&
          marker <= 0xcf &&
          ![0xc4, 0xc8, 0xcc].includes(marker)
        )
          return [picture.readUInt16BE(at + 7), picture.readUInt16BE(at + 5)];
        at += 2 + picture.readUInt16BE(at + 2);
      }
      return [];
    })();
    expect(size).toEqual([1200, 630]);
    expect(html).toContain('<meta property="og:image:width" content="1200" />');
    expect(html).toContain('<meta property="og:image:height" content="630" />');
    expect(picture.length).toBeLessThan(200 * 1024);
    // The app's own card is not shipped with the site any more.
    expect(existsSync(join(out, "brand/share.jpg"))).toBe(false);
  });

  it("writes the same home-screen manifest the web app serves (cold audit copy-public-13)", async () => {
    // `app/manifest.ts` and this build each type the manifest; this holds them to one another.
    const { default: manifest } = await import("@app/manifest");
    expect(JSON.parse(read("manifest.webmanifest"))).toEqual(manifest());
  });

  it("ships no script or style that spells the name, so a rename reaches every file (FCV13)", () => {
    const shipped = filesUnder(out)
      .map((path) => relative(out, path))
      .filter((file) => /\.(?:css|js)$/u.test(file));
    // One style sheet and one script since the growth plan's hero (LND2).
    expect(shipped.toSorted()).toEqual(["site.js", "style.css"]);
    expect(shipped.filter((file) => read(file).includes(name))).toEqual([]);
  });

  it("sends the hardening headers with every response (FCV9)", () => {
    const everything = headerBlocks(read("_headers")).get("/*") ?? [];
    expect(everything).toContain(
      "Permissions-Policy: camera=(), microphone=(), geolocation=()"
    );
    expect(
      everything.find((line) => line.startsWith("Content-Security-Policy: "))
    ).toMatch(/default-src 'none'.*frame-ancestors 'none'/u);
    // No inline script but the JSON-LD data block, and nothing that evaluates text as code.
    for (const file of htmlOutputs)
      for (const tag of read(file).match(/<script[^>]*>/gu) ?? [])
        expect(tag).toMatch(
          /type="application\/ld\+json"|src="\/site\.js\?v=/u
        );
    expect(read("_headers")).not.toMatch(/unsafe-inline|unsafe-eval/u);
  });
});

/** Words as the build writes them: the name filled in, then escaped for HTML. */
const asBuilt = (text: string) =>
  fillName(controlPlane, text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
/** A page's text with its tags gone, so a sentence split by a link still reads whole. */
const plain = (html: string) =>
  html
    .replaceAll(/<[^>]*>/gu, "")
    .replaceAll(/\s+/gu, " ")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
const said = (text: string) =>
  fillName(controlPlane, text).replaceAll(/\s+/gu, " ");
const footLinks = (html: string) =>
  all(
    /<footer class="colophon">([\s\S]*?)<\/footer>/u.exec(html)?.[1] ?? "",
    /<a href="([^"]*)"/gu
  );
/** The text of the first element that opens with `open`, up to its next tag. */
const between = (html: string, open: string) =>
  new RegExp(`${open}([^<]*)<`, "u").exec(html)?.[1] ?? "";
/** The hello address as a link that opens the reader's mail. */
const helloLink = `<a href="mailto:${contacts.hello}">${contacts.hello}</a>`;
/** The header's second link: a mail to the hello address, its subject filled in (OSS7). */
const enterpriseMail = `mailto:${contacts.hello}?subject=UltraAgent%20for%20enterprise`;

// The founder chose option 1 on 2026-11-20 (the UI round's ruling R9): an agent for your work that
// also does the everyday. Since 2026-12-16 the code is public and the one action is "Get the code",
// to the repository (the founder: "no longer waitlist or anything, just like the open source landing
// pages are"). The page was the hero alone for an evening (OSS7), and since OSS8 tells a short
// story under it (the founder, the same day: "think complex business usecase ... good scroll
// animation"). Each moment is a tool that runs, held by the trust guard's `capabilities` fact.
describe("the work-first words (SITE-1, ruling R9; the growth plan's hero, LND1; the code, 2026-12-16)", () => {
  it("leads with an outcome for work, then one plain sentence, and has Get the code as the one action", () => {
    const html = read("index.html");
    // The headline is the outcome, never the brand name (LND1); the name is in the mark and title.
    expect(between(html, '<h1 class="headline">')).toBe(
      "Text it your work. Consider it done."
    );
    expect(html.match(/<h1\b/gu)).toHaveLength(1);
    // What it is and three jobs it does at work, then how people get it, in plain words (lesson
    // L1, LND20, OSS7). It names no chat app: the product is not one app's (the founder,
    // 2026-12-01).
    expect(between(html, '<p class="lede">')).toBe(
      "An AI agent that sorts your inbox, finds time on your calendar and writes your documents. You run it yourself: the code is public, and free for personal use."
    );
    const hero =
      /<section class="hero">[\s\S]*?<\/section>/u.exec(html)?.[0] ?? "";
    expect(plain(hero)).not.toMatch(/telegram|imessage|whatsapp/iu);
    // One pill in the hero, the action, a plain link to the repository.
    expect(hero.match(/class="act"/gu)).toHaveLength(1);
    expect(/class="act"[^>]*>\s*<span>([^<]*)<\/span/u.exec(hero)?.[1]).toBe(
      "Get the code"
    );
    expect(hero).toMatch(
      /<a\s+class="act"\s+href="https:\/\/github\.com\/YashSharmaa\/ultraagent"\s+aria-describedby="start-note"\s*>/u
    );
    expect(hero).not.toMatch(/aria-haspopup|aria-controls|data-join|#join/u);
  });

  it("says three plain facts under the action, a line of their own (OSS7)", () => {
    const html = read("index.html");
    const facts = /<ul class="facts">([\s\S]*?)<\/ul>/u.exec(html)?.[1] ?? "";
    expect(all(facts, /<li>([^<]*)<\/li>/gu)).toEqual([
      "Runs on your server",
      "Your keys, your data",
      "Free for personal use",
    ]);
    expect(html.indexOf('<ul class="facts">')).toBeGreaterThan(
      html.indexOf('class="act"')
    );
    expect(html.indexOf('<ul class="facts">')).toBeLessThan(
      html.indexOf("<figure")
    );
    expect(html).not.toMatch(/class="(?:assure|seats|google-use|licence)"/u);
  });

  // The hero's visual is the product at work (LND2, lessons L2 and L4; OSS8): one example chat,
  // said to be made up, its every part in the page from the start so a still frame tells the whole
  // story: photos and a voice note in, a deck and a short video out.
  it("shows one example chat as the hero's visual, labelled made up, with the mark as its face", () => {
    const html = read("index.html");
    const demo =
      /<figure\s+class="demo"[\s\S]*?<\/figure>/u.exec(html)?.[0] ?? "";
    const { demo: words } = siteCopy;
    for (const line of [
      words.ask,
      ...words.attached,
      words.onIt,
      ...words.steps,
      words.reply,
      words.deck.title,
      ...words.deck.lines,
      words.video.madeWithAi,
      ...words.video.captions,
      words.note,
    ])
      expect(plain(demo)).toContain(plain(asBuilt(line)));
    expect(demo).toContain(`<figcaption id="demo-note">${asBuilt(words.note)}`);
    // The chat's face is the mark, drawn flat in ink (OSS7).
    expect(demo).toMatch(
      /<span class="face" aria-hidden="true"><svg viewBox="0 0 32 32"/u
    );
    // Its one picture is the made video's poster, with words for a reader that cannot see it and
    // its size said, so nothing moves when it arrives.
    expect(demo.match(/<img\b/gu)).toHaveLength(1);
    expect(demo).toMatch(
      /<img\s+src="\/demo\/poster\.webp\?v=[0-9a-f]{10}"\s+alt="[^"]+"\s+width="200"\s+height="356"/u
    );
    // Since OSS13 a browser that reads AVIF takes the poster in it, and any other the WebP.
    expect(demo).toMatch(
      /<picture\s*><source\s+type="image\/avif"\s+srcset="\/demo\/poster\.avif\?v=[0-9a-f]{10}"\s*\/>\s*<img\b/u
    );
    expect(demo.match(/<picture\b/gu)).toHaveLength(1);
    // What only passes through the story (the dots, the steps) is hidden from a screen reader, and
    // from the still.
    expect(demo.match(/class="msg passing"/gu)).toHaveLength(2);
    expect(
      (demo.match(/<li\s+class="msg passing"[^>]*>/gu) ?? []).every((tag) =>
        tag.includes('aria-hidden="true"')
      )
    ).toBe(true);
    // No plush art, canvas, WebGL, video or carousel anywhere on the page.
    expect(html).not.toMatch(
      /<canvas|<video|still-[sl]\.webp|data-plush|carousel/u
    );
    // The moments stay in the copy for the README and the sign-up page, off this page.
    expect(siteCopy.moments).toHaveLength(6);
    expect(plain(html)).not.toMatch(
      /trip photos|Goa|sneakers|about the flat/iu
    );
  });

  it("plays the chat only with a script, never under reduced motion, and pauses it off screen", () => {
    const html = read("index.html");
    const css = read("style.css");
    const script = read("site.js");
    // The story runs only on `.live`, which the script sets; without it the last frame stands,
    // and what only passes through is not in it.
    expect(css).toMatch(
      /\.demo\.live \.msg:not\(\.in\) \{\s*grid-template-rows: 0fr;/u
    );
    expect(css).toMatch(
      /\.demo:not\(\.live\) \.passing \{\s*display: none;\s*\}/u
    );
    expect(script).toContain("IntersectionObserver");
    expect(script).toContain("prefers-reduced-motion: reduce");
    expect(script).toContain("visibilitychange");
    // One story, at a readable pace: eighteen seconds a turn, never a carousel of slides. Its
    // parts arrive in the order they are written, each at its own moment inside the turn.
    expect(html).toMatch(/data-turn="18000"/u);
    const demo =
      /<figure\s+class="demo"[\s\S]*?<\/figure>/u.exec(html)?.[0] ?? "";
    const moments = all(demo, /data-at="(\d+)"/gu).map(Number);
    expect(moments.length).toBeGreaterThan(6);
    expect(moments).toEqual(moments.toSorted((a, b) => a - b));
    expect(Math.max(...moments)).toBeLessThan(18_000);
  });

  // OSS8 (the founder, 2026-12-16): under the hero, four chapters, each a heading and one plain
  // paragraph with its photographs, then the closing, the note on what the photographs are, and
  // the one line at the foot.
  it("tells the story under the hero: four chapters with their photographs, the closing, and the line at the foot (OSS8)", () => {
    const html = read("index.html");
    expect(html.match(/<h1\b/gu)).toHaveLength(1);
    const body =
      /<div class="page">([\s\S]*)<\/div>\s*<a class="dock"/u.exec(html)?.[1] ??
      "";
    expect(all(body, /<(header|main|footer|section|aside)\b/gu)).toEqual([
      "header",
      "main",
      "section",
      ...siteCopy.story.chapters.map(() => "section"),
      "section",
      "section",
      "footer",
    ]);
    // Each chapter: its heading, its paragraph, and a photograph for each of its shots, with
    // words for a reader that cannot see it, its size said, four widths in two formats over a
    // stand-in, and fetched lazily but for the page's first (OSS13).
    const chapters =
      html.match(/<section class="chapter"[\s\S]*?<\/section>/gu) ?? [];
    expect(chapters).toHaveLength(siteCopy.story.chapters.length);
    for (const [index, chapter] of siteCopy.story.chapters.entries()) {
      const built = chapters[index] ?? "";
      expect(between(built, `<h2 id="chapter-${chapter.id}">`)).toBe(
        asBuilt(chapter.title)
      );
      expect(plain(built)).toContain(plain(asBuilt(chapter.body)));
      expect(all(built, /<figure class="shot" data-shot="([^"]+)"/gu)).toEqual(
        chapter.shots.map((shot) => shot.id)
      );
      for (const shot of chapter.shots) {
        // Since OSS13: four widths (were 640 and 1024) in AVIF and WebP (was WebP alone), the
        // hint 70vw on a phone (was 100vw) and, from a tablet up, the column as the style sheet
        // sizes it, less on a short screen (was 34rem from 56rem), and a blurred stand-in under
        // each. Every photograph is still lazy. Changed on purpose, so these replace the older
        // expectations.
        const figure =
          new RegExp(
            `<figure class="shot" data-shot="${shot.id}">[\\s\\S]*?</figure>`,
            "u"
          ).exec(built)?.[0] ?? "";
        const stamped = (file: string) =>
          `/shots/${shot.id}-${file}\\?v=[0-9a-f]{10}`;
        const srcset = (format: string) =>
          pictureWidths
            .map(
              (width) =>
                `${stamped(`${String(width)}\\.${format}`)} ${String(width)}w`
            )
            .join(", ");
        const loading = "lazy";
        expect(figure).toMatch(
          new RegExp(
            [
              '^<figure class="shot" data-shot="[^"]+"><div class="frame">',
              `<img class="lq" src="${stamped("lq\\.webp")}" alt="" aria-hidden="true" width="24" height="32" decoding="async" />`,
              `<picture><source type="image/avif" srcset="${srcset("avif")}" sizes="${escapeRegExp(pictureSizes)}" />`,
              `<img src="${stamped("1024\\.webp")}" srcset="${srcset("webp")}" sizes="${escapeRegExp(pictureSizes)}" width="1024" height="1365" alt="${escapeRegExp(asBuilt(shot.alt))}" loading="${loading}" decoding="async" /></picture>`,
              `</div><figcaption>${escapeRegExp(asBuilt(shot.caption))}</figcaption></figure>$`,
            ].join(""),
            "u"
          )
        );
        for (const file of [
          ...pictureWidths.flatMap((width) =>
            ["avif", "webp"].map((format) => `${String(width)}.${format}`)
          ),
          "lq.webp",
        ])
          expect({
            file,
            built: existsSync(join(out, "shots", `${shot.id}-${file}`)),
          }).toEqual({ file, built: true });
      }
      // A chapter with two photographs names each; one with a single photograph has no list.
      expect(all(built, /<li data-point="([^"]+)"/gu)).toEqual(
        chapter.shots.length > 1 ? chapter.shots.map((shot) => shot.id) : []
      );
    }
    expect(html.match(/width="1024" height="1365"/gu)).toHaveLength(
      siteCopy.story.chapters.reduce(
        (count, chapter) => count + chapter.shots.length,
        0
      )
    );
    // What it is, in plain words, for a person, a search engine or an assistant (OSS12): the one
    // paragraph that defines it by name, then each question with its answer.
    const what =
      /<section class="what"[\s\S]*?<\/section>/u.exec(html)?.[0] ?? "";
    expect(between(what, '<h2 id="what-title">')).toBe(
      asBuilt(siteCopy.whatItIs.title)
    );
    expect(plain(what)).toContain(plain(asBuilt(siteCopy.whatItIs.body)));
    expect(siteCopy.whatItIs.body).toMatch(
      /^\{\{name\}\} is an AI agent for your work/u
    );
    expect(all(what, /<dt>([^<]*)<\/dt>/gu)).toEqual(
      siteCopy.whatItIs.questions.map(({ question }) => asBuilt(question))
    );
    for (const { answer } of siteCopy.whatItIs.questions)
      expect(plain(what)).toContain(plain(asBuilt(answer)));
    expect(what).toContain(helloLink);
    expect(html.indexOf('<section class="what"')).toBeGreaterThan(
      html.lastIndexOf('<section class="chapter"')
    );
    expect(html.indexOf('<section class="what"')).toBeLessThan(
      html.indexOf('<section class="close"')
    );
    // The closing: its heading, its words, the action again, and the hello address as a link.
    const close =
      /<section class="close"[\s\S]*?<\/section>/u.exec(html)?.[0] ?? "";
    expect(between(close, '<h2 id="close-title">')).toBe(
      asBuilt(siteCopy.close.title)
    );
    expect(plain(close)).toContain(plain(asBuilt(siteCopy.close.body)));
    expect(close).toMatch(
      /<a class="act" href="https:\/\/github\.com\/YashSharmaa\/ultraagent"\s*><span>Get the code<\/span>/u
    );
    expect(close).toContain(helloLink);
    // What the photographs are, said once, in plain words, after the story.
    expect(html).toContain(
      `<p class="pictures">${asBuilt(siteCopy.story.picturesNote)}</p>`
    );
    expect(siteCopy.story.picturesNote).toMatch(/made with AI/u);
    expect(siteCopy.story.picturesNote).toMatch(/made up/u);
    // The action once more, for the foot of the screen, after the page: a plain link.
    expect(html).toMatch(
      /<a class="dock" href="https:\/\/github\.com\/YashSharmaa\/ultraagent" data-dock\s*><span>Get the code<\/span>/u
    );
    expect(html).not.toMatch(
      /class="(?:outputs|promises|made-list|foot|glow|seats)"/u
    );
    // The colophon: who made it, by name alone, then the licence and Privacy.
    const colophon =
      /<footer class="colophon">([\s\S]*?)<\/footer>/u.exec(html)?.[1] ?? "";
    expect(all(colophon, />([^<]+)</gu)).toEqual([
      "Made by Yash Sharma and Dhruv Oberoi",
      "Licence",
      "Privacy",
    ]);
    expect(colophon).not.toMatch(/<img\b/u);
    // No quotes, numbers of people or logos: there are none on file.
    expect(plain(html)).not.toMatch(
      /testimonial|\d+\s*(?:users|customers|teams)\b/iu
    );
  });

  it("says how each photograph was made, beside it in the source", () => {
    const provenance = z
      .object({
        made: z.string(),
        how: z.string(),
        model: z.string(),
        size: z.string(),
        pictures: z.record(z.string(), z.string()),
      })
      .parse(
        JSON.parse(readFileSync("site/src/shots/provenance.json", "utf8"))
      );
    expect(provenance.how).toMatch(/made up/u);
    // The sizes the build names, and the two formats (OSS13).
    for (const named of [...pictureWidths.map(String), "AVIF", "WebP"])
      expect(provenance.size).toContain(named);
    expect(Object.keys(provenance.pictures).toSorted()).toEqual(
      [
        ...siteCopy.story.chapters.flatMap((chapter) =>
          chapter.shots.map((shot) => shot.id)
        ),
        "demo/poster",
      ].toSorted()
    );
    // The record stays in the source: the built site carries the pictures alone.
    expect(existsSync(join(out, "shots", "provenance.json"))).toBe(false);
  });

  it("calls it an agent for your work, never a personal one, wherever the site says what it is", () => {
    expect(
      [...htmlOutputs, "llms.txt", "manifest.webmanifest"].filter((file) =>
        /personal (?:AI )?agent/iu.test(read(file))
      )
    ).toEqual([]);
    expect(read("llms.txt")).toMatch(/^> .*an AI agent for your work/mu);
    const description =
      /<meta name="description" content="([^"]*)"/u.exec(
        read("index.html")
      )?.[1] ?? "";
    expect(description).toContain("an AI agent for your work");
    expect(description).toContain("everyday");
  });

  // The promise is two sentences now: unbalanced, it left "It" alone at a line's end at 1440 and
  // broke "from one / chat" at 390; a card's reply ended on "invite?" alone (UIS5, the captures).
  it("balances the two-sentence promise, and lets no card end on one word alone", () => {
    const css = read("style.css");
    const rule = (selector: string) =>
      new RegExp(
        `(?:^|\\n|\\})\\s*${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`,
        "u"
      ).exec(css)?.[1] ?? "";
    expect(rule(".headline")).toMatch(/text-wrap:\s*balance/u);
    expect(rule(".lede")).toMatch(/text-wrap:\s*pretty/u);
    expect(rule(".say")).toMatch(/text-wrap:\s*pretty/u);
  });

  it("dates the pages whose words changed on the day they changed, in the sitemap too", () => {
    const sitemap = read("sitemap.xml");
    // Every page's words changed on 2026-12-16, when the code went public.
    for (const [path, day] of [
      ["/", "2026-12-16"],
      ["/privacy", "2026-12-16"],
    ] as const) {
      const page = landingSite.sitePages.find((each) => each.path === path);
      expect({ path, updated: page?.updated }).toEqual({
        path,
        updated: day,
      });
      expect(sitemap).toContain(
        `<loc>${new URL(path, landingSite.siteOrigin).href}</loc><lastmod>${day}</lastmod>`
      );
    }
    // The policies the app's own pages render keep their own days, which the site no longer prints.
    expect(landingSite.pages).toEqual([
      { path: "/privacy", file: "privacy.html", updated: "2026-12-11" },
      { path: "/terms", file: "terms.html", updated: "2026-11-29" },
    ]);
  });

  it("describes the product the same way in PRODUCT.md and DESIGN.md, so the next design round keeps it", () => {
    const described = ["PRODUCT.md", "DESIGN.md"].map((file) => {
      const text = readFileSync(file, "utf8");
      return {
        file,
        personal: /personal (?:AI )?agent/iu.test(text),
        work: /agent for (?:your|people's) work/iu.test(text),
        everyday: /everyday/iu.test(text),
      };
    });
    expect(described).toEqual([
      { file: "PRODUCT.md", personal: false, work: true, everyday: true },
      { file: "DESIGN.md", personal: false, work: true, everyday: true },
    ]);
  });
});

// The code is public and the hosted beta is gone (2026-12-16): the site's own pages are Home, About,
// Questions and a short privacy notice; Trust and Terms are no longer built (the licence is the
// terms now), and every page leads to the code.
describe("the site's own pages, since the code went public", () => {
  it("builds Home and Privacy alone: no About, Questions, Trust or Terms page (OSS7)", () => {
    expect(landingSite.sitePages.map((page) => page.path)).toEqual([
      "/",
      "/privacy",
    ]);
    for (const file of [
      "about.html",
      "questions.html",
      "trust.html",
      "terms.html",
    ])
      expect({ file, built: existsSync(join(out, file)) }).toEqual({
        file,
        built: false,
      });
    expect(read("sitemap.xml")).not.toMatch(
      /\/trust|\/terms|\/about|\/questions/u
    );
    expect(read("llms.txt")).not.toMatch(
      /\/trust|\/terms|\/about|\/questions/u
    );
  });

  // Trust and Terms were public for weeks (mail, a consent screen and listings link to them), so
  // each old address goes on to Privacy with a 302, by Cloudflare Pages' `_redirects`, and nothing
  // else goes anywhere (2026-12-16).
  it("sends the old Trust and Terms addresses on to Privacy, and About and Questions home, on the site itself, and nothing else", () => {
    expect(
      filesUnder(out)
        .map((path) => relative(out, path))
        .includes("_redirects")
    ).toBe(true);
    const lines = read("_redirects").trimEnd().split("\n");
    expect(lines).toEqual([
      "/terms /privacy 302",
      "/terms/ /privacy 302",
      "/terms.html /privacy 302",
      "/trust /privacy 302",
      "/trust/ /privacy 302",
      "/trust.html /privacy 302",
      "/about / 302",
      "/about/ / 302",
      "/about.html / 302",
      "/questions / 302",
      "/questions/ / 302",
      "/questions.html / 302",
    ]);
    // Every target is a path on this site, never another origin.
    for (const line of lines) {
      const [, target = ""] = line.split(" ");
      expect({ line, own: /^\/[a-z]*$/u.test(target) }).toEqual({
        line,
        own: true,
      });
      expect(
        existsSync(
          join(out, target === "/" ? "index.html" : `${target.slice(1)}.html`)
        )
      ).toBe(true);
    }
    // In the build's own list of what it wrote; SEO12 holds it off the first paint.
    expect(printed).toMatch(/ {2}_redirects\n/u);
  });

  it("writes Privacy as a short notice: no hosted service, the beta's data deleted on 16 December 2026, nothing collected here", () => {
    const html = read("privacy.html");
    const text = plain(html);
    expect(html).toContain(`<title>${asBuilt(siteCopy.pages.privacy.title)}`);
    expect(html).toContain("<h1>Privacy</h1>");
    expect(html).toContain('<time datetime="2026-12-16">');
    expect(text).toContain("Updated 16 December 2026");
    for (const section of siteCopy.pages.privacy.sections) {
      expect(html).toContain(`<h2>${asBuilt(section.heading)}</h2>`);
      for (const line of section.body) expect(text).toContain(said(line));
    }
    expect(text).toContain(
      "There is no hosted UltraAgent service. The beta's server was shut down on 16 December 2026. Its database and every backup of it have been deleted, with every name and email left on our list."
    );
    expect(text).toContain(
      "This site has no form, sets no cookie and loads nothing from anywhere else, so it collects nothing about you."
    );
    expect(text).toContain("you are its operator");
    expect(html).toContain(helloLink);
    // A short notice, not the policy it replaced (about 9,000 words).
    expect(text.split(" ").length).toBeLessThan(300);
  });

  it("puts GitHub and Contact us for enterprise at the top right of every page, GitHub's mark drawn inline, and nothing else (OSS7)", () => {
    for (const file of htmlOutputs) {
      const header =
        /<header class="top">[\s\S]*?<\/header>/u.exec(read(file))?.[0] ?? "";
      const code = /<a class="code" href="([^"]*)"\s*>([\s\S]*?)<\/a\s*>/u.exec(
        header
      );
      expect({ file, href: code?.[1] }).toEqual({
        file,
        href: "https://github.com/YashSharmaa/ultraagent",
      });
      // The word, after the mark, which is a drawing a screen reader skips.
      expect(code?.[2]).toMatch(
        /^<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6\.766 11\.328c[^"]*"\/><\/svg><span>GitHub<\/span>$/u
      );
      // A plain link: no star count, no badge.
      expect(plain(code?.[2] ?? "")).toBe("GitHub");
      // The second: a mail to the hello address about enterprise, its subject filled in, in its
      // long form and its phone form, each shown alone.
      const talk = /<a class="talk" href="([^"]*)">([\s\S]*?)<\/a>/u.exec(
        header
      );
      expect({ file, href: talk?.[1] }).toEqual({ file, href: enterpriseMail });
      expect(talk?.[2]).toBe(
        '<span class="long">Contact us for enterprise</span><span class="short">Enterprise</span>'
      );
      expect(header).not.toMatch(/href="\/about"|class="about"/u);
    }
  });

  it("links the licence and Privacy from every page's one line at the foot, and nothing on the app's old address anywhere", () => {
    for (const file of htmlOutputs)
      expect({ file, links: footLinks(read(file)) }).toEqual({
        file,
        links: [
          "https://github.com/YashSharmaa/ultraagent/blob/main/LICENSE",
          "/privacy",
        ],
      });
    // The beta's app address, which the site names nowhere since 2026-12-16.
    const appHost = "app.ultraagenthq.com";
    expect(
      filesUnder(out)
        .map((path) => relative(out, path))
        .filter((file) =>
          /\.(?:html|css|js|txt|xml|webmanifest)$|^_headers$/u.test(file)
        )
        .filter((file) => read(file).includes(appHost))
    ).toEqual([]);
  });

  it("names no company and no entity anywhere it is public, and nothing waits on one (cold 1)", () => {
    const published = [
      ...htmlOutputs,
      "llms.txt",
      "sitemap.xml",
      "robots.txt",
      "_headers",
    ];
    expect(
      published
        .map((file) => ({ file, found: entityWords(read(file)) }))
        .filter(({ found }) => found.length > 0)
    ).toEqual([]);
    expect(
      [...htmlOutputs, "llms.txt"].filter((file) =>
        /counsel|final legal text/iu.test(read(file))
      )
    ).toEqual([]);
  });

  it("gives the hello address as a link wherever a page names it", () => {
    expect(contacts.hello).toBe("hello@ultraagenthq.com");
    const html = read("privacy.html");
    expect(html).toContain(helloLink);
    // Never as bare text beside the link: elsewhere it is only the header's mail link.
    expect(
      html
        .replaceAll(helloLink, "")
        .replaceAll(`href="${enterpriseMail}"`, "")
        .includes(contacts.hello)
    ).toBe(false);
  });

  it("paints the browser's bars with the site's own ground, as its style sheet sets it (OSS7)", () => {
    const ground = /--ground:\s*(#[0-9a-f]{6});/u.exec(read("style.css"))?.[1];
    expect(ground).toBe("#f6f6f6");
    for (const file of htmlOutputs)
      expect(read(file)).toContain(
        `<meta name="theme-color" content="${ground ?? ""}" />`
      );
  });
});

// Since 2026-12-16 there is no waitlist and no hosted service: the site holds no form or dialog,
// sends nothing anywhere and stores nothing, and its policy says so to the browser too.
describe("a site that sends nothing (2026-12-16)", () => {
  it("lets the page connect and post nowhere: its own files alone, and no form at all", () => {
    const everything = headerBlocks(read("_headers")).get("/*") ?? [];
    const policy =
      everything
        .find((line) => line.startsWith("Content-Security-Policy: "))
        ?.slice("Content-Security-Policy: ".length)
        .split("; ") ?? [];
    expect(policy).toEqual([
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self'",
      "font-src 'self'",
      "manifest-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ]);
    // Every page carries the same list in its meta tag, without frame-ancestors.
    for (const file of htmlOutputs)
      expect(metaCspOf(read(file))).toBe(policy.slice(0, -1).join("; "));
    // No inline style or script.
    for (const file of htmlOutputs)
      expect(read(file)).not.toMatch(/\sstyle="|\son[a-z]+="/u);
  });

  it("holds no form, field, button or dialog on any page", () => {
    for (const file of htmlOutputs)
      expect({
        file,
        found: read(file).match(
          /<(?:form|input|button|dialog|textarea|select)\b/gu
        ),
      }).toEqual({ file, found: null });
  });

  it("ships a script that only plays the example chat and follows the scroll: it sends nothing and stores nothing", () => {
    const script = read("site.js");
    expect(script).not.toMatch(
      /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|document\.cookie|localStorage|sessionStorage|indexedDB|\.submit\(/u
    );
    expect(read("_headers")).not.toMatch(/Set-Cookie/iu);
  });

  it("says waitlist, invite, tester, open source and start a chat nowhere a person or an agent reads", () => {
    const texts = filesUnder(out)
      .map((path) => relative(out, path))
      .filter((file) =>
        /\.(?:html|css|js|txt|xml|webmanifest)$|^_headers$/u.test(file)
      );
    expect(texts.length).toBeGreaterThan(10);
    expect(
      texts.flatMap((file) =>
        (
          plain(read(file)).match(
            /waitlist|wait list|invit\w*|tester\w*|open[ -]source|start a chat/giu
          ) ?? []
        ).map((word) => `${file}: ${word}`)
      )
    ).toEqual([]);
  });
});
