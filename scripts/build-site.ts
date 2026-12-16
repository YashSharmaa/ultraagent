/**
 * `pnpm site:build`: the landing page, `site/src` built into `site/dist` as plain files (face round,
 * decisions FCW9 to FCW12 and FCW27). The product's name comes from `product.name`, the words from
 * `siteCopy` and the app's addresses from `landingSite`, so nothing on the page is typed twice.
 * Since the growth plan's landing page (LND1 to LND9) the hero's visual is the product at work, a
 * short chat drawn in HTML and CSS from the copy's made-up example, and the plush is the mascot,
 * small: its stills come from `pnpm site:render`, and the page ships no WebGL. One budget,
 * compressed, and the build fails over it: the first paint is the whole page (the page, its style,
 * its script, its fonts and the mascot's face), held to 200 KB (it was 2.5 MB while the turn was
 * 96 frames; cold audit 345; 101 KB with the live plush before LND2), the same on a phone and a
 * computer. The icons, the web
 * manifest and the share picture come from `pnpm brand:render`'s kit (FCS41 to FCS44); a browser
 * fetches them apart from the page's paint, so they do not count toward it. The manifest's fields
 * are `app/manifest.ts`'s, and `tests/site/build.test.ts` holds the two equal. Since 2026-12-16 the
 * code is public and the hosted beta is gone: the action and the header lead to the repository
 * (`landingSite.repository`), the foot to its licence, Privacy is a short notice of its own
 * (`siteCopy.pages.privacy`), and the site holds no form, sends nothing and links to nothing on the
 * app's old address. Trust and Terms are no longer built. Since OSS8 the page tells a short story
 * below the hero: four chapters from `siteCopy.story`, each with its photographs (`site/src/shots`,
 * illustrations made with the image model the product uses; `provenance.json` there says how), then
 * the closing. A photograph is fetched apart from the first paint (as the reader nears it, or once
 * the page has loaded), so the photographs have budgets of their own, one per format (OSS13); the
 * first paint counts the hero's poster and each photograph's small stand-in.
 *
 *   pnpm site:build                     build into site/dist
 *   pnpm site:build --out <folder>      build somewhere else (a preview)
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import controlPlane from "../config/control-plane.ts";
import { siteCopy } from "../config/copy.ts";
import { contacts } from "../config/public-pages.ts";
import { landingSite } from "../config/settings.ts";
import { worldColours } from "../core/brand/page.ts";
import { fillName } from "../core/turn/entry.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = join(root, "site/src");
const { values } = parseArgs({
  options: { out: { type: "string", default: join(root, "site/dist") } },
});
const out = values.out;
const firstPaintBudget = 200 * 1024;
// The photographs of the story, apart from the first paint, in each format the most one reader can
// fetch: the five at their largest width (OSS13). A browser takes one format and one width each.
// Each is what the five weighed when set (175.5 KB as AVIF, 387.6 KB as WebP), rounded up to the
// next 10 KB, plus 20 KB.
const photographsAvifBudget = 200 * 1024;
const photographsWebpBudget = 410 * 1024;
// What a phone takes: the five at 828 wide, as AVIF (135.6 KB when set, by the same rule).
const photographsPhoneBudget = 160 * 1024;
/**
 * The site's own ground, as `site/src/style.css` sets `--ground` (OSS7): the colour a browser
 * paints its bars with. `tests/site/build.test.ts` holds the two equal.
 */
const ground = "#f6f6f6";

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function words(text: string) {
  return escaped(fillName(controlPlane, text));
}

// A contact address in a sentence, as a link that opens the reader's mail (PP).
const inlineLinks = Object.values(contacts).map((mailbox): [string, string] => [
  escaped(mailbox),
  `<a href="mailto:${escaped(mailbox)}">${escaped(mailbox)}</a>`,
]);
/** Words as the page shows them, each contact address in them a link. */
function linkedWords(text: string) {
  return inlineLinks.reduce(
    (html, [said, link]) => html.replaceAll(said, link),
    words(text)
  );
}

const name = controlPlane.product.name;
// A camel-case name splits at its capital, as the lockup sets it (FCW30); a one-word name is one.
const parts = name.match(/[A-Z][^A-Z]*|[^A-Z]+/gu) ?? [name];

