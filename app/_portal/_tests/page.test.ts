/**
 * The sign-up page as server-rendered HTML with one small script of our own (P5; decision TV1): its
 * weight against the 100 kB budget, its policy against its own script and stylesheet, every element
 * the script reaches, every line from config with the product's name in it, and nothing from any
 * other origin. The page on a real phone, in light and dark, is `phone.test.ts`; on the real stack,
 * `pnpm test:e2e-portal`.
 */
import { createHash } from "node:crypto";
import { Script } from "node:vm";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { siteCopy } from "@config/copy";
import { landingSite } from "@config/settings";
import { portalCopySchema } from "@core/portal/copy";
import { fillName } from "@core/turn/entry";
import { portalPage, portalPolicy, portalResponse } from "../page";
import { portalScript, portalScriptSource } from "../script";
import { portalStyle } from "../style";

const words = portalCopySchema.parse(
  JSON.parse(fillName(controlPlane, JSON.stringify(controlPlane.copy.portal)))
);
const landing = portalPage({ invite: false });
const invited = portalPage({ invite: true });

const hashOf = (text: string) =>
  createHash("sha256").update(text).digest("base64");

/** Every id the script reads, written out from its own source. */
function idsTheScriptReads() {
  const source = String(portalScript);
  return [
    ...new Set(
      [
        ...source.matchAll(/(?:byId|show|say|point|onClick)\("([a-z-]+)"/gu),
      ].map(([, id = ""]) => id)
    ),
  ];
}

describe("the sign-up page's weight (P5, TV1)", () => {
  it("is well under 100 kB compressed, with its script and its stylesheet in it", () => {
    const gzipped = gzipSync(landing).length;
    // The HTML carries everything: no framework chunk, no web font, no other file but the icon.
    expect(gzipped).toBeLessThan(30 * 1024);
    expect(landing.length).toBeLessThan(120 * 1024);
    expect(gzipSync(portalScriptSource).length).toBeLessThan(8 * 1024);
  });

  it("asks nothing of any other origin, and loads no font and no framework", () => {
    // The Terms and the privacy policy are this deployment's own pages (OSS5): seven `<a>`s, the
    // Terms in each of the two consent lines and the policy beside them on iMessage's way in, and
    // both on Telegram's and a computer's (ruling R10), and nothing the page fetches. Nothing on
    // the page names another origin, the landing site's included.
    const toOwn = /<a href="\/trust\/(?:terms|privacy)">/gu;
    expect(landing.match(toOwn)).toHaveLength(7);
    expect(landing).not.toMatch(/(?:src|href)="(?:https?:)?\/\//u);
    expect(landing).not.toContain(landingSite.siteOrigin);
    expect(landing).not.toMatch(/\.woff2?|\/_next\//u);
    expect(landing).not.toContain("<script src");
  });

  it("names its share picture on this deployment's own address, and none where it has no address", () => {
    const own = portalPage({
      invite: false,
      origin: "https://app.example.com",
    });
    expect(own).toContain(
      '<meta property="og:image" content="https://app.example.com/brand/share.jpg">'
    );
    expect(landing).not.toContain("og:image");
    expect(landing).toContain('<meta property="og:title"');
  });
});

describe("the policy the page is served under", () => {
  it("allows exactly its own script and its own stylesheet, by their hashes", async () => {
    const policy = await portalPolicy();
    expect(landing).toContain(`<script>${portalScriptSource}</script>`);
    expect(landing).toContain(`<style>${portalStyle}</style>`);
    expect(policy).toContain(
      `script-src 'sha256-${hashOf(portalScriptSource)}'`
    );
    expect(policy).toContain(`style-src 'sha256-${hashOf(portalStyle)}'`);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("connect-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("unsafe");
  });

  it("is served with no cache, no referrer to the chat app, and an invite's link kept out of any index", async () => {
    const page = await portalResponse({ invite: true });
    expect(page.headers.get("cache-control")).toBe("no-store, no-transform");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(page.headers.get("content-security-policy")).toBe(
      await portalPolicy()
    );
    const html = await page.text();
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    // The invite's code is read by the script from the address, so the HTML says nothing of it.
    expect(html).not.toMatch(/inv-[a-z0-9]{12}/u);
    expect(landing).not.toContain('name="robots"');
  });

  it("links our own status page from its footer (cold audit 256)", () => {
    const footer = /<footer[\s\S]*?<\/footer>/u.exec(landing)?.[0] ?? "";
    expect(footer).toContain('href="/status"');
  });
});

describe("the page's elements and words", () => {
  it("has every element the script reaches, once", () => {
    const ids = idsTheScriptReads();
    expect(ids.length).toBeGreaterThan(25);
    const notOnce = [
      ...ids,
      "portal-words",
      "portal-number",
      "portal-email",
      "portal-code",
      "portal-consent",
    ].filter(
      (id) => landing.match(new RegExp(`id="${id}"`, "gu"))?.length !== 1
    );
    expect(notOnce).toEqual([]);
  });

  it("says every line from config with the product's name in it, and keeps the labels the tests find", () => {
    expect(landing).not.toContain("{{name}}");
    expect(landing).toContain(`<title>${controlPlane.product.name}</title>`);
    for (const line of [
      words.heading,
      words.openImessage,
      words.openTelegram,
      words.openTelegramDesktop,
      words.useTelegram,
      words.noSmartphone,
      words.refNote,
      words.continue,
      words.emailOptionalLabel,
      words.emailHint,
      words.codeNotice,
      words.codeLabel,
      words.resendCode,
      words.changeNumber,
      words.waitlistConsent,
      words.examplesHeading,
    ]) {
      expect(landing).toContain(line.replaceAll("'", "&#39;"));
    }
    expect(landing).toContain(
      `<label class="type-label" for="portal-number">${words.numberLabel}</label>`
    );
    expect(landing).toContain(`aria-label="${words.numberLabel}"`);
    // The consent line names the button it sits above, with the terms as a link (critic L1), and
    // says the tap starts a chat and points to the Terms, which say how it works: no code records
    // an agreement, so nobody is told they agree to them (copy-public-5; the founders' answer F8 of
    // 2026-11-19; ruling R10). The Terms and the privacy notice are this deployment's own pages,
    // never the landing site's (OSS5).
    const termsUrl = controlPlane.pages.terms;
    const privacyUrl = "/trust/privacy";
    expect(termsUrl).toBe("/trust/terms");
    expect(landing).toContain(
      `By tapping ${words.openImessage}, you start a chat with ${controlPlane.product.name}. Our <a href="${termsUrl}">${words.termsLabel}</a> say how it works.`
    );
    expect(landing).toContain(
      `By tapping ${words.openImessage}, you start a chat with ${controlPlane.product.name} and confirm you&#39;re 18 or older. Our <a href="${termsUrl}">${words.termsLabel}</a> say how it works.`
    );
    expect(landing).toContain(
      `<a href="${privacyUrl}">${words.noticeLabel}</a>`
    );
    expect(landing).not.toMatch(/counsel/iu);
    expect(landing).not.toMatch(/you agree to/iu);
    expect(landing).not.toMatch(/\{\{(?:button|terms)\}\}/u);
  });

  // Every way in links the Terms and the privacy policy, not only iMessage's (ruling R10; the cold
  // verifier's finding 2 of fix stage two): the Telegram block, which every Android phone and every
  // market that is Telegram first shows, and a computer's QR block, each say where both are, and
  // still never that a person agrees to them.
  it("links the Terms and the privacy policy on the Telegram way in and on a computer's, as on iMessage's", () => {
    const termsUrl = controlPlane.pages.terms;
    const privacyUrl = "/trust/privacy";
    // Each block runs to where the next way in starts.
    const blocks = {
      imessage: ['<div id="imessage"', '<div id="telegram"'],
      telegram: ['<div id="telegram"', '<div id="qr"'],
      qr: ['<div id="qr"', '<a id="use-telegram"'],
    } as const;
    for (const [id, [from, to]] of Object.entries(blocks)) {
      const block = landing.slice(landing.indexOf(from), landing.indexOf(to));
      expect({
        id,
        terms: block.includes(`<a href="${termsUrl}">${words.termsLabel}</a>`),
        privacy: block.includes(
          `<a href="${privacyUrl}">${words.noticeLabel}</a>`
        ),
        agrees: /agree/iu.test(block),
      }).toEqual({ id, terms: true, privacy: true, agrees: false });
    }
    // The link reads as the page it opens is titled.
    expect(words.noticeLabel).toBe("Privacy policy");
  });

  // OB-3: the Telegram chat's first bubble says "Same as on the site" before these sentences, so
  // every way in on the page says them, not the iPhone's alone: what happens to what they write,
  // no training where the market promises it (shown by the script), and stop any time.
  it("says what happens to what they write, no training and stop any time, on every way in", () => {
    const blocks = {
      imessage: ['<div id="imessage"', '<div id="telegram"', "no-training"],
      telegram: ['<div id="telegram"', '<div id="qr"', "no-training-telegram"],
      qr: ['<div id="qr"', '<a id="use-telegram"', "no-training-qr"],
    } as const;
    for (const [id, [from, to, training]] of Object.entries(blocks)) {
      const block = landing.slice(landing.indexOf(from), landing.indexOf(to));
      // Each block is there, between its neighbours.
      expect(block.startsWith(from)).toBe(true);
      expect({
        id,
        processing: block.includes(words.processing),
        noTraining: block.includes(`<span id="${training}" hidden>`),
        stop: block.includes(words.stopAnyTime),
      }).toEqual({ id, processing: true, noTraining: true, stop: true });
    }
  });

  // OB-12: a visit our server could not prepare says so on the same button that tries again.
  it("carries both of the way-to-start-again's lines, the failure's hidden until the script shows it", () => {
    const again = landing.slice(
      landing.indexOf('<button id="again"'),
      landing.indexOf("</button>", landing.indexOf('<button id="again"'))
    );
    expect(again).toContain(`<span id="again-expired">${words.expired}</span>`);
    expect(again).toContain(
      `<span id="again-failed" hidden>${words.busy}</span>`
    );
  });

  // The sign-up page's examples lead with work, as the site's words do (ruling R9; the design
  // review's finding 9; the fix stage, UIV10): the same asks as the landing page's moments, each a
  // tool that runs (inbox-triage, calendar-find-times, schedules-create in config/tools.ts).
  it("gives work asks as its examples, the landing page's own moments", () => {
    expect(words.examples).toEqual([
      "Anything urgent in my inbox?",
      "Find an hour for the board deck this week.",
      "Remind me to chase the invoice on Friday.",
    ]);
    const moments = siteCopy.moments.map((moment) => moment.ask);
    for (const ask of words.examples) {
      expect(landing).toContain(ask);
      expect(moments).toContain(ask);
    }
    expect(landing).not.toMatch(/\bmum\b|\bcafe\b|air purifiers/u);
  });

  // SITE-1 (ruling R9): the page's foot no longer calls it "personal"; it says what that meant,
  // one person's own number and memory, held by the trust guard as `portal.foot.personal`.
  it("says at its foot that it is tied to the person's number, without calling it personal", () => {
    const foot = /<footer[\s\S]*?<\/footer>/u.exec(landing)?.[0] ?? "";
    expect(foot).toContain(
      `Your ${controlPlane.product.name} is tied to your number and remembers what you tell it.`
    );
    expect(landing).not.toMatch(/\bpersonal\b/iu);
  });

  // The work examples run to two lines at 390 and ended on "week." and "Friday." alone (UIS6;
  // the site builder's captures, .h8-state/site/shots/r3): an example's last line keeps a word for company.
  it("never leaves an example's last word alone on its line", () => {
    const example =
      /(?:^|\})\.example\{([^}]*)\}/u.exec(portalStyle)?.[1] ?? "";
    expect(example).toContain("text-wrap:pretty");
  });

  // The founder, 2026-11-26 (SMS1, superseding OBW1's three fields): "just a sms to be onboarded",
  // with the name and the email asked in the chat. The number stays required on every device.
  it("asks the number alone, required, on every device, then the code; the email only beside the waitlist's box, optional", () => {
    for (const html of [landing, invited]) {
      expect(html).toMatch(/<div id="fields" class="gap-4">/u);
      expect(html).not.toContain('id="portal-name"');
      const at = [
        "portal-number",
        "code-notice",
        "waitlist-extra",
        "portal-email",
        "continue",
        "code-step",
        "portal-code",
      ].map((id) => html.indexOf(`id="${id}"`));
      expect(at.every((index) => index > 0)).toBe(true);
      expect(at).toEqual(at.toSorted((one, other) => one - other));
      expect(/<input id="portal-number"[^>]* required/u.test(html)).toBe(true);
      expect(/<input id="portal-email"[^>]* required/u.test(html)).toBe(false);
      // The email sits inside the waitlist's own block, hidden until the page shows the box.
      expect(html).toMatch(
        /<div id="waitlist-extra" class="gap-4 step" hidden>[\s\S]*id="portal-consent"[\s\S]*id="portal-email"/u
      );
      // A phone fills the code from the text it got, and the line that says a text will be sent
      // waits until the page knows one can be (SMS1).
      expect(html).toMatch(
        /<input id="portal-code"[^>]*autocomplete="one-time-code"/u
      );
      expect(html).toMatch(/<p id="code-notice"[^>]* hidden>/u);
    }
    expect(landing).toContain('type="email"');
    expect(words.emailOptionalLabel).toMatch(/optional/iu);
  });

  it("carries no way into a chat in its HTML, and no button that holds a place by message", () => {
    for (const html of [landing, invited]) {
      expect(html).not.toMatch(/t\.me\/|tg:\/\/|sms:|SMSTO:/u);
      expect(html).not.toMatch(/<a id="go-[a-z-]+"[^>]* href=/u);
      expect(html).not.toContain('id="go-hold"');
    }
    // The links come only from `start`'s answer for a whole form, never from what was prepared.
    expect(portalScriptSource).not.toMatch(
      /prepared\??\.(?:telegram|imessage|qr)\b/u
    );
    expect(portalScriptSource).toMatch(/links = started\.links/u);
  });

  it("lists every country a market names, by its flag and calling code, in the order of its name", () => {
    const options = [
      ...landing.matchAll(
        /<option value="([A-Z]{2})">[^<]* (\+\d+)<\/option>/gu
      ),
    ];
    expect(options.length).toBeGreaterThan(150);
    const india = options.find(([, code]) => code === "IN");
    expect(india?.[2]).toBe("+91");
  });

  // PT14: a channel is named only with positive proof that this deployment can open it. The visit's
  // iMessage line exists only where the iMessage door is open and gives a Linq line (`openApps`
  // in agent/channels/portal.ts); until the visit says so, the page names Telegram alone.
  it("names iMessage only once the visit shows a line for it, and Telegram alone before", () => {
    expect(landing).toContain('<span id="no-phone-both" hidden>');
    expect(portalScriptSource).toMatch(
      /const namesImessage\s*=\s*links !== undefined && imessage !== undefined;/u
    );
    expect(portalScriptSource).toMatch(
      /show\("no-phone-both",\s*namesImessage && namesTelegram\)/u
    );
  });

  // The same for Telegram (the fix stage, cold finding 6): the visit's bot link exists only where
  // the Telegram door is open and gives one, so until the visit carries it no app is named, and
  // a visit with an iMessage line alone names neither line's other app.
  it("names Telegram only once the visit carries its bot link, and no app before", () => {
    expect(landing).toContain('<span id="no-phone-telegram" hidden>');
    expect(portalScriptSource).toMatch(
      /const namesTelegram\s*=\s*links !== undefined && telegram !== undefined;/u
    );
    expect(portalScriptSource).toMatch(
      /show\("no-phone-telegram",\s*namesTelegram && !namesImessage\)/u
    );
  });

  it("runs as one function with nothing from outside it", () => {
    // It parses alone, and names no module, bundler or framework helper.
    expect(() => new Script(portalScriptSource)).not.toThrow();
    expect(portalScriptSource).not.toMatch(
      /\brequire\(|\bimport\b|__webpack|__vite|_jsx|React\b/u
    );
  });
});
