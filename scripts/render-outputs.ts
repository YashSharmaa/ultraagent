/**
 * `pnpm site:outputs`: the landing page's "What it hands back" stills (LND10), each made by the
 * product's own renderer from made-up input, never drawn by hand and never by an AI image model:
 *
 *   page.webp      a comparison page, as `make_page` stores it and `/files/<token>` serves it
 *                  (`pageHtml` in core/pages/render.ts, the shared copy's view)
 *   deck.webp      the first slide of a deck `make_document` makes, from a made-up spec typed for
 *                  this picture (as a voice note's words would reach it, LND16): the local documents
 *                  adapter's pptx, read back and drawn by the product's own slide pictures
 *                  (`slideSheetsHtml` in core/documents/slide-pictures.ts)
 *   receipt.webp   the signed receipt a deletion leaves, as `/rights/receipt/<id>` serves it
 *                  (`receiptPageHtml` and `receiptLines` in core/rights/receipt.ts), signed with a
 *                  key made for this still and thrown away
 *   *.json, provenance.json   how each was made
 *
 * Writes `site/src/outputs/`. The names, figures and dates in them are made up, and the page says
 * so. Needs Google Chrome and cwebp on this machine; nothing is fetched.
 *
 *   pnpm site:outputs [--chrome <path>] [--work <folder>]
 */
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { adapterRegistry } from "@compose/registry";
import controlPlane from "@config/control-plane";
import { brandName, madeByLine } from "@core/brand/mark";
import type { AdapterFor } from "@core/ports/catalog";
import { pageHtml } from "@core/pages/render";
import type { StoredPage } from "@core/pages/model";
import { slideSheetsHtml } from "@core/documents/slide-pictures";
import { documentSpecSchema } from "@core/ports/document";
import { channelNameOf } from "@core/rights/copy";
import {
  receiptLines,
  receiptPageHtml,
  receiptSchema,
  receiptSignedText,
} from "@core/rights/receipt";
import { fillName } from "@core/turn/entry";
import { siteCopy } from "@config/copy";
import { pageCopyOf } from "@agent/lib/pages/copy";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({
  options: {
    chrome: {
      type: "string",
      default: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    },
    work: { type: "string", default: join(tmpdir(), "ultra-outputs") },
  },
});
const work = values.work;
const out = join(root, "site/src/outputs");
const budget = 30 * 1024;
// One fixed moment, so the same input makes the same pictures.
const madeAt = Date.UTC(2026, 10, 24, 9, 30);
const day = 24 * 60 * 60 * 1000;

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
mkdirSync(out, { recursive: true });

function run(command: string, args: readonly string[]) {
  execFileSync(command, args, { stdio: ["ignore", "ignore", "inherit"] });
}

// The comparison page the hero's chat makes, in its own renderer's words and look. ---------------

const { demo } = siteCopy;
const [, ...options] = demo.pageHead;
const page: StoredPage = {
  v: 1,
  kind: "comparison",
  title: demo.pageTitle,
  summary:
    "Pipeway costs least but has no Gmail sync. Northwind syncs with Gmail and is set up in a day.",
  checkedAt: madeAt,
  until: madeAt + 7 * day,
  zone: "Australia/Sydney",
  sections: [
    {
      heading: "Side by side",
      blocks: [
        {
          type: "comparison",
          options: options.map((name) => ({ name })),
          rows: demo.pageRows.map(([label, ...cells]) => ({
            label,
            values: cells,
          })),
          pick: 0,
        },
      ],
    },
  ],
  sources: [],
  madeBy: madeByLine(controlPlane),
  keepsContacts: false,
};
const pageFile = join(work, "page.html");
writeFileSync(
  pageFile,
  pageHtml(page, { mode: "shared", copy: pageCopyOf(controlPlane) })
);

// The first slide of a deck, from a spec typed for this picture (LND16). -------------------------

function isDocumentAdapter(
  definition: (typeof adapterRegistry)[number]
): definition is AdapterFor<"document"> {
  return definition.port === "document";
}
const documents = adapterRegistry
  .filter(isDocumentAdapter)
  .find(({ id }) => id === "local-documents");
if (!documents) throw new Error("No local-documents adapter.");
const port = documents.create({
  env: {},
  fetch,
  routeFor: () => ({ model: "none" }),
  now: () => madeAt,
});
const deck = await port.render(
  {
    spec: documentSpecSchema.parse({
      format: "pptx",
      title: "Hiring plan, Q1",
      // The vetted theme nearest the page it sits on: warm, light, with an orange of its own.
      theme: "sunset-boulevard",
      slidesAsked: 3,
      slides: [
        {
          title: "Hiring plan, Q1",
          stats: [
            {
              value: "3",
              label: "Roles to fill",
              note: "Sales, support, design",
            },
            {
              value: "6 weeks",
              label: "To first offers",
              note: "From posting the roles",
            },
            {
              value: "2",
              label: "Interview rounds",
              note: "A call, then one panel",
            },
          ],
        },
        {
          title: "The roles",
          bullets: [
            "Account executive, Sydney",
            "Support lead, remote",
            "Designer, part time",
          ],
        },
        {
          title: "Next steps",
          bullets: ["Post the roles by Friday", "Book panel times"],
        },
      ],
    }),
    author: brandName(controlPlane),
    createdAt: madeAt,
    label: madeByLine(controlPlane),
    labelOnSlides: false,
  },
  { market: "us", signal: new AbortController().signal }
);
writeFileSync(join(work, "deck.pptx"), deck.bytes);
// The deck read back as a separate parser finds it, and its first slide drawn by the product's own
// slide pictures, the ones it looks at before a deck is sent (SXSY1-6).
const ctl = { market: "us", signal: new AbortController().signal } as const;
const back = await port.readBack(deck, ctl);
if (back.layout?.format !== "pptx")
  throw new Error("The deck read back no slides.");