// The name beside the mark, in the lockup's capitals with its halves a little apart (FCF12). The
// link carries the name for a screen reader; this is for the eye.
const wordmark = parts
  .map((part) => `<span class="name-half">${escaped(part)}</span>`)
  .join("");

// The mark, inline so it takes the ink colour, from the master drawing every icon is made from.
const markFile = readFileSync(join(root, "public/brand/mark.svg"), "utf8");
const markPath = /<path d="([^"]+)"/u.exec(markFile)?.[1];
const markDot = /<circle (cx="[\d.]+" cy="[\d.]+" r="[\d.]+")/u.exec(
  markFile
)?.[1];
if (!markPath || !markDot)
  throw new Error("public/brand/mark.svg: no path or circle");
const markSvg = `<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><path d="${markPath}"/><circle ${markDot}/></svg>`;

// The hero's example chat (LND2, OSS8): photos and a voice note in, the work as three steps that
// tick, then a deck and a short video. Each part carries the moment of the turn it arrives at
// (`data-at`, in milliseconds), which the page's script reads; without the script every part
// stands as the last frame.
const { demo } = siteCopy;
const demoAttached = demo.attached
  .map((item) => `<span class="chip">${words(item)}</span>`)
  .join("");
const stepMoments = [4300, 6100, 8200];
const demoSteps = demo.steps
  .map(
    (step, index) =>
      `<li data-at="${String(stepMoments[index] ?? 8200)}" data-as="done">${words(step)}</li>`
  )
  .join("");
const demoDeckLines = demo.deck.lines
  .map((line) => `<li>${words(line)}</li>`)
  .join("");
const demoCaptions = demo.video.captions
  .map((line) => `<i>${words(line)}</i>`)
  .join("");
const playSvg =
  '<svg viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M3 1.5v9l7.5-4.5z"/></svg>';

// The photographs (OSS8, OSS13): each three by four, in four widths and two formats, named
// `<shot>-<width>.avif` and `<shot>-<width>.webp`, with a stand-in of 24 by 32, `<shot>-lq.webp`,
// shown blurred in the frame until the photograph arrives. A browser that reads AVIF takes it, the
// lighter of the two; any other takes the WebP. Their addresses carry a stamp of every picture's
// bytes, so a changed picture is seen at once and an unchanged one stays cached.
const pictureFolder = join(source, "shots");
const posterFiles = ["demo/poster.avif", "demo/poster.webp"];
const pictureFiles = readdirSync(pictureFolder)
  .filter((file) => file.endsWith(".avif") || file.endsWith(".webp"))
  .toSorted();
const pictureWidths = [480, 640, 828, 1024];
const pictureFormats = ["avif", "webp"] as const;
const largest = Math.max(...pictureWidths);
const shotIds = siteCopy.story.chapters.flatMap((chapter) =>
  chapter.shots.map((shot) => shot.id)
);
// Every file the page names, there before anything is written; a missing one stops the build and
// is named.
const missingPictures = [
  ...shotIds.flatMap((id) => [
    ...pictureFormats.flatMap((format) =>
      pictureWidths.map((width) => `shots/${id}-${String(width)}.${format}`)
    ),
    `shots/${id}-lq.webp`,
  ]),
  ...posterFiles,
].filter((file) => !existsSync(join(source, file)));
if (missingPictures.length > 0)
  throw new Error(
    `site/src: the page names pictures that are not there: ${missingPictures.join(", ")}`
  );
const pictureStampHash = createHash("sha256");
// A turn of the stamp that is not the pictures' bytes: "2" since OSS15, so every address named
// while stamped files were kept for a year changed once, and no browser is left holding a file it
// was sent during a deployment's roll-out.
pictureStampHash.update("2");
for (const picture of [
  ...pictureFiles.map((file) => `shots/${file}`),
  ...posterFiles,
]) {
  pictureStampHash.update(picture);
  pictureStampHash.update(readFileSync(join(source, picture)));
}
const pictureStamp = pictureStampHash.digest("hex").slice(0, 10);
const pictureUrl = (path: string) => `${path}?v=${pictureStamp}`;
// From a tablet up a photograph is its column: 34rem at most, and less on a short screen, where
// the style sheet keeps it no taller than the screen has room for (`--shot`), so the hint follows
// the height the same way. On a phone it is nearly the screen's width, but the hint says 70vw on
// purpose: a phone up to about 390 wide with three device pixels to a CSS pixel then takes the
// 828 file and not the 1024, and two device pixels to one are all a photograph needs.
const pictureSizes =
  "(min-width: 48rem) and (max-height: 34rem) 18rem, (min-width: 48rem) and (max-height: 55.5rem) calc((100vh - 10rem) * 0.75), (min-width: 48rem) 34rem, 70vw";
