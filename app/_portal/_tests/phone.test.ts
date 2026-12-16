/**
 * The sign-up page on a real phone's browser (P5; decisions TV1, TV2, OBW1 and OBW2): served as the
 * web app serves it, under its own policy, with a stand-in for the agent's `/portal/*` routes that
 * answers through the same `portalAnswer` and `signUpGaps` they do, to an iPhone, a Pixel, a small
 * Android and two computers, each in light and dark, every one in a fresh context as a private
 * window is. Checked: nothing scrolls sideways, body and quiet text hold their contrast in both
 * themes, the policy blocks nothing of ours, nothing is fetched from anywhere else; no device shows
 * a chat link, a QR code or a deep link before the number is given (the founder, 2026-11-26: the
 * number alone, SMS1), and the page says what is missing; where a code by text is on, the page says
 * a text will be sent, asks the six digits, says a wrong code and its tries left, and shows the way
 * in only on the right one, and where none can go it goes on as before (SMS4); each device then gets
 * its own way in; an iPhone's Continue carries the number and no name and hears it is in; an
 * invite's page names who sent it; a market not open to them ends on the waitlist behind its box,
 * with an optional email, and no chat link at any step; and a computer's QR codes, as Chromium
 * draws them, read back
 * through our own reader as the very links the visit was given. Screenshots of every device and
 * theme are left in the system's temporary folder for a person to look at. Made-up numbers.
 */
import { createServer } from "node:http";
import { text as streamText } from "node:stream/consumers";
import type { IncomingMessage, Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, devices } from "playwright-core";
import type { Browser, BrowserContext, Page } from "playwright-core";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { readQrCode } from "@core/commerce/qr/decode";
import { portalCopySchema } from "@core/portal/copy";
import { signUpGaps } from "@core/portal/form";
import { deviceOf, inAppBrowser } from "@core/portal/infer";
import { qrPictureOf } from "@core/portal/qr";
import { smsLink, smsQrText, telegramStartLink } from "@core/portal/routing";
import { portalAnswer } from "@core/portal/view";
import type {
  CodeAnswer,
  MarketView,
  PreparedVisit,
  StartAnswer,
  VerifyAnswer,
  VisitLinks,
} from "@core/portal/view";
import { fillName } from "@core/turn/entry";
import { chromiumForSuite } from "@tests/helpers/chromium";
import { portalResponse } from "../page";

const chromiumPath = chromiumForSuite("the sign-up page on a phone") ?? "";
const haveChromium = chromiumPath !== "";
// A fixture port in the accessibility round's range (64400 to 64449), clear of `e2e-portal`'s 64200
// to 64204 and of the other rounds' suites.
const port = 64_400;
const origin = `http://127.0.0.1:${String(port)}`;

const words = portalCopySchema.parse(
  JSON.parse(fillName(controlPlane, JSON.stringify(controlPlane.copy.portal)))
);
const line = "+15555550123";
const ref = "K7QF2M";
const start = "go_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const telegram = telegramStartLink("https://t.me/agent_test_bot", start);
const first = fillName(controlPlane, words.firstMessage).replaceAll(
  "{{ref}}",
  ref
);
const imessageCode = smsQrText(line, first);
const prepared: PreparedVisit = {
  start,
  ref,
  watch: "w".repeat(32),
  expiresAt: Date.now() + 30 * 60_000,
};
const links: VisitLinks = {
  telegram,
  imessage: {
    line,
    ios: smsLink(line, first, "ios"),
    android: smsLink(line, first, "android"),
    qr: imessageCode,
  },
  qr: { imessage: qrPictureOf(imessageCode), telegram: qrPictureOf(telegram) },
};
/** The fresh start tag and reference `verify` keeps a proved visit under (SMS1). */
const provedStart = "go_ProvedProvedProvedProvedProvedProved12";
const provedRef = "P9XW4T";
const provedFirst = fillName(controlPlane, words.firstMessage).replaceAll(
  "{{ref}}",
  provedRef
);
const provedTelegram = telegramStartLink(
  "https://t.me/agent_test_bot",
  provedStart
);
const provedLinks: VisitLinks = {
  telegram: provedTelegram,
  imessage: {
    line,
    ios: smsLink(line, provedFirst, "ios"),
    android: smsLink(line, provedFirst, "android"),
    qr: smsQrText(line, provedFirst),
  },
  qr: {
    imessage: qrPictureOf(smsQrText(line, provedFirst)),
    telegram: qrPictureOf(provedTelegram),
  },
};
/** The founders' own market as their team pass shows it, open on both apps. */
const openViews = {
  US: {
    market: "us",
    state: "open",
    apps: ["imessage", "telegram"],
    capFull: false,
    attest: false,
    noTraining: true,
  },
} satisfies Readonly<Record<string, MarketView>>;
/** The same market as the public sees it before it opens: a list, and no way in. */
const waitlistViews = {
  US: { ...openViews.US, state: "waitlist" },
} satisfies Readonly<Record<string, MarketView>>;
/** Which of the two the stand-in answers with: the team's open market, or the public's list. */
let showing: "open" | "waitlist" = "open";
/** Whether a code by text proves the number in the market shown, and what `code` answers (SMS1). */
let codes = false;
let codeReply: CodeAnswer = { state: "sent", minutes: 10, resendSeconds: 30 };
/** The six digits the stand-in's text carried. */
const rightCode = "042917";