const [first] = slideSheetsHtml(back.layout.slides.slice(0, 1));
if (!first) throw new Error("The deck's first slide drew nothing.");
const deckFile = join(work, "deck.html");
writeFileSync(deckFile, first.html);

// The receipt a deletion leaves, signed with a key made for this still. -------------------------

const receipt = receiptSchema.parse({
  version: 1,
  id: randomUUID(),
  requestedAt: new Date(madeAt).toISOString(),
  completedAt: new Date(madeAt + 4 * 60 * 1000).toISOString(),
  market: "au",
  deleted: [
    { class: "messages", count: 412 },
    { class: "memory", count: 37 },
    { class: "profile", count: 1 },
    { class: "attachments", count: 9 },
    { class: "account", count: 1 },
  ],
  held: [],
  outside: [{ kind: "provider", days: 30 }],
  channel: "telegram",
  incomplete: [],
  elsewhere: [],
});
const keys = generateKeyPairSync("ed25519");
const keyId = "example";
const signed = {
  receipt,
  signature: sign(
    null,
    Buffer.from(receiptSignedText(receipt)),
    keys.privateKey
  ).toString("base64"),
  keyId,
  verifyKey: keys.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64"),
  signedText: "erasure-receipt-v1, a line break, and this receipt as JSON",
};
const rights = controlPlane.copy.rights;
const receiptFile = join(work, "receipt.html");
writeFileSync(
  receiptFile,
  receiptPageHtml({
    heading: fillName(controlPlane, rights.receiptPageHeading),
    check: fillName(controlPlane, rights.receiptPageCheck),
    lines: receiptLines({
      copy: rights,
      receipt,
      channelName: channelNameOf(receipt.channel),
      url: undefined,
      keyId,
    }).map((line) => fillName(controlPlane, line)),
    signed: JSON.stringify(signed, null, 2),
    name: brandName(controlPlane),
  })
);

// Pictures: the two pages as a phone shows their first screen, and the slide. ------------------

const browser = await chromium.launch({
  headless: true,
  executablePath: values.chrome,
});
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 300 },
    deviceScaleFactor: 2,
    colorScheme: "light",
    // Nothing these pages name is fetched: each is whole in itself.
    offline: true,
  });
  // The page down to its comparison, the receipt to its first lines.
  for (const [name, file, height] of [
    ["page", pageFile, 720],
    ["receipt", receiptFile, 420],
  ] as const) {
    /* oxlint-disable-next-line eslint/no-await-in-loop -- One page at a time. */
    const tab = await context.newPage();
    /* oxlint-disable-next-line eslint/no-await-in-loop -- One page at a time. */
    await tab.setViewportSize({ width: 390, height });
    /* oxlint-disable-next-line eslint/no-await-in-loop -- One page at a time. */
    await tab.goto(`file://${file}`, { waitUntil: "load" });
    /* oxlint-disable-next-line eslint/no-await-in-loop -- One page at a time. */
    await tab.screenshot({ path: join(work, `${name}.png`) });
    /* oxlint-disable-next-line eslint/no-await-in-loop -- One page at a time. */
    await tab.close();
  }
  // The slide alone, out of its sheet.
  const sheet = await context.newPage();
  await sheet.setViewportSize({ width: first.width, height: first.height });
  await sheet.goto(`file://${deckFile}`, { waitUntil: "load" });
  await sheet
    .locator(".s")
    .first()
    .screenshot({ path: join(work, "deck.png") });
  await sheet.close();
} finally {
  await browser.close();
}

const made: Record<string, { readonly bytes: number; readonly how: string }> =
  {};
function webp(name: string, width: number, how: string) {
  const target = join(out, `${name}.webp`);
  // The highest quality that keeps the picture under its budget.
  for (const quality of [84, 78, 72, 66, 60]) {
    run("cwebp", [
      "-quiet",
      "-q",
      String(quality),
      "-m",
      "6",
      "-sharp_yuv",
      "-resize",
      String(width),
      "0",
      join(work, `${name}.png`),
      "-o",
      target,
    ]);
    if (statSync(target).size <= budget) break;
  }
  const bytes = statSync(target).size;
  if (bytes > budget) throw new Error(`${name}.webp is over 30 KB`);
  made[name] = { bytes, how };
  writeFileSync(
    join(out, `${name}.webp.json`),
    `${JSON.stringify({ made: name, how, madeUp: true, bytes }, null, 2)}\n`
  );
}
webp(
  "page",
  580,
  "pageHtml (core/pages/render.ts) of a made-up comparison page, the shared view, its first screen at 390 px in Chrome"
);
webp(
  "deck",
  640,
  "the local documents adapter's pptx of a made-up deck whose spec is typed for this picture, not made from a recorded voice note, read back and its first slide drawn by slideSheetsHtml (core/documents/slide-pictures.ts) in Chrome"
);
webp(
  "receipt",
  580,
  "receiptPageHtml and receiptLines (core/rights/receipt.ts) of a made-up deletion receipt, signed by a key made for it and thrown away, its first screen at 390 px in Chrome"
);
writeFileSync(
  join(out, "provenance.json"),
  `${JSON.stringify(
    {
      script: "scripts/render-outputs.ts",
      note: "Made by the product's own renderers from made-up input. No AI image model and no third-party art.",
      stills: made,
    },
    null,
    2
  )}\n`
);
process.stdout.write(
  `outputs: ${Object.entries(made)
    .map(([name, { bytes }]) => `${name}.webp ${String(bytes)} B`)
    .join(", ")}\n`
);
// Read back once, so a missing still fails here and not on the page.
for (const name of Object.keys(made)) readFileSync(join(out, `${name}.webp`));