// Every photograph is lazy in the markup, the first too: a browser fetches one as the reader
// nears it, which for the first is at once on a computer, where its top shows on the first
// screen, and none of them holds up the page's load event. The page's script brings them all in
// ahead of the scroll.

function photograph(shot: { id: string; alt: string; caption: string }) {
  const srcset = (format: string) =>
    pictureWidths
      .map(
        (width) =>
          `${pictureUrl(`/shots/${shot.id}-${String(width)}.${format}`)} ${String(width)}w`
      )
      .join(", ");
  return [
    `<figure class="shot" data-shot="${shot.id}">`,
    '<div class="frame">',
    `<img class="lq" src="${pictureUrl(`/shots/${shot.id}-lq.webp`)}" alt="" aria-hidden="true" width="24" height="32" decoding="async" />`,
    `<picture><source type="image/avif" srcset="${srcset("avif")}" sizes="${pictureSizes}" />`,
    `<img src="${pictureUrl(`/shots/${shot.id}-${String(largest)}.webp`)}" srcset="${srcset("webp")}" sizes="${pictureSizes}" width="${String(largest)}" height="${String(Math.round((largest * 4) / 3))}" alt="${words(shot.alt)}" loading="lazy" decoding="async" /></picture>`,
    "</div>",
    `<figcaption>${words(shot.caption)}</figcaption>`,
    "</figure>",
  ].join("");
}

// The story below the hero: a chapter is a heading and one paragraph that stay put on a computer
// while its photographs pass; where it has more than one, a short list names each, and the script
// marks the one on screen.
const story = siteCopy.story.chapters
  .map((chapter) => {
    const points =
      chapter.shots.length > 1
        ? `<ul class="points">${chapter.shots
            .map((shot) =>
              "point" in shot
                ? `<li data-point="${shot.id}">${words(shot.point)}</li>`
                : ""
            )
            .join("")}</ul>`
        : "";
    return [
      `<section class="chapter" data-chapter aria-labelledby="chapter-${chapter.id}">`,
      '<div class="telling">',
      `<h2 id="chapter-${chapter.id}">${words(chapter.title)}</h2>`,
      `<p>${words(chapter.body)}</p>`,
      points,
      "</div>",
      `<div class="shots">${chapter.shots.map((shot) => photograph(shot)).join("")}</div>`,
      "</section>",
    ].join("");
  })
  .join("\n");

// What it is, in plain words (OSS12): one defining paragraph and three short questions, as a
// description list, each address in an answer a link.
const whatItIs = [
  '<section class="what" aria-labelledby="what-title">',
  `<h2 id="what-title">${words(siteCopy.whatItIs.title)}</h2>`,
  '<div class="what-words">',
  `<p>${words(siteCopy.whatItIs.body)}</p>`,
  `<dl class="asked">${siteCopy.whatItIs.questions
    .map(
      ({ question, answer }) =>
        `<div><dt>${words(question)}</dt><dd>${linkedWords(answer)}</dd></div>`
    )
    .join("")}</dl>`,
  "</div>",
  "</section>",
].join("");

// Search (decisions SEO1 to SEO12). Every page's canonical address is the site's own origin and
// its clean path, the one Cloudflare Pages serves `about.html` at; the sitemap lists the same.
function canonical(path: string) {
  return new URL(path, landingSite.siteOrigin).href;
}
const homeUrl = canonical("/");
const description = fillName(controlPlane, siteCopy.description);
// One policy: the header sends all of it, and each page's meta tag the same list without
// `frame-ancestors`, which a meta tag cannot carry.
const metaCsp = landingSite.contentSecurityPolicy
  .filter((directive) => !directive.startsWith("frame-ancestors"))
  .join("; ");