const viewSchema = z.object({
  touch: z.number().default(0),
  number: z.string().optional(),
  country: z.string().optional(),
  zone: z.string().optional(),
  languages: z.array(z.string()).optional(),
  invite: z.string().optional(),
});
// Strict, as the real route's is: Continue carries no consent of any kind (OBW6), and no name (SMS1).
const startSchema = z.strictObject({
  start: z.string(),
  watch: z.string(),
  number: z.string().optional(),
  country: z.string().optional(),
  name: z.string().optional(),
  email: z.string().optional(),
  consent: z.boolean(),
  zone: z.string().optional(),
  languages: z.array(z.string()).optional(),
  device: z.string(),
  invite: z.string().optional(),
  taps: z.number(),
  msSinceView: z.number(),
  pass: z.string().optional(),
});
/** A tap on a way in, which names its button and nothing else (OBW6). */
const tapSchema = z.strictObject({
  start: z.string(),
  watch: z.string(),
  button: z.enum(["imessage", "messages-mac", "telegram"]),
});

const verifySchema = startSchema.extend({ code: z.string() });

const starts: z.infer<typeof startSchema>[] = [];
/** The start tags a visit is kept under so far, as the real routes keep them: a tap names one. */
const visitsKept = new Set<string>();
const codeAsks: z.infer<typeof startSchema>[] = [];
const verifies: z.infer<typeof verifySchema>[] = [];
const taps: z.infer<typeof tapSchema>[] = [];
const calls: string[] = [];
let server: Server;
let browser: Browser | undefined;

function bodyOf(request: IncomingMessage) {
  return streamText(request);
}

function answerFor(ask: z.infer<typeof viewSchema>, agent: string) {
  return portalAnswer({
    words,
    views: Object.fromEntries(
      Object.entries(showing === "open" ? openViews : waitlistViews).map(
        ([country, view]) => [country, { ...view, codes }]
      )
    ),
    invite:
      ask.invite === undefined
        ? { state: "none" }
        : { state: "valid", market: "us", inviter: "Dhruv" },
    teamPass: showing === "open",
    inApp: inAppBrowser(agent),
    ask: {
      device: deviceOf({ userAgent: agent, maxTouchPoints: ask.touch }),
      number: ask.number,
      country: ask.country,
      zone: ask.zone,
      languages: ask.languages,
    },
  });
}

beforeAll(async () => {
  server = createServer((request, response) => {
    void (async () => {
      const path = request.url ?? "";
      calls.push(`${request.method ?? ""} ${path.split("?")[0] ?? ""}`);
      const json = (answer: string, status = 200) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(answer);
      };
      if (path === "/" || path.startsWith("/i/")) {
        const page = await portalResponse({ invite: path.startsWith("/i/") });
        response.writeHead(200, Object.fromEntries(page.headers));
        response.end(await page.text());
        return;
      }
      if (path.startsWith("/portal/prepare")) {
        json(JSON.stringify(prepared));
        return;
      }
      if (path === "/portal/view" && request.method === "POST") {
        const ask = viewSchema.parse(JSON.parse(await bodyOf(request)));
        json(
          JSON.stringify(answerFor(ask, request.headers["user-agent"] ?? ""))
        );
        return;
      }
      if (path === "/portal/start" && request.method === "POST") {
        // As the real route reads it: nothing without the three fields, then the gate (OBW1, OBW2).
        const form = startSchema.parse(JSON.parse(await bodyOf(request)));
        starts.push(form);
        const missing = signUpGaps(form);
        const gate = answerFor(
          { touch: 0, number: form.number, country: form.country },
          request.headers["user-agent"] ?? ""
        );
        const reply: StartAnswer =
          missing.length > 0
            ? { state: "missing", missing }
            : gate.waitlist
              ? form.consent
                ? { state: "joined" }
                : { state: "needs_consent" }
              : { state: "open", links };
        if (reply.state === "open") visitsKept.add(form.start);
        json(JSON.stringify(reply), missing.length > 0 ? 400 : 200);
        return;
      }
      if (path === "/portal/code" && request.method === "POST") {
        codeAsks.push(startSchema.parse(JSON.parse(await bodyOf(request))));
        json(JSON.stringify(codeReply));
        return;
      }
      if (path === "/portal/verify" && request.method === "POST") {
        const form = verifySchema.parse(JSON.parse(await bodyOf(request)));
        verifies.push(form);
        const gate = answerFor(
          { touch: 0, number: form.number, country: form.country },
          request.headers["user-agent"] ?? ""
        );
        const reply: VerifyAnswer =
          form.code !== rightCode
            ? { state: "wrong", left: 5 - verifies.length }
            : gate.waitlist
              ? { state: "joined" }
              : { state: "open", links: provedLinks, start: provedStart };
        // A proved visit is kept under a fresh start tag, as the real route keeps it (SMS1); the
        // status says its message arrived.
        if (reply.state === "open") {
          visitsKept.add(provedStart);
          starts.push(form);
        }
        json(JSON.stringify(reply));
        return;
      }
      if (path === "/portal/tap" && request.method === "POST") {
        // As the real route reads it: a tap is kept only for the visit its start tag names.
        const tap = tapSchema.parse(JSON.parse(await bodyOf(request)));
        taps.push(tap);
        const kept = visitsKept.has(tap.start);
        json(
          JSON.stringify({ state: kept ? "kept" : "unknown" }),
          kept ? 200 : 404
        );
        return;
      }
      if (path.startsWith("/portal/status")) {
        // No name is asked on the page, so none comes back with the proof (SMS1).
        json(
          JSON.stringify(
            starts.length === 0
              ? { state: "pending" }
              : { state: "verified", channel: "imessage" }
          )
        );
        return;
      }
      response.writeHead(404);
      response.end();
    })();
  });
  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", resolve);
  });
  if (haveChromium) {
    browser = await chromium.launch({ executablePath: chromiumPath });
  }
});

afterAll(async () => {
  await browser?.close();
  await new Promise((resolve) => {
    server.close(resolve);
  });
});

