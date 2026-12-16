/**
 * Our own cards, drawn by Chromium from HTML we wrote (wave 3d, T). One headless Chromium, apart
 * from every person's browser, that holds no profile and no page of anyone's. Each card gets a
 * fresh context with scripts off, and every request it makes is refused unless it is a `data:`
 * address, so nothing in a card can reach the network: a picture in one was fetched by us first.
 * Its proxy points at a closed loopback port as well, so a request that slipped past the router
 * would still go nowhere.
 *
 * The process starts on the first card and closes after a minute with none, so a card after
 * another is quick and an idle host holds nothing.
 *
 * Every card is set in our own font (decision CD4), carried into its page as bytes, so a card
 * reads the same from a developer's machine, a phone's preview or a Linux server with other fonts installed.
 */
import { chromium } from "playwright-core";
import type { Browser, BrowserContext } from "playwright-core";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { RenderCardRequest, RenderedCard } from "@core/ports/browser";
import { cardFontWoff2 } from "./card-font";

const idleCloseMs = 60_000;
const launchMs = 20_000;
/**
 * A card is a page of our own words and a few pictures we drew: a store's photo, small marks,
 * or a screenshot framed as proof (CD3), each a JPEG or PNG we encoded. The browser service takes
 * no more than this in one call, so a card drawn here is one it would draw too.
 */
const maxHtmlBytes = 1_000_000;
const maxWidth = 1600;
const maxHeight = 4000;
const maxCardsAtOnce = 4;

const flags = [
  "--proxy-server=http://127.0.0.1:9",
  "--proxy-bypass-list=<-loopback>",
  "--disable-quic",
  "--dns-prefetch-disable",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--disable-breakpad",
  "--no-pings",
  "--js-flags=--max-old-space-size=256",
] as const;

/** Our font, as the family every card's stylesheet names first ("Card Sans"). */
const fontFace = `<style>@font-face{font-family:"Card Sans";src:url(data:font/woff2;base64,${cardFontWoff2}) format("woff2");font-weight:300 800;font-style:normal;font-display:block}</style>`;

/** The card's page with our font in its head, ahead of anything the card says about itself. */
function withCardFont(html: string) {
  return /<head>/iu.test(html)
    ? html.replace(/<head>/iu, (head) => `${head}${fontFace}`)
    : `${fontFace}${html}`;
}

function refused(detail: string) {
  return new PortError(
    "browser.card_refused",
    `The card was not drawn: ${detail}.`
  );
}

export interface CardRenderer {
  render(
    request: RenderCardRequest,
    signal: AbortSignal
  ): Promise<RenderedCard>;
  close(): Promise<void>;
}

export function createCardRenderer(
  executablePath: string | undefined,
  adapterId: string
): CardRenderer {
  let browser: Promise<Browser> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let drawing = 0;

  const close = async () => {
    const open = browser;
    browser = undefined;
    if (idle) clearTimeout(idle);
    idle = undefined;
    if (open) await (await open.catch(() => undefined))?.close();
  };

  const launched = () => {
    browser ??= chromium
      .launch({
        executablePath,
        headless: true,
        chromiumSandbox: true,
        args: [...flags],
        timeout: launchMs,
      })
      .then((started) => {
        started.on("disconnected", () => {
          browser = undefined;
        });
        return started;
      })
      .catch((cause: unknown) => {
        browser = undefined;
        throw cause;
      });
    return browser;
  };

  return {
    async render(request, signal) {
      if (!executablePath) {
        throw new PortUnsupportedError(adapterId, "drawing cards here");
      }
      if (new TextEncoder().encode(request.html).byteLength > maxHtmlBytes) {
        throw refused("it is too large");
      }
      if (drawing >= maxCardsAtOnce) {
        throw new PortError("browser.busy", "Too many cards at once.", {
          retryable: true,
        });
      }
      const width = Math.min(
        Math.max(240, Math.round(request.width)),
        maxWidth
      );
      const tallest = Math.min(Math.max(120, request.maxHeight), maxHeight);
      drawing += 1;
      if (idle) clearTimeout(idle);
      // From here every way out counts the draw off again, a browser that will not start
      // included: four failed launches once held every slot for good (cold audit 12).
      let context: BrowserContext | undefined;
      try {
        const open = await launched();
        context = await open.newContext({
          javaScriptEnabled: false,
          viewport: { width, height: 200 },
          deviceScaleFactor: Math.min(Math.max(1, request.scale), 3),
          acceptDownloads: false,
          serviceWorkers: "block",
          offline: true,
        });
        const opened = context;
        await opened.route("**/*", (route) =>
          route.request().url().startsWith("data:")
            ? route.continue()
            : route.abort("blockedbyclient")
        );
        const page = await opened.newPage();
        const timeout = Math.max(500, Math.min(request.maxMs, 15_000));
        const stop = () => {
          void opened.close().catch(() => undefined);
        };
        signal.addEventListener("abort", stop, { once: true });
        try {
          await page.setContent(withCardFont(request.html), {
            waitUntil: "load",
            timeout,
          });
          // The markup is ours and already loaded, so the card is there now or not at all.
          const card = await page.$("#card");
          const box = await card?.boundingBox();
          if (!box) throw refused("the card has no #card element");
          const height = Math.min(Math.ceil(box.y + box.height), tallest);
          // The page as laid out, beyond the viewport, with no resize first: full Chrome's own
          // headless mode drew captures as the card's top-left corner tiled when the viewport was
          // resized just before (Chrome 158 and Chrome for Testing 159 on macOS, at scales 1, 2
          // and 3, short cards and tall; none this way, GTM53 and GTM54).
          const shot = await page.screenshot({
            type: "png",
            fullPage: true,
            clip: { x: 0, y: 0, width, height },
            animations: "disabled",
            caret: "hide",
            timeout,
          });
          return {
            bytes: new Uint8Array(shot),
            mediaType: "image/png",
            width: Math.round(width * Math.min(Math.max(1, request.scale), 3)),
            height: Math.round(
              height * Math.min(Math.max(1, request.scale), 3)
            ),
          };
        } finally {
          signal.removeEventListener("abort", stop);
        }
      } finally {
        await context?.close().catch(() => undefined);
        drawing -= 1;
        if (drawing === 0) {
          idle = setTimeout(() => {
            void close();
          }, idleCloseMs);
          idle.unref();
        }
      }
    },
    close,
  };
}