const headerCsp = landingSite.contentSecurityPolicy.join("; ");

// Who this is, for a search engine telling this name from the others like it: the site's name, the
// company behind it with its logo (SEO5), and the code, where it is and its licence. A data block,
// so `script-src 'self'` does not apply to it; every `<` is escaped so no text in it can close the
// element.
const organization = {
  "@type": "Organization",
  "@id": `${homeUrl}#organization`,
  name,
  url: homeUrl,
  logo: canonical("/brand/icon-512.png"),
  description,
};
// The company's profiles elsewhere, once there are any; an empty list is left out.
const sameAs: readonly string[] = landingSite.sameAs;
const organizationNode =
  sameAs.length > 0 ? { ...organization, sameAs } : organization;
const jsonLd = JSON.stringify({
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": `${homeUrl}#website`,
      name,
      alternateName: [new URL(landingSite.siteOrigin).hostname],
      url: homeUrl,
      publisher: { "@id": `${homeUrl}#organization` },
    },
    organizationNode,
    {
      "@type": "SoftwareSourceCode",
      "@id": `${homeUrl}#code`,
      name,
      description,
      codeRepository: landingSite.repository,
      programmingLanguage: "TypeScript",
      runtimePlatform: "Node.js",
      license: landingSite.licence,
      author: { "@id": `${homeUrl}#organization` },
    },
  ],
}).replaceAll("<", "\\u003c");

const arrowSvg =
  '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M4 10h11.5M10.5 5l5 5-5 5" /></svg>';

// GitHub's mark beside the word GitHub, the way to the code: Octicons' `mark-github-16` (MIT,
// GitHub, Inc.; THIRD_PARTY_NOTICES.md), its path copied unchanged from the published file, inline
// so it takes the link's colour and nothing is fetched from another origin.
const githubSvg =
  '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656"/></svg>';

// The header every page carries (OSS7): the mark and the name home, and exactly two plain links,
// the code on GitHub and a mail to the founders about a business licence, its subject filled in.
// On a phone the second reads in its short form; each form is shown alone, so a screen reader
// reads one.
const enterpriseUrl = `mailto:${contacts.hello}?subject=${encodeURIComponent(fillName(controlPlane, siteCopy.enterpriseSubject))}`;
const header = [
  '<header class="top">',
  `<a class="mark" href="/" aria-label="${escaped(name)}">${markSvg}<span class="wordmark" aria-hidden="true">${wordmark}</span></a>`,
  `<nav class="links" aria-label="${words(siteCopy.navLabel)}">`,
  `<a class="code" href="${escaped(landingSite.repository)}">${githubSvg}<span>${words(siteCopy.github)}</span></a>`,
  `<a class="talk" href="${escaped(enterpriseUrl)}"><span class="long">${words(siteCopy.enterprise)}</span><span class="short">${words(siteCopy.enterpriseShort)}</span></a>`,
  "</nav>",
  "</header>",
].join("");

/** The one quiet line at the foot of the screen: who made it, the licence and Privacy (OSS7). */
function colophon(here?: string) {
  const current = (path: string) =>
    path === here ? ' aria-current="page"' : "";
  return [
    '<footer class="colophon">',
    `<p>${words(siteCopy.madeBy)}</p>`,
    `<nav aria-label="${words(siteCopy.legalLabel)}">`,
    `<a href="${escaped(landingSite.licence)}">${words(siteCopy.licence)}</a>`,
    `<a href="${escaped(landingSite.privacyPath)}"${current(landingSite.privacyPath)}>${words(siteCopy.privacy)}</a>`,
    "</nav>",
    "</footer>",
  ].join("");
}

// What every page shares: the head's policy and colours, the header and the line at its foot.
const shared = {
  name: escaped(name),
  ground,
  metaCsp: escaped(metaCsp),
  // The site's own share picture since OSS16: its headline beside one of its photographs, drawn
  // once into site/src/card.jpg. The app's pages keep the brand kit's (`public/brand/share.jpg`).
  shareUrl: escaped(canonical("/brand/card.jpg")),
  shareAlt: escaped(fillName(controlPlane, siteCopy.shareAlt)),
  markSvg,
  arrowSvg,
  header,
  colophon: colophon(),
  repositoryUrl: escaped(landingSite.repository),
};