type Profile =
  | "iPhone 13"
  | "Pixel 7"
  | "Galaxy S8"
  | "Desktop Chrome"
  | "Desktop Safari";

async function open(
  profile: Profile,
  colorScheme: "light" | "dark",
  address = "/"
): Promise<{
  context: BrowserContext;
  page: Page;
  foreign: string[];
  violations: string[];
}> {
  if (!browser) throw new Error("no browser");
  // A fresh context each time: nothing remembered, as in a private window.
  const context = await browser.newContext({
    ...devices[profile],
    colorScheme,
    timezoneId: "America/New_York",
    locale: "en-US",
  });
  const page = await context.newPage();
  const foreign: string[] = [];
  const violations: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith(origin) && !url.startsWith("sms:")) foreign.push(url);
  });
  page.on("console", (message) => {
    if (/content security policy/iu.test(message.text())) {
      violations.push(message.text());
    }
  });
  await page.goto(`${origin}${address}`);
  return { context, page, foreign, violations };
}

/** Every way into a chat the page carries now, shown or not: links, deep links and QR codes. */
async function waysIn(page: Page) {
  const hrefs = await page
    .locator("a[href]")
    .evaluateAll((anchors) =>
      anchors
        .map((anchor) => anchor.getAttribute("href") ?? "")
        .filter((href) => /^(?:https:\/\/t\.me\/|tg:|sms:)/u.test(href))
    );
  return { hrefs, codes: await page.locator("#qr-codes svg").count() };
}

/** The number, typed as a person does, and an email beside the waitlist's box if given, then Continue. */
async function signUp(
  page: Page,
  form: {
    readonly number?: string;
    readonly email?: string;
  } = {}
) {
  await page.locator("#portal-number").fill(form.number ?? "+12025550143");
  if (form.email !== undefined) {
    await page.locator("#portal-email").fill(form.email);
  }
  // The page reads the number as it is typed; Continue reads it again before it sends.
  await page.getByRole("button", { name: words.continue }).click();
}

/** Every animation on the page run to its end, so a picture shows the step as it settles. */
async function settled(page: Page) {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((one) => one.finished))
  );
}

