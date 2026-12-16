/**
 * `pnpm site:render`: the mascot's still poses, taken from the plush's own renderer
 * (`site/src/fur.ts`) through its studio page (`site/src/plush/studio.ts`). Since the landing
 * redesign (LND2, 2026-11-30) the plush is the brand's mascot, small, and no longer the hero's
 * live art: these few stills are all of it a page shows. Nothing is downloaded and nothing is
 * AI-generated: the forms, the fur, the colours and the lights are all made in fur.ts. Writes
 * `site/src/plush/`:
 *
 *   mascot-face.webp   three-quarters on, its dot riding above: the agent's face in the hero's chat
 *   mascot-rest.webp   leaning back, content: a place kept on the waitlist
 *   mascot-wait.webp   turned a little aside: a page with nothing in it yet
 *   mascot-lost.webp   its dot fallen off beside it: the page an unknown address answers with
 *   mascot-large.webp  the face pose at 640 px, for `pnpm brand:render`'s chat avatar and share picture
 *   dot.webp           the lifted dot alone, the sign-up page's done state (FCS24)
 *   *.json, provenance.json   how each was made
 *
 *   pnpm site:render [--chrome <path>] [--work <folder>]
 *
 * It serves the studio from `--work` on a free port of 127.0.0.1 and opens it in Chrome with the
 * machine's GPU (Metal through ANGLE, headless; a renderer in software refuses to draw fur), then
 * asks for each pose and encodes it with cwebp, each under 30 KB. Run `pnpm brand:render` after
 * it: the icons, the chat avatar and the share picture are made from these. Needs Google Chrome
 * and cwebp on this machine.
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { z } from "zod";
import type { Pose } from "../site/src/plush/studio.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const { values } = parseArgs({
  options: {
    chrome: {
      type: "string",
      default: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    },
    work: { type: "string", default: join(tmpdir(), "ultra-plush") },
  },
});
const work = values.work;
const studio = join(work, "studio");
const out = join(root, "site/src/plush");
const budget = 30 * 1024;

/** Each still: its pose and the size it is kept at, in pixels square. */
const stills = {
  face: {
    pose: { yaw: 336, pitch: 2, dotTurn: 24, margin: 0.06 },
    size: 192,
  },
  rest: {
    pose: { yaw: 352, pitch: -10, dotTurn: 40, margin: 0.06 },
    size: 320,
  },
  wait: {
    pose: { yaw: 300, pitch: 4, dotTurn: 70, margin: 0.06 },
    size: 320,
  },
  lost: {
    pose: {
      yaw: 18,
      pitch: 0,
      dotTurn: 110,
      margin: 0.06,
      dotAt: { x: 0.79, y: 0.8 },
    },
    size: 400,
  },
} as const satisfies Record<string, { pose: Pose; size: number }>;
const dotSize = 200;

function run(command: string, args: string[]) {
  execFileSync(command, args, { stdio: ["ignore", "ignore", "inherit"] });
}

// The studio: the renderer, the camera and the studio's script with their types stripped, as the
// site's own scripts are built, and a page that loads them.
rmSync(work, { recursive: true, force: true });
mkdirSync(join(studio, "plush"), { recursive: true });
const stripped = (file: string) =>
  stripTypeScriptTypes(readFileSync(join(root, file), "utf8"), {
    mode: "strip",
  }).replaceAll(/from "(\.\.?\/[\w/]+)\.ts"/gu, 'from "$1.js"');
writeFileSync(join(studio, "fur.js"), stripped("site/src/fur.ts"));
writeFileSync(join(studio, "plush.js"), stripped("site/src/plush.ts"));
writeFileSync(
  join(studio, "plush/studio.js"),
  stripped("site/src/plush/studio.ts")
);
writeFileSync(
  join(studio, "index.html"),
  '<!doctype html><meta charset="utf-8"><title>studio</title><script type="module" src="/plush/studio.js"></script>'
);