function render(file: string, fill: Record<string, string>) {
  return readFileSync(join(source, file), "utf8").replaceAll(
    /\{\{(\w+)\}\}/gu,
    (_, key: string) => {
      const value = Object.hasOwn(fill, key) ? fill[key] : undefined;
      if (value === undefined)
        throw new Error(`site/src/${file}: nothing fills {{${key}}}`);
      return value;
    }
  );
}

const html = render("index.html", {
  ...shared,
  title: words(siteCopy.title),
  description: escaped(description),
  canonical: escaped(homeUrl),
  jsonLd,
  headline: words(siteCopy.headline),
  lede: words(siteCopy.lede),
  action: words(siteCopy.action),
  startNote: words(siteCopy.startNote),
  // Three plain facts under the action, each its own item, the rules between them drawn by CSS.
  facts: siteCopy.facts.map((fact) => `<li>${words(fact)}</li>`).join(""),
  demoNote: words(demo.note),
  demoAsk: words(demo.ask),
  demoAttached,
  demoOnIt: words(demo.onIt),
  demoSteps,
  demoReply: words(demo.reply),
  demoDeckTitle: words(demo.deck.title),
  demoDeckLines,
  demoDeckKind: words(demo.deck.kind),
  demoDeckDetail: words(demo.deck.detail),
  demoVideoKind: words(demo.video.kind),
  demoVideoDetail: words(demo.video.detail),
  demoMadeWithAi: words(demo.video.madeWithAi),
  demoCaptions,
  demoPosterAvif: pictureUrl("/demo/poster.avif"),
  demoPoster: pictureUrl("/demo/poster.webp"),
  demoPosterAlt: words(demo.video.posterAlt),
  playSvg,
  story,
  whatItIs,
  closeTitle: words(siteCopy.close.title),
  closeBody: words(siteCopy.close.body),
  closeBusiness: linkedWords(siteCopy.close.business),
  picturesNote: words(siteCopy.story.picturesNote),
});

// The page an unknown address answers with: Cloudflare Pages serves a top-level 404.html with a
// 404 status, and without one answers every address with the home page (SEO1).
const notFound = render("404.html", {
  ...shared,
  notFoundTitle: words(siteCopy.notFound.title),
  notFoundBody: words(siteCopy.notFound.body),
  notFoundAction: words(siteCopy.notFound.action),
});

// The one supporting page, Privacy (SEO7): short and dated. The date is the day the page's words
// last changed, from `landingSite.sitePages`, never the build's.
const longDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

// The name inside a page's heading, its halves set a little apart so the capitals never read as a
// double letter (FCF12); a screen reader still reads the one word.
function headingWords(text: string) {
  const spaced = parts
    .map((part) => `<span class="name-half">${escaped(part)}</span>`)
    .join("");
  return words(text).replaceAll(escaped(name), spaced);
}

const { privacy } = siteCopy.pages;
// The privacy notice: a heading and a sentence or two a section, its address a link.
const privacyContent = privacy.sections
  .map(
    (section) =>
      `<section class="part"><h2>${words(section.heading)}</h2>${section.body.map((line) => `<p>${linkedWords(line)}</p>`).join("")}</section>`
  )
  .join("\n");

const supporting = {
  "/privacy": {
    copy: privacy,
    heading: privacy.heading,
    content: privacyContent,
  },
} as const;
const pages = new Map<string, string>([
  ["index.html", html],
  ["404.html", notFound],
]);
for (const page of landingSite.sitePages) {
  if (page.path === "/") continue;
  const { copy, heading, content } = supporting[page.path];
  pages.set(
    page.file,
    render("page.html", {
      ...shared,
      colophon: colophon(page.path),
      title: words(copy.title),
      description: words(copy.description),
      canonical: escaped(canonical(page.path)),
      heading: headingWords(heading),
      updatedLabel: words(siteCopy.updated),
      updatedIso: page.updated,
      updatedText: longDate.format(new Date(`${page.updated}T00:00:00Z`)),
      content,
    })
  );
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "fonts"), { recursive: true });
// The site's own system since OSS7 (DESIGN.md, "The landing site"): its style sheet carries its
// own faces and tokens, and no longer the app's world.
// The two faces carry a stamp of their own bytes wherever they are named, in the style sheet and
// in each page's preload (the same address in both, or a browser would fetch a face twice), so a
// browser keeps them as it keeps every other stamped file (OSS13).
const fonts = ["ultra-display.woff2", "ultra-text.woff2"];
const fontStampHash = createHash("sha256");
for (const font of fonts)
  fontStampHash.update(readFileSync(join(root, "public/fonts", font)));