/** Width, theme and contrast as the browser computed them. */
async function layoutOf(page: Page) {
  return page.evaluate(() => {
    // It runs in the page, so it carries its own helpers.
    const channel = (value: number) => {
      const unit = value / 255;
      return unit <= 0.040_45 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (color: string) => {
      const [red = 0, green = 0, blue = 0] = (
        color.match(/\d+(?:\.\d+)?/gu) ?? []
      ).map(Number);
      return (
        0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
      );
    };
    const contrast = (one: string, other: string) => {
      const [light, dark] = [luminance(one), luminance(other)].toSorted(
        (a, b) => b - a
      );
      return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
    };
    const background = getComputedStyle(document.body).backgroundColor;
    const quiet = document.querySelector(".muted");
    return {
      scroll: document.documentElement.scrollWidth,
      width: window.innerWidth,
      background,
      body: contrast(getComputedStyle(document.body).color, background),
      muted:
        quiet === null
          ? 0
          : contrast(getComputedStyle(quiet).color, background),
      title: Number.parseFloat(
        getComputedStyle(document.querySelector("h1") ?? document.body).fontSize
      ),
    };
  });
}

/** A QR code as Chromium drew it, read back by our own reader from its pixels. */
async function readDrawn(page: Page, app: "imessage" | "telegram") {
  const png = await page
    .locator(`#qr-codes svg[data-app="${app}"]`)
    .screenshot();
  const { data, info } = await sharp(png)
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return readQrCode({
    width: info.width,
    height: info.height,
    dark: (x, y) =>
      x >= 0 &&
      y >= 0 &&
      x < info.width &&
      y < info.height &&
      (data[y * info.width + x] ?? 255) < 128,
  });
}

/** Where the keyboard's focus is now, as a person's screen reader meets it. */
async function focusOf(page: Page) {
  return page.evaluate(() => {
    const node = document.activeElement;
    return {
      id: node?.id ?? "",
      tag: node?.tagName.toLowerCase() ?? "",
      shown: node instanceof HTMLElement && node.getClientRects().length > 0,
    };
  });
}

/** The page's polite announcer (OBW8): what a screen reader is told without moving its focus. */
function announced(page: Page) {
  return page.getByRole("status").innerText();
}

/**
 * The next `count` stops the Tab key should reach from where focus is, in the page's own order:
 * every shown link, button and field after it, as the browser orders a page with no tab index.
 */
async function tabStopsAfterFocus(page: Page, count: number) {
  return page.evaluate((wanted) => {
    const focused = document.activeElement;
    const stops = [
      ...document.querySelectorAll<HTMLElement>(
        'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'
      ),
    ].filter(
      (node) =>
        node.getClientRects().length > 0 &&
        focused !== null &&
        // After it, a link inside the focused line (the consent line's Terms) included.
        (focused.compareDocumentPosition(node) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0
    );
    return stops
      .slice(0, wanted)
      .map((node) => node.id || node.textContent.trim());
  }, count);
}

/** The stops the Tab key really reaches, pressed `count` times. */
async function tabbed(page: Page, count: number) {
  const reached: string[] = [];
  for (let step = 0; step < count; step += 1) {
    /* oxlint-disable eslint/no-await-in-loop -- One key at a time, as a person presses them. */
    await page.keyboard.press("Tab");
    reached.push(
      await page.evaluate(() => {
        const node = document.activeElement;
        return node instanceof HTMLElement
          ? node.id || node.textContent.trim()
          : "";
      })
    );
    /* oxlint-enable eslint/no-await-in-loop */
  }
  return reached;
}

const schemes = ["light", "dark"] as const;
const shots = (name: string) => join(tmpdir(), `sign-up-${name}.png`);

describe.skipIf(!haveChromium)("the sign-up page on a phone", () => {
  // The founder, 2026-11-25, in a private window: "I don't see any place where users are putting
  // their phone numbers and email ID or name ... It just takes me to the Telegram thing directly."
  // Since 2026-11-26 (SMS1) the number alone, which the page still asks before any way in.
  it("shows no chat link, QR code or deep link on any device before the number, asks no name, and says what is missing", async () => {
    for (const state of ["open", "waitlist"] as const) {
      showing = state;
      for (const profile of [
        "iPhone 13",
        "Pixel 7",
        "Desktop Chrome",
      ] as const) {
        /* oxlint-disable eslint/no-await-in-loop -- One device at a time, on one browser. */
        const { context, page } = await open(profile, "light");
        const label = `${state} ${profile}`;
        await expect
          .poll(() => page.locator("#portal-country").inputValue())
          .toBe("US");
        // The view the page asks for on load has answered: it preselected the country above.
        expect({
          label,
          number: await page.locator("#portal-number").isVisible(),
          name: await page.locator("#portal-name").count(),
          // The number alone on load, wherever the device's zone points (SMS1): the box, and the
          // optional email beside it, come only with a number whose market is not open (OBW2).
          box: await page.locator("#portal-consent").isVisible(),
          email: await page.locator("#portal-email").isVisible(),
        }).toEqual({
          label,
          number: true,
          name: 0,
          box: false,
          email: false,
        });
        expect(await waysIn(page), `${label} on load`).toEqual({
          hrefs: [],
          codes: 0,
        });
        await page.getByRole("button", { name: words.continue }).click();
        await expect
          .poll(() => page.locator("#missing").innerText())
          .toBe(words.missingNumber);
        expect(await waysIn(page), `${label} with nothing typed`).toEqual({
          hrefs: [],
          codes: 0,
        });
        // A number that is not one never opens anything.
        await page.locator("#portal-number").fill("+1555");
        await page.getByRole("button", { name: words.continue }).click();
        await expect
          .poll(() => page.locator("#missing").innerText())
          .toBe(words.missingNumber);
        expect(await waysIn(page), `${label} with no real number`).toEqual({
          hrefs: [],
          codes: 0,
        });
        // A real number: its market, read on our server, brings the box and the email beside it
        // where it is not open to them, and nothing more where it is.
        await page.locator("#portal-number").fill("+12025550143");
        await expect
          .poll(
            async () => ({
              box: await page.locator("#portal-consent").isVisible(),
              email: await page.locator("#portal-email").isVisible(),
            }),
            { message: `${label} with a number` }
          )
          .toEqual({ box: state === "waitlist", email: state === "waitlist" });
        await context.close();
        /* oxlint-enable eslint/no-await-in-loop */
      }
    }
    showing = "open";
  }, 120_000);

  // The founder, 2026-11-26 (SMS1): "just a sms to be onboarded". The line under the number says a
  // text will be sent only where one can be; Continue sends it; the code step asks the six digits,
  // says a wrong one and its tries left, and only the right one shows the way in.
  it("where a code by text is on, says a text will be sent, asks the code, and shows the way in only on the right one", async () => {
    codes = true;
    codeReply = { state: "sent", minutes: 10, resendSeconds: 30 };
    verifies.length = 0;
    try {
      for (const [profile, way] of [
        ["iPhone 13", words.openImessage],
        ["Pixel 7", words.openTelegram],
      ] as const) {
        for (const scheme of schemes) {
          /* oxlint-disable eslint/no-await-in-loop -- One device and theme at a time. */
          verifies.length = 0;
          const { context, page, foreign, violations } = await open(
            profile,
            scheme
          );
          await expect
            .poll(() => page.locator("#code-notice").isVisible())
            .toBe(true);
          expect(await page.locator("#code-notice").innerText()).toBe(
            words.codeNotice
          );
          // The number step as a person meets it, the line that says a text will be sent under it.
          await settled(page);
          await page.screenshot({
            path: shots(`${profile.replaceAll(" ", "-")}-${scheme}-notice`),
            fullPage: true,
          });
          const asked = codeAsks.length;
          await signUp(page);
          await expect
            .poll(() => focusOf(page), {
              message: `${profile}: the code field`,
            })
            .toMatchObject({ id: "portal-code", shown: true });
          expect(codeAsks.length).toBe(asked + 1);
          expect(codeAsks.at(-1)).toMatchObject({ number: "+12025550143" });
          expect(await page.locator("#code-sent").innerText()).toBe(
            fill(words.codeSent, { number: "+12025550143", minutes: "10" })
          );
          expect(await waysIn(page), `${profile} at the code`).toEqual({
            hrefs: [],
            codes: 0,
          });
          await settled(page);
          await page.screenshot({
            path: shots(`${profile.replaceAll(" ", "-")}-${scheme}-code`),
            fullPage: true,
          });
          const atCode = await layoutOf(page);
          expect(atCode.scroll).toBeLessThanOrEqual(atCode.width);
          // A wrong code: its line and its tries left, and still no way in.
          await page.locator("#portal-code").fill("111111");
          await expect
            .poll(() => page.locator("#code-line").innerText())
            .toBe(fill(words.wrongCode, { left: "4" }));
          expect(await waysIn(page), `${profile} after a wrong code`).toEqual({
            hrefs: [],
            codes: 0,
          });
          // The right one, as a phone fills it from the text: the way in, at once, under the
          // fresh start tag the proved visit is kept under.
          await page.locator("#portal-code").fill(rightCode);
          const button = page.getByRole("link", { name: way, exact: true });
          await button.waitFor();
          expect(verifies.at(-1)).toMatchObject({
            code: rightCode,
            number: "+12025550143",
          });
          expect(
            [provedLinks.imessage?.ios, provedTelegram].includes(
              (await button.getAttribute("href")) ?? ""
            )
          ).toBe(true);
          await settled(page);
          await page.screenshot({
            path: shots(`${profile.replaceAll(" ", "-")}-${scheme}-proved`),
            fullPage: true,
          });
          expect(foreign).toEqual([]);
          expect(violations).toEqual([]);
          await context.close();
          /* oxlint-enable eslint/no-await-in-loop */
        }
      }
    } finally {
      codes = false;
    }
  }, 120_000);

  // The cold check's iMessage finding: the proved visit is kept under the fresh start tag, so the
  // iPhone's tap on the button whose line is its yes must name that tag, or it is never kept.
  it("after the right code, an iPhone's tap on the iMessage button names the proved visit, and is kept", async () => {
    codes = true;
    codeReply = { state: "sent", minutes: 10, resendSeconds: 30 };
    verifies.length = 0;
    taps.length = 0;
    try {
      const { context, page } = await open("iPhone 13", "light");
      await signUp(page);
      await page.locator("#portal-code").waitFor();
      await page.locator("#portal-code").fill(rightCode);
      const button = page.getByRole("link", { name: words.openImessage });
      await button.waitFor();
      expect(await button.getAttribute("href")).toBe(provedLinks.imessage?.ios);
      await button.click().catch(() => undefined);
      await expect.poll(() => taps.length).toBe(1);
      expect(taps).toEqual([
        { start: provedStart, watch: prepared.watch, button: "imessage" },
      ]);
      await context.close();
    } finally {
      codes = false;
    }
  }, 60_000);

  // The cold check's no-text finding: a text that never arrives (carrier filtering) left only "Send
  // a new code", so a person could never get in. After a new code the code step offers the chat's
  // own proof, which texts nothing (SMS4); where no new code can go, past the number's hour or any
  // other limit, the server says so and the page goes on by that proof at once (SMS14).
  it("offers the chat's own proof on the code step once a new code went, and goes on by it at once where none can go", async () => {
    codes = true;
    try {
      for (const [profile, scheme, resent] of [
        ["Pixel 7", "light", { state: "sent", minutes: 10, resendSeconds: 30 }],
        [
          "Desktop Chrome",
          "light",
          { state: "sent", minutes: 10, resendSeconds: 30 },
        ],
      ] as const) {
        /* oxlint-disable eslint/no-await-in-loop -- One device and answer at a time. */
        codeReply = { state: "sent", minutes: 10, resendSeconds: 30 };
        const { context, page } = await open(profile, scheme);
        await signUp(page);
        await page.locator("#portal-code").waitFor();
        const skip = page.getByRole("button", { name: words.skipCode });
        // The first code may yet come: no other way is pressed on them before they ask again.
        expect(await skip.isVisible()).toBe(false);
        codeReply = resent;
        await page.getByRole("button", { name: words.resendCode }).click();
        await skip.waitFor();
        // Every animation run out, or let go where the step it belonged to went first.
        await page.evaluate(() =>
          Promise.allSettled(
            document.getAnimations().map((one) => one.finished)
          )
        );
        await page.screenshot({
          path: shots(
            `${profile.replaceAll(" ", "-")}-${scheme}-no-text-${resent.state}`
          ),
          fullPage: true,
        });
        const layout = await layoutOf(page);
        expect(layout.scroll).toBeLessThanOrEqual(layout.width);
        const before = starts.length;
        await skip.click();
        await expect.poll(() => starts.length).toBe(before + 1);
        if (profile === "Desktop Chrome") {
          await page.locator("#qr-codes svg").first().waitFor();
        } else {
          await page
            .getByRole("link", { name: words.openTelegram, exact: true })
            .waitFor();
        }
        expect(starts.at(-1)).toMatchObject({ number: "+12025550143" });
        expect(await page.locator("#code-step").isVisible()).toBe(false);
        await context.close();
        /* oxlint-enable eslint/no-await-in-loop */
      }
      // Past the number's hour a new code cannot go: no wait to sit out, the way in at once.
      codeReply = { state: "sent", minutes: 10, resendSeconds: 30 };
      const { context, page } = await open("Pixel 7", "dark");
      await signUp(page);
      await page.locator("#portal-code").waitFor();
      codeReply = { state: "no_text" };
      const before = starts.length;
      await page.getByRole("button", { name: words.resendCode }).click();
      await page
        .getByRole("link", { name: words.openTelegram, exact: true })
        .waitFor();
      expect(starts.length).toBe(before + 1);
      expect(await page.locator("#code-step").isVisible()).toBe(false);
      await context.close();
    } finally {
      codes = false;
      codeReply = { state: "sent", minutes: 10, resendSeconds: 30 };
    }
  }, 60_000);

  it("on a computer, asks the code the same way and fits its width", async () => {
    codes = true;
    codeReply = { state: "sent", minutes: 10, resendSeconds: 30 };
    try {
      for (const scheme of schemes) {
        /* oxlint-disable eslint/no-await-in-loop -- One theme at a time. */
        verifies.length = 0;
        const { context, page } = await open("Desktop Chrome", scheme);
        await signUp(page);
        await page.locator("#portal-code").waitFor();
        await settled(page);
        await page.screenshot({
          path: shots(`Desktop-Chrome-${scheme}-code`),
          fullPage: true,
        });
        const layout = await layoutOf(page);
        expect(layout.scroll).toBeLessThanOrEqual(layout.width);
        await page.locator("#portal-code").fill(rightCode);
        await page.locator("#qr-codes svg").first().waitFor();
        await context.close();
        /* oxlint-enable eslint/no-await-in-loop */
      }
    } finally {
      codes = false;
    }
  }, 60_000);

  it("where no code can be sent after all, goes on as before by the chat's own proof (SMS4)", async () => {
    codes = true;
    codeReply = { state: "no_text" };
    try {
      const { context, page } = await open("Pixel 7", "light");
      const before = starts.length;
      await signUp(page);
      await page
        .getByRole("link", { name: words.openTelegram, exact: true })
        .waitFor();
      expect(starts.length).toBe(before + 1);
      expect(await page.locator("#code-step").isVisible()).toBe(false);
      await context.close();
    } finally {
      codes = false;
      codeReply = { state: "sent", minutes: 10, resendSeconds: 30 };
    }
  }, 30_000);

  // A number no text reaches, and every limit, go on by the chat's own proof (SMS14): the only
  // wait the page says is its own code's resend gap.
  it("says a code asked for too soon on the form", async () => {
    codes = true;
    try {
      for (const [reply, said] of [
        [
          { state: "wait", seconds: 20 },
          fill(words.codeWait, { seconds: "20" }),
        ],
      ] as const) {
        /* oxlint-disable eslint/no-await-in-loop -- One answer at a time. */
        codeReply = reply;
        const { context, page } = await open("iPhone 13", "light");
        await signUp(page);
        await expect
          .poll(() => page.locator("#missing").innerText())
          .toBe(said);
        expect(await waysIn(page)).toEqual({ hrefs: [], codes: 0 });
        await context.close();
        /* oxlint-enable eslint/no-await-in-loop */
      }
    } finally {
      codes = false;
      codeReply = { state: "sent", minutes: 10, resendSeconds: 30 };
    }
  }, 30_000);

  // The cold check's accessibility finding (ob-a11y, OBW8): after Continue the form stepped out
  // while its button held focus, so focus fell to the page's body and nothing said the links had
  // come. Now focus lands on the first thing of what appears, a polite announcer says it, and the
  // Tab key goes on from there in the page's order, on a phone and a computer alike.
  it("after Continue, moves focus to the first thing of the way in that appears, announces it, and tabs on in the page's order", async () => {
    showing = "open";
    // Each device: where focus lands, what is said, how Continue is pressed, and the way in the
    // Tab key reaches next (the iPhone's button after its consent line's own links).
    for (const [profile, landsOn, said, how, reaches] of [
      [
        "iPhone 13",
        "imessage-consent",
        words.openImessage,
        "tap",
        "go-imessage",
      ],
      ["Pixel 7", "go-telegram", words.openTelegram, "tap", undefined],
      [
        "Desktop Chrome",
        "qr-lead",
        words.qrHeading,
        "enter",
        "go-telegram-desktop",
      ],
    ] as const) {
      /* oxlint-disable eslint/no-await-in-loop -- One device at a time, on one browser. */
      const { context, page } = await open(profile, "light");
      // The announcer is on the page from the start, as a live region must be to be heard.
      const fromTheStart = await page.getByRole("status").count();
      await page.locator("#portal-number").fill("+12025550143");
      await (how === "enter"
        ? page.locator("#portal-number").press("Enter")
        : page.getByRole("button", { name: words.continue }).click());
      await expect
        .poll(() => focusOf(page), { message: `${profile}: where focus lands` })
        .toMatchObject({ id: landsOn, shown: true });
      expect(fromTheStart, `${profile}: the announcer`).toBe(1);
      await expect
        .poll(() => announced(page), { message: `${profile}: said` })
        .toBe(said);
      expect(await page.locator("#portal-number").isVisible()).toBe(false);
      const order = await tabStopsAfterFocus(page, 4);
      expect(order.length, `${profile}: stops`).toBe(4);
      expect(
        reaches === undefined || order.includes(reaches),
        `${profile}: the way in among the next stops`
      ).toBe(true);
      expect(await tabbed(page, 4), `${profile}: the Tab key's order`).toEqual(
        order
      );
      await context.close();
      /* oxlint-enable eslint/no-await-in-loop */
    }
  }, 120_000);

  it("announces what is missing and marks the number, then where the market is not open, focuses and announces the box and the waitlist's message", async () => {
    showing = "waitlist";
    try {
      for (const profile of [
        "iPhone 13",
        "Pixel 7",
        "Desktop Chrome",
      ] as const) {
        /* oxlint-disable eslint/no-await-in-loop -- One device at a time, on one browser. */
        const { context, page } = await open(profile, "light");
        await expect
          .poll(() => page.locator("#portal-country").inputValue())
          .toBe("US");
        await page.getByRole("button", { name: words.continue }).click();
        await expect
          .poll(() => announced(page), { message: `${profile}: the number` })
          .toBe(words.missingNumber);
        expect(await focusOf(page)).toMatchObject({ id: "portal-number" });
        const invalid = () =>
          page
            .locator("#portal-number,#portal-email")
            .evaluateAll((fields) =>
              fields.map((one) => one.getAttribute("aria-invalid"))
            );
        expect(await invalid(), `${profile}: the number marked`).toEqual([
          "true",
          null,
        ]);
        await page.locator("#portal-number").fill("+12025550188");
        await page.getByRole("button", { name: words.continue }).click();
        await expect
          .poll(() => announced(page), { message: `${profile}: the box` })
          .toBe(words.needsConsent);
        expect(await focusOf(page)).toMatchObject({ id: "portal-consent" });
        expect(await invalid(), `${profile}: none marked`).toEqual([
          null,
          null,
        ]);
        await page.locator("#portal-consent").check();
        await page.getByRole("button", { name: words.continue }).click();
        // No email given, so the line promises none (SMS1).
        const joined = words.joinedListPlain;
        await expect
          .poll(() => announced(page), { message: `${profile}: joined` })
          .toBe(joined);
        await expect
          .poll(() => focusOf(page), {
            message: `${profile}: where focus lands`,
          })
          .toMatchObject({ id: "done-text", shown: true });
        expect(await page.locator("#done-text").innerText()).toBe(joined);
        await context.close();
        /* oxlint-enable eslint/no-await-in-loop */
      }
    } finally {
      showing = "open";
    }
  }, 120_000);

  it("fits every phone's width in light and dark, holds its contrast, and loads nothing from anywhere else", async () => {
    for (const profile of ["iPhone 13", "Pixel 7", "Galaxy S8"] as const) {
      for (const scheme of schemes) {
        /* oxlint-disable eslint/no-await-in-loop -- One device and theme at a time, on one browser. */
        const { context, page, foreign, violations } = await open(
          profile,
          scheme
        );
        const way =
          profile === "iPhone 13" ? words.openImessage : words.openTelegram;
        await page.screenshot({
          path: shots(`${profile.replaceAll(" ", "-")}-${scheme}-form`),
          fullPage: true,
        });
        const before = await layoutOf(page);
        await signUp(page);
        await page.getByRole("link", { name: way, exact: true }).waitFor();
        const layout = await layoutOf(page);
        await page.screenshot({
          path: shots(`${profile.replaceAll(" ", "-")}-${scheme}`),
          fullPage: true,
        });
        await context.close();
        /* oxlint-enable eslint/no-await-in-loop */
        for (const seen of [before, layout]) {
          expect(seen.scroll, `${profile} ${scheme}`).toBeLessThanOrEqual(
            seen.width
          );
          expect(seen.background).toBe(
            scheme === "dark" ? "rgb(21, 19, 17)" : "rgb(250, 242, 225)"
          );
          expect(seen.body).toBeGreaterThanOrEqual(7);
          expect(seen.muted).toBeGreaterThanOrEqual(4.5);
          expect(seen.title).toBeGreaterThanOrEqual(28);
        }
        expect(foreign).toEqual([]);
        expect(violations).toEqual([]);
      }
    }
  }, 120_000);

  it("on an iPhone, sends the number and no name on Continue, then texts the line with the visit's tag and says they are in", async () => {
    taps.length = 0;
    const { context, page, violations } = await open("iPhone 13", "light");
    await signUp(page);
    const button = page.getByRole("link", { name: words.openImessage });
    await button.waitFor();
    const href = (await button.getAttribute("href")) ?? "";
    expect(href).toBe(links.imessage?.ios);
    expect(href).toContain(encodeURIComponent(`(ref ${ref})`));
    const sent = starts.at(-1);
    expect(sent).toMatchObject({
      number: "+12025550143",
      device: "ios",
      consent: false,
    });
    expect(sent?.name).toBeUndefined();
    expect(sent?.email).toBeUndefined();
    expect(sent?.invite).toBeUndefined();
    // Continue is no tap on the button the consent line names (OBW6).
    expect(taps).toEqual([]);
    // The form is done: its fields step out once the way in is shown.
    expect(await page.locator("#portal-number").isVisible()).toBe(false);
    // The consent line names the button, with the terms as a link above it (critic L1).
    await expect
      .poll(() => page.locator("#consent-plain").isVisible())
      .toBe(true);
    expect(
      await page.getByRole("link", { name: words.termsLabel }).count()
    ).toBe(1);
    expect(
      await page.getByRole("link", { name: words.useTelegram }).isVisible()
    ).toBe(true);
    await button.click().catch(() => undefined);
    // That button's tap, and only it, says which button it was, for our server to keep its line.
    await expect.poll(() => taps.length).toBe(1);
    expect(taps).toEqual([
      { start: prepared.start, watch: prepared.watch, button: "imessage" },
    ]);
    // Said by the page's one announcer, and focused, since the button that had focus steps out
    // (OBW8; it was an assertive alert inside a region that appeared with it, so often unheard).
    const verified = fill(words.verifiedPlain, { app: "Messages" });
    await page
      .locator("#done-text")
      .filter({ hasText: "Messages" })
      .waitFor({ timeout: 10_000 });
    expect(await page.locator("#done-text").innerText()).toBe(verified);
    await expect.poll(() => announced(page)).toBe(verified);
    expect(await focusOf(page)).toMatchObject({ id: "done-text", shown: true });
    expect(violations).toEqual([]);
    await context.close();
  }, 60_000);

  it("on an iPhone, a tap on Use Telegram instead names Telegram, never the iMessage button whose line is a yes", async () => {
    taps.length = 0;
    const { context, page } = await open("iPhone 13", "light");
    // The chat app's link leaves the page; the browser never follows it here.
    await context.route(/^https:\/\/t\.me\//u, (link) => link.abort("aborted"));
    await signUp(page);
    const other = page.getByRole("link", { name: words.useTelegram });
    await other.waitFor();
    expect(await other.getAttribute("href")).toBe(telegram);
    await other.click().catch(() => undefined);
    await expect.poll(() => taps.length).toBe(1);
    expect(taps).toEqual([
      { start: prepared.start, watch: prepared.watch, button: "telegram" },
    ]);
    await context.close();
  }, 60_000);

  it("with script off, shows its own line and no form that could not be sent (OBW7)", async () => {
    if (!browser) throw new Error("no browser");
    for (const profile of ["iPhone 13", "Pixel 7", "Desktop Chrome"] as const) {
      /* oxlint-disable eslint/no-await-in-loop -- One device at a time. */
      const context = await browser.newContext({
        ...devices[profile],
        javaScriptEnabled: false,
      });
      const page = await context.newPage();
      await page.goto(`${origin}/`);
      // What the form shows, as rendered: the page's own line and nothing else.
      expect({
        profile,
        number: await page.locator("#portal-number").isVisible(),
        continues: await page
          .getByRole("button", { name: words.continue })
          .isVisible(),
        shown: (await page.locator("#form").innerText()).trim(),
        ways: await waysIn(page),
      }).toEqual({
        profile,
        number: false,
        continues: false,
        shown: words.unavailable,
        ways: { hrefs: [], codes: 0 },
      });
      expect(words.unavailable).not.toMatch(/isn't open/u);
      await context.close();
      /* oxlint-enable eslint/no-await-in-loop */
    }
  }, 60_000);

  it("says a number that is not one, and offers no way in for it", async () => {
    const { context, page } = await open("iPhone 13", "dark");
    await page.locator("#portal-number").fill("+1555");
    await expect
      .poll(() => page.locator("#line").innerText())
      .toBe(words.invalid);
    expect(
      await page.getByRole("link", { name: words.openImessage }).count()
    ).toBe(0);
    await context.close();
  }, 30_000);

  it("on an invite's page, names who sent it, and carries the invite on Continue", async () => {
    const { context, page } = await open(
      "Pixel 7",
      "light",
      "/i/inv-abcdefghjkmn"
    );
    await expect
      .poll(() => page.locator("#line").innerText())
      .toBe(fill(words.invited, { inviter: "Dhruv" }));
    await signUp(page);
    await page
      .getByRole("link", { name: words.openTelegram, exact: true })
      .waitFor();
    expect(starts.at(-1)?.invite).toBe("inv-abcdefghjkmn");
    await context.close();
  }, 30_000);

  it("where the market is not open to them, puts them on the waitlist behind its box, with the email they chose to add, and shows no chat link at any step", async () => {
    showing = "waitlist";
    try {
      for (const profile of ["iPhone 13", "Desktop Chrome"] as const) {
        /* oxlint-disable eslint/no-await-in-loop -- One device at a time. */
        const { context, page } = await open(profile, "light");
        await page.locator("#portal-number").fill("+12025550188");
        await expect
          .poll(() => page.locator("#line").innerText())
          .toBe(fill(words.waitlist, { country: "United States" }));
        await expect
          .poll(() => page.locator("#consent-box").isVisible())
          .toBe(true);
        await signUp(page, {
          number: "+12025550188",
          email: "yash@example.com",
        });
        await expect
          .poll(() => page.locator("#missing").innerText())
          .toBe(words.needsConsent);
        expect(await waysIn(page), `${profile} before the box`).toEqual({
          hrefs: [],
          codes: 0,
        });
        await page.locator("#portal-consent").check();
        await page.getByRole("button", { name: words.continue }).click();
        await page
          .locator("#done-text")
          .filter({ hasText: "waitlist" })
          .waitFor({ timeout: 10_000 });
        expect(await page.locator("#done-text").innerText()).toBe(
          words.joinedListEmail
        );
        expect(starts.at(-1)).toMatchObject({
          number: "+12025550188",
          email: "yash@example.com",
          consent: true,
        });
        expect(starts.at(-1)?.name).toBeUndefined();
        expect(await waysIn(page), `${profile} on the list`).toEqual({
          hrefs: [],
          codes: 0,
        });
        await context.close();
        /* oxlint-enable eslint/no-await-in-loop */
      }
    } finally {
      showing = "open";
    }
  }, 60_000);

  it("on a computer, shows both QR codes once the form is whole, each read back as the link the visit was given", async () => {
    for (const profile of ["Desktop Chrome", "Desktop Safari"] as const) {
      for (const scheme of schemes) {
        /* oxlint-disable eslint/no-await-in-loop -- One computer and theme at a time. */
        const { context, page, foreign, violations } = await open(
          profile,
          scheme
        );
        expect(await page.locator("#qr-codes svg").count()).toBe(0);
        await signUp(page);
        await page.locator("#qr-codes svg").nth(1).waitFor();
        const order = await page
          .locator("#qr-codes svg")
          .evaluateAll((drawn) =>
            drawn.map((code) => code.getAttribute("data-app"))
          );
        const read = {
          telegram: await readDrawn(page, "telegram"),
          imessage: await readDrawn(page, "imessage"),
        };
        const layout = await layoutOf(page);
        await page.screenshot({
          path: shots(`${profile.replaceAll(" ", "-")}-${scheme}`),
          fullPage: true,
        });
        const mac = await page
          .getByRole("link", { name: words.openMessagesMac })
          .isVisible();
        const desktop = await page
          .getByRole("link", { name: words.openTelegramDesktop })
          .isVisible();
        const textLine = await page.locator("#qr-text").innerText();
        await context.close();
        /* oxlint-enable eslint/no-await-in-loop */
        expect(read).toEqual({ telegram, imessage: imessageCode });
        expect(order).toEqual(
          profile === "Desktop Safari"
            ? ["imessage", "telegram"]
            : ["telegram", "imessage"]
        );
        expect(mac).toBe(profile === "Desktop Safari");
        expect(desktop).toBe(true);
        expect(textLine).toBe(fill(words.qrTextLine, { line, ref }));
        expect(layout.scroll).toBeLessThanOrEqual(layout.width);
        expect(foreign).toEqual([]);
        expect(violations).toEqual([]);
      }
    }
  }, 120_000);

  it("calls nothing but its own routes", () => {
    const routes = new Set(calls.map((call) => call.split(" ")[1]));
    expect(
      [...routes].filter(
        (route) =>
          !/^\/(?:$|i\/|portal\/|icon\.svg|favicon|brand\/dot\.webp$)/u.test(
            route ?? ""
          )
      )
    ).toEqual([]);
  });
});

function fill(text: string, values: Readonly<Record<string, string>>) {
  return Object.entries(values).reduce(
    (filled, [key, value]) => filled.replaceAll(`{{${key}}}`, value),
    text
  );
}