const types = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript"],
]);
const server = createServer((request, response) => {
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  const file = normalize(join(studio, path === "/" ? "index.html" : path));
  try {
    if (!file.startsWith(studio)) throw new Error("outside");
    const body = readFileSync(file);
    response.writeHead(200, {
      "content-type": types.get(extname(file)) ?? "application/octet-stream",
    });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise<void>((resolve) => {
  server.listen(0, "127.0.0.1", resolve);
});
const { port } = z.object({ port: z.number() }).parse(server.address());

const browser = await chromium.launch({
  headless: true,
  executablePath: values.chrome,
  args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
});
const pictures = new Map<string, Buffer>();
try {
  const page = await browser.newPage();
  // Keep the drawing buffer, so a canvas can be read after its frame is drawn. Plain script, run
  // in the page before its own.
  await page.addInitScript({
    content: `{
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, options) {
        return get.call(this, kind, kind === "webgl2" ? { ...options, preserveDrawingBuffer: true } : options);
      };
    }`,
  });
  await page.goto(`http://127.0.0.1:${String(port)}/`, { waitUntil: "load" });
  await page.waitForFunction(() => "renderPose" in globalThis, null, {
    timeout: 20_000,
  });
  // The studio's own call, as text the page evaluates: its answer is parsed, never trusted.
  const take = async (pose: Pose) =>
    z
      .string()
      .startsWith("data:image/png;base64,")
      .parse(
        await page.evaluate(`globalThis.renderPose(${JSON.stringify(pose)})`)
      );
  /* oxlint-disable eslint/no-await-in-loop -- One pose at a time: they share the page's GPU. */
  for (const [name, still] of Object.entries(stills)) {
    const url = await take(still.pose);
    pictures.set(name, Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
  }
  /* oxlint-enable eslint/no-await-in-loop */
  // The dot alone, filling its square as the sign-up page's picture always has (FCS24).
  const dotUrl = await take({
    yaw: 180,
    pitch: -80,
    dotTurn: 30,
    margin: 0,
    dotAt: { x: 0.5, y: 0.5 },
    dotOnly: true,
  });
  pictures.set(
    "dot",
    Buffer.from(dotUrl.slice(dotUrl.indexOf(",") + 1), "base64")
  );
} finally {
  await browser.close();
  server.close();
}

function webp(input: string, output: string, size: number) {
  // The highest quality that keeps the picture under its budget.
  for (const quality of [86, 80, 74, 68, 60]) {
    run("cwebp", [
      "-quiet",
      "-q",
      String(quality),
      "-alpha_q",
      "86",
      "-m",
      "6",
      "-sharp_yuv",
      "-resize",
      String(size),
      String(size),
      input,
      "-o",
      output,
    ]);
    if (statSync(output).size <= budget) return quality;
  }
  throw new Error(`render-plush: ${output} stays over ${String(budget)} bytes`);
}

const origin = {
  prompt:
    "Origin: taken by pnpm site:render (scripts/render-plush.ts) from the plush's own WebGL2 renderer (site/src/fur.ts) through its studio page (site/src/plush/studio.ts), our own code with no third-party model, texture or lighting image; encoded with cwebp. Not AI-generated.",
  createdAt: new Date().toISOString(),
};
for (const old of ["still-l.webp", "still-s.webp"]) {
  rmSync(join(out, old), { force: true });
  rmSync(join(out, `${old}.json`), { force: true });
}
mkdirSync(out, { recursive: true });
const written: Record<
  string,
  { size: number; quality: number; bytes: number }
> = {};
for (const [name, still] of Object.entries(stills)) {
  const png = join(work, `${name}.png`);
  const picture = pictures.get(name);
  if (!picture) throw new Error(`render-plush: no ${name}`);
  writeFileSync(png, picture);
  const file = `mascot-${name}.webp`;
  const quality = webp(png, join(out, file), still.size);
  written[file] = {
    size: still.size,
    quality,
    bytes: statSync(join(out, file)).size,
  };
}
const dotPng = join(work, "dot.png");
const dotPicture = pictures.get("dot");
if (!dotPicture) throw new Error("render-plush: no dot");
writeFileSync(dotPng, dotPicture);
written["dot.webp"] = {
  size: dotSize,
  quality: webp(dotPng, join(out, "dot.webp"), dotSize),
  bytes: statSync(join(out, "dot.webp")).size,
};
// The face, large, for the brand kit's chat avatar and share picture (`pnpm brand:render` places
// and encodes it there), at 640 px and a high quality, under 100 KB.
const facePng = join(work, "face.png");
written["mascot-large.webp"] = {
  size: 640,
  quality: 90,
  bytes: 0,
};
run("cwebp", [
  "-quiet",
  "-q",
  "90",
  "-alpha_q",
  "100",
  "-m",
  "6",
  "-sharp_yuv",
  "-resize",
  "640",
  "640",
  facePng,
  "-o",
  join(out, "mascot-large.webp"),
]);
written["mascot-large.webp"].bytes = statSync(
  join(out, "mascot-large.webp")
).size;
if (written["mascot-large.webp"].bytes > 100 * 1024)
  throw new Error("render-plush: mascot-large.webp is over 100 KB");

for (const file of Object.keys(written))
  writeFileSync(
    join(out, `${file}.json`),
    `${JSON.stringify(origin, null, 2)}\n`
  );
writeFileSync(
  join(out, "provenance.json"),
  `${JSON.stringify(
    {
      about:
        "Taken by pnpm site:render (scripts/render-plush.ts) from the plush's own renderer (site/src/fur.ts) through its studio page (site/src/plush/studio.ts), in Chrome on this machine's GPU, at each pose below, with the canvas's own alpha, and encoded with cwebp. Since the landing redesign (LND2) the plush is the mascot, small: the landing page ships no WebGL, and these stills are all of it a page shows. Nothing downloaded: no model, texture or lighting image. Not AI-generated.",
      renderer: "site/src/fur.ts",
      studio: "site/src/plush/studio.ts",
      poses: Object.fromEntries(
        Object.entries(stills).map(([name, still]) => [name, still.pose])
      ),
      files: written,
      licence:
        "Ours, PolyForm Noncommercial 1.0.0, like the rest of the repository.",
    },
    null,
    2
  )}\n`
);
process.stdout.write(
  `render-plush: wrote ${out}: ${Object.entries(written)
    .map(([file, each]) => `${file} ${String(each.bytes)} B`)
    .join(", ")}; run pnpm brand:render next\n`
);