const fontStamp = fontStampHash.digest("hex").slice(0, 10);
const withFontStamps = (text: string) =>
  fonts.reduce(
    (stamped, font) =>
      stamped.replaceAll(`"/fonts/${font}"`, `"/fonts/${font}?v=${fontStamp}"`),
    text
  );
writeFileSync(
  join(out, "style.css"),
  withFontStamps(readFileSync(join(source, "style.css"), "utf8"))
);
// The icons and the share picture, from the brand kit (`pnpm brand:render`), at the addresses a
// browser and a link preview look for; and the manifest a phone reads to put the page on its home
// screen, with the name from config.
mkdirSync(join(out, "brand"), { recursive: true });
for (const [from, to] of [
  ["app/icon.svg", "icon.svg"],
  ["app/favicon.ico", "favicon.ico"],
  ["app/apple-icon.png", "apple-touch-icon.png"],
  ["public/brand/icon-192.png", "brand/icon-192.png"],
  ["public/brand/icon-512.png", "brand/icon-512.png"],
  ["public/brand/icon-maskable-512.png", "brand/icon-maskable-512.png"],
  ["site/src/card.jpg", "brand/card.jpg"],
] as const) {
  copyFileSync(join(root, from), join(out, to));
}
writeFileSync(
  join(out, "manifest.webmanifest"),
  `${JSON.stringify(
    {
      name,
      short_name: name,
      description,
      start_url: "/",
      display: "browser",
      background_color: worldColours.light.ground,
      theme_color: worldColours.light.ground,
      icons: [
        { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
        {
          src: "/brand/icon-maskable-512.png",
          sizes: "512x512",
          type: "image/png",
          purpose: "maskable",
        },
      ],
    },
    null,
    2
  )}\n`
);
// The story's photographs, their stand-ins and the example video's poster, as they are (OSS8,
// OSS13): every AVIF and WebP in the folder, and the poster in both formats.
mkdirSync(join(out, "shots"), { recursive: true });
mkdirSync(join(out, "demo"), { recursive: true });
for (const file of pictureFiles)
  copyFileSync(join(pictureFolder, file), join(out, "shots", file));
for (const file of posterFiles)
  copyFileSync(join(source, file), join(out, file));
// The one script is TypeScript, checked with the rest of the repository; the browser gets it with
// the types stripped and nothing else changed. It imports nothing.
writeFileSync(
  join(out, "site.js"),
  stripTypeScriptTypes(readFileSync(join(source, "site.ts"), "utf8"), {
    mode: "strip",
  })
);
for (const font of fonts) {
  copyFileSync(join(root, "public/fonts", font), join(out, "fonts", font));
}
// A browser or an edge may keep a file for hours (the domain's edge told browsers four hours
// until 2026-11-17, and the founder saw a new page drawn with old styles). The page itself is
// always fetched fresh, so every file it names carries a stamp of this build's contents, and the
// scripts name each other with it: a new build is seen at once, an unchanged one stays cached.
const stampedFiles = ["style.css", "site.js"];
const stampHash = createHash("sha256");
for (const file of stampedFiles)
  stampHash.update(readFileSync(join(out, file)));
const stamp = stampHash.digest("hex").slice(0, 10);
// Every page is stamped, not the home page alone: the 404 and Privacy name the same style sheet.
for (const [file, page] of pages) {
  writeFileSync(
    join(out, file),
    withFontStamps(
      stampedFiles.reduce(
        (text, stamped) =>
          text.replaceAll(`"/${stamped}"`, `"/${stamped}?v=${stamp}"`),
        page
      )
    )
  );
}

// What a crawler reads (SEO3, SEO10, SEO11). robots.txt lets every crawler read every page and
// points at the sitemap; it states the training stance in its comment, and refuses nobody.
const sitemapUrl = canonical("/sitemap.xml");
writeFileSync(
  join(out, "robots.txt"),
  [
    ...siteCopy.robotsNote.map((line) => `# ${fillName(controlPlane, line)}`),
    "User-agent: *",
    "Allow: /",
    "",
    `Sitemap: ${sitemapUrl}`,
    "",
  ].join("\n")
);
// Every page a search engine may list, each dated by when its words last changed. Google ignores
// priority and changefreq, so there are none.
writeFileSync(
  join(out, "sitemap.xml"),
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...landingSite.sitePages.map(
      (page) =>
        `  <url><loc>${escaped(canonical(page.path))}</loc><lastmod>${page.updated}</lastmod></url>`
    ),
    "</urlset>",
    "",
  ].join("\n")
);
// llms.txt: a few true lines for an assistant someone points at the site, and where to read on.
// Nothing is known to rank on it; it costs nothing and is served noindex (SEO10).
writeFileSync(
  join(out, "llms.txt"),
  [
    `# ${name}`,
    "",
    `> ${fillName(controlPlane, siteCopy.llms.summary)}`,
    "",
    `## ${siteCopy.llms.pagesHeading}`,
    `- [${fillName(controlPlane, siteCopy.privacy)}](${canonical(landingSite.privacyPath)}): ${siteCopy.llms.privacy}`,
    `- [${siteCopy.github}](${landingSite.repository}): ${siteCopy.llms.code}`,
    "",
  ].join("\n")
);
// IndexNow's key, served at the address a ping names, so an engine can check the ping is ours.
// The whole body is the key, with nothing after it to compare.
const indexNowFile = `${landingSite.indexNowKey}.txt`;
writeFileSync(join(out, indexNowFile), landingSite.indexNowKey);

// The response headers Cloudflare Pages sends (SEO2): the policy and the hardening on every path,
// noindex on every path until the site is opened, and always on the pages.dev copies and on the
// two files for machines, llms.txt and the IndexNow key. A page is never cached stale, and `no-transform` keeps the edge from injecting a
// script the policy would block.
const pageCache =
  "Cache-Control: public, max-age=0, must-revalidate, no-transform";
// No file is told to be kept without asking (OSS15). For an evening every stamped address was sent
// as immutable for a year (OSS13), and the first deployment after it showed why not: for about a
// minute while a deployment rolls out, some of Pages' servers still answer with the one before, so
// a reader could be sent the old photograph under the new stamped address and keep it for a year.
// Pages' own default stands instead: every file is asked about again, and answered with a short
// "not changed" when it has not. The stamps stay, so no browser guesses.
const noindex = "X-Robots-Tag: noindex";
// Until the site is opened by hand, every path says noindex; after, only the copies below do.
function siteWideRobots(indexable: boolean) {
  return indexable ? [] : [noindex];
}
const headerBlocks: [string, string[]][] = [
  [
    "/*",
    [
      `Content-Security-Policy: ${headerCsp}`,
      "X-Content-Type-Options: nosniff",
      "Referrer-Policy: strict-origin-when-cross-origin",
      "Permissions-Policy: camera=(), microphone=(), geolocation=()",
      ...siteWideRobots(landingSite.indexable),
    ],
  ],
  ...landingSite.sitePages.flatMap((page): [string, string[]][] =>
    (page.path === "/"
      ? ["/", "/index.html"]
      : [page.path, `/${page.file}`]
    ).map((path) => [path, [pageCache]])
  ),
  ["/llms.txt", [noindex]],
  [`/${indexNowFile}`, [noindex]],
  ["https://:project.pages.dev/*", [noindex]],
  ["https://:version.:project.pages.dev/*", [noindex]],
];
writeFileSync(
  join(out, "_headers"),
  headerBlocks
    .map(([path, headers]) =>
      [path, ...headers.map((line) => `  ${line}`)].join("\n")
    )
    .join("\n\n") + "\n"
);
// The site's old pages were public for weeks (mail, a consent screen, listings link to them), so
// each old address goes on by Cloudflare Pages' `_redirects` file: Trust and Terms to Privacy,
// which says why, About and Questions to the home page (`landingSite.movedPages`). A 302, since an
// address may serve again one day, and nothing else.
writeFileSync(
  join(out, "_redirects"),
  landingSite.movedPages
    .flatMap(({ from, to }) =>
      from.flatMap((path) =>
        [path, `${path}/`, `${path}.html`].map((old) => `${old} ${to} 302`)
      )
    )
    .join("\n") + "\n"
);

function filesUnder(folder: string): string[] {
  return readdirSync(folder).flatMap((entry) => {
    const path = join(folder, entry);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

function sent(path: string) {
  const raw = readFileSync(path);
  return Math.min(raw.length, gzipSync(raw, { level: 9 }).length);
}

// The first paint is the whole page, the same on a phone and a computer. The kit's pictures and the
// manifest are fetched apart from the paint (a preview, a home screen). The other pages and the
// crawl files are other addresses, never part of this one.
const offPaint = new Set([
  "favicon.ico",
  "apple-touch-icon.png",
  "manifest.webmanifest",
  "404.html",
  ...landingSite.sitePages
    .map((page) => page.file)
    .filter((file) => file !== "index.html"),
  "robots.txt",
  "sitemap.xml",
  "llms.txt",
  "_headers",
  "_redirects",
  indexNowFile,
]);
// What a current browser fetches with the first paint from the picture folders: the poster as AVIF
// (the WebP is for a browser that cannot read AVIF, and is never fetched beside it), and every
// photograph's stand-in, which is not lazy.
const paintPictures = new Set([
  "demo/poster.avif",
  ...shotIds.map((id) => `shots/${id}-lq.webp`),
]);
// The most one reader can fetch of the photographs in each format: the five at their largest.
const largestPhotographs = (format: string) =>
  new Set(shotIds.map((id) => `shots/${id}-${String(largest)}.${format}`));
const largestAvif = largestPhotographs("avif");
const largestWebp = largestPhotographs("webp");
const phoneAvif = new Set(shotIds.map((id) => `shots/${id}-828.avif`));
const lines: string[] = [];
let firstPaint = 0;
let photographsAvif = 0;
let photographsWebp = 0;
let photographsPhone = 0;
for (const path of filesUnder(out).toSorted()) {
  const at = relative(out, path);
  const bytes = sent(path);
  lines.push(`${String(bytes).padStart(8)}  ${at}`);
  if (at.startsWith("brand/") || offPaint.has(at)) continue;
  // A photograph of the story is fetched as the reader nears it, or a moment after the page starts,
  // never with the first paint; its stand-in and the hero's poster are part of it.
  if (at.startsWith("shots/") || at.startsWith("demo/")) {
    if (paintPictures.has(at)) firstPaint += bytes;
    if (largestAvif.has(at)) photographsAvif += bytes;
    if (largestWebp.has(at)) photographsWebp += bytes;
    if (phoneAvif.has(at)) photographsPhone += bytes;
    continue;
  }
  firstPaint += bytes;
}
const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
const budgets = [
  {
    bytes: firstPaint,
    budget: firstPaintBudget,
    line: "first paint",
    over: "the first paint is over its budget",
  },
  {
    bytes: photographsAvif,
    budget: photographsAvifBudget,
    line: "photographs as AVIF, the five at their largest, each fetched apart from the first paint",
    over: "the photographs as AVIF are over their budget",
  },
  {
    bytes: photographsWebp,
    budget: photographsWebpBudget,
    line: "photographs as WebP, the five at their largest, each fetched apart from the first paint",
    over: "the photographs as WebP are over their budget",
  },
  {
    bytes: photographsPhone,
    budget: photographsPhoneBudget,
    line: "photographs as AVIF on a phone, the five at 828 wide, each fetched apart from the first paint",
    over: "the photographs a phone takes are over their budget",
  },
];
process.stdout.write(
  `${lines.join("\n")}\n` +
    budgets
      .map(
        ({ bytes, budget, line }) =>
          `${kb(bytes)} ${line} (budget ${kb(budget)})\n`
      )
      .join("")
);
process.stdout.write(
  `site: ${name} -> ${relative(root, out) || out}, the code at ${landingSite.repository}\n`
);
for (const { bytes, budget, over } of budgets)
  if (bytes > budget) {
    process.stderr.write(`site: ${over} (${kb(bytes)} of ${kb(budget)})\n`);
    process.exitCode = 1;
  }
