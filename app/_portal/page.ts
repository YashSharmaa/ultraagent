/**
 * The sign-up page (design 1.2, decision FI1), as server-rendered HTML with one small script of our
 * own (P5; decision TV1): the mobile number alone, on every device, and Continue (the founder,
 * 2026-11-26; SMS1, superseding OBW1's name and email); three plain examples and the trust line
 * below the form (critic D8). Where a code by text proves the number, the line under it says a text
 * will be sent, Continue sends it, and the next step asks the six digits; only the right code shows
 * the way into the chat (on a computer both QR codes for the phone, TV2), where the number's market
 * is open to them, or puts the proved number on the waitlist, where it is not, with an email only if
 * they add one beside the box (OBW2). Where no code can be sent, Continue shows the way in as before
 * and the chat's own share-number button proves the number (SMS4). It opens no session and sets no
 * cookie. Next's client runtime is about 100 kB alone, which is the page's whole budget, so no React
 * runs here: every line the page says is in this HTML, the script only shows, hides and fills it,
 * and the policy allows that one script and that one stylesheet by their hashes, our own origin for
 * its calls, and nothing from anywhere else.
 *
 * The same HTML serves `/` and every `/i/<invite>`: the script reads the invite from the address, so
 * a link preview that fetches one learns nothing about it. No link into a chat is in the HTML.
 */
import controlPlane from "@config/control-plane";
import { accountCopy } from "@config/copy";
import {
  arrowSvg,
  furDotHtml,
  iconLinks,
  markSvg,
  nameSvg,
  workingSvg,
  worldColours,
} from "@core/brand/page";
import { portalCopySchema } from "@core/portal/copy";
import { dialCodeOf } from "@core/portal/number";
import { fillName } from "@core/turn/entry";
import { publicWebOrigin } from "@shared/environment/origin";
import { portalScriptSource } from "./script";
import type { ScriptWords } from "./script";
import { portalStyle } from "./style";

/** Every line the page can say, with the product's name in it. */
function pageWords() {
  return portalCopySchema.parse(
    JSON.parse(fillName(controlPlane, JSON.stringify(controlPlane.copy.portal)))
  );
}

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function flagOf(code: string) {
  return String.fromCodePoint(
    ...Array.from(
      code.toUpperCase(),
      (char) => 0x1f1e6 - 65 + char.charCodeAt(0)
    )
  );
}

/**
 * Every country a market names, as the list shows it: its flag and calling code, in the order of
 * its name. The same file the gate reads, since a market's countries change only by a deploy.
 */
function countryOptions() {
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  const codes = new Set(
    Object.values(controlPlane.markets).flatMap((market) => market.countries)
  );
  return [...codes]
    .flatMap((code) => {
      const dial = dialCodeOf(code);
      return dial === undefined
        ? []
        : [{ code, dial, name: names.of(code) ?? code }];
    })
    .toSorted((one, other) => one.name.localeCompare(other.name));
}

/** This deployment's own privacy policy (`app/trust/privacy`), the page the record links to. */
const ownPrivacy = "/trust/privacy";

/** The consent line above the button, naming it, with the terms as a link (critic L1). */
function consentLine(
  words: ReturnType<typeof pageWords>,
  line: string,
  terms: string
) {
  const filled = line
    .replaceAll("{{button}}", words.openImessage)
    .replaceAll("{{terms}}", words.termsLabel);
  const [before = "", after = ""] = filled.split(words.termsLabel);
  return `${escaped(before)}<a href="${escaped(terms)}">${escaped(words.termsLabel)}</a>${escaped(after)}`;
}

/**
 * Where the Terms and the privacy policy are, as links, on a way in with no consent line (ruling
 * R10): Telegram's and a computer's. Led by the same sentences the iMessage block says, what
 * happens to what they write, no training where the market promises it (shown by `noTraining`,
 * the span's id) and stop any time, so the chat's "Same as on the site" is true on every way in
 * (OB-3).
 */
function policiesHtml(
  words: ReturnType<typeof pageWords>,
  terms: string,
  privacy: string,
  noTraining: string
) {
  const links = new Map([
    [
      "{{terms}}",
      `<a href="${escaped(terms)}">${escaped(words.termsLabel)}</a>`,
    ],
    [
      "{{privacy}}",
      `<a href="${escaped(privacy)}">${escaped(words.noticeLabel)}</a>`,
    ],
  ]);
  const html = words.policiesLine
    .split(/(\{\{terms\}\}|\{\{privacy\}\})/u)
    .map((piece) => links.get(piece) ?? escaped(piece))
    .join("");
  return `<p class="type-caption muted">${escaped(words.processing)} <span id="${noTraining}" hidden>${escaped(words.noTraining)} </span>${escaped(words.stopAnyTime)} ${html}</p>`;
}

/** The page's HTML for an invite's link or the landing: the same form on every device (OBW1). */
export function portalPage(input: {
  readonly invite: boolean;
  /**
   * This deployment's address a phone opens, so a pasted link's preview finds its picture. With
   * none, the preview names no picture, never one on a fixed address.
   */
  readonly origin?: string | undefined;
}) {
  const words = pageWords();
  const name = escaped(controlPlane.product.name);
  // The Terms and the privacy policy are this deployment's own pages: whoever runs the code
  // serves people from their own deployment, never from the landing site (OSS5).
  const terms = controlPlane.pages.terms;
  const policies = (noTraining: string) =>
    policiesHtml(words, terms, ownPrivacy, noTraining);
  const scriptWords: ScriptWords = {
    waiting: words.waiting,
    greenBubble: words.greenBubble,
    gotTelegram: words.gotTelegram,
    verified: words.verified,
    verifiedPlain: words.verifiedPlain,
    waitlisted: words.waitlisted,
    declined: words.declined,
    qrTextLine: words.qrTextLine,
    qrIphone: words.qrIphone,
    qrAndroid: words.qrAndroid,
    openImessage: words.openImessage,
    openTelegram: words.openTelegram,
    qrHeading: words.qrHeading,
    missingNumber: words.missingNumber,
    needsConsent: words.needsConsent,
    joinedListEmail: words.joinedListEmail,
    joinedListPlain: words.joinedListPlain,
    codeSent: words.codeSent,
    wrongCode: words.wrongCode,
    codeGone: words.codeGone,
    codeShort: words.codeShort,
    codeWait: words.codeWait,
    busy: words.busy,
    held: words.held,
    denied: words.denied,
  };
  // A data block is never run, and `<` is written so no line can close it.
  const data = JSON.stringify(scriptWords).replaceAll("<", "\\u003c");
  const options = countryOptions()
    .map(
      (country) =>
        `<option value="${country.code}">${flagOf(country.code)} ${escaped(country.dial)}</option>`
    )
    .join("");
  const examples = words.examples
    .map((example) => `<li class="example">${escaped(example)}</li>`)
    .join("");
  const robots = input.invite
    ? '<meta name="robots" content="noindex, nofollow">'
    : "";
  // Soft daylight (face round, FCS5 and FCS21 to FCS26): the name in the landing page's capitals,
  // split round the orange fur dot, as the heading; the form in one column, every step arriving by
  // the settle easing when the script shows it; the things people ask as a chat's lines on a
  // frosted card; and the dot settling once the message that proves the number has come in. The
  // DOM order is the reading order; on a computer the name moves to the foot, as large as the
  // landing page leaves it.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="${worldColours.light.ground}" media="(prefers-color-scheme: light)"><meta name="theme-color" content="${worldColours.dark.ground}" media="(prefers-color-scheme: dark)"><title>${name}</title><meta name="description" content="${escaped(words.heading)}">${robots}${iconLinks}${sharePreview(name, escaped(words.heading), input.origin)}<style>${portalStyle}</style></head><body><div class="frame portal"><div class="top rise">${markSvg()}</div><main class="sheet">
<h1 class="name"><span class="sr">${name}</span>${nameSvg()}${furDotHtml("name-dot")}</h1>
<div class="column gap-8">
<header class="rise r1"><p class="lede">${escaped(words.heading)}</p></header>
<div class="rise r2"><div id="form" class="gap-5">
<div class="preparing" aria-hidden="true">${workingSvg()}</div>
<div id="in-app" class="alert step" role="alert" hidden>${escaped(words.inAppBrowser)}</div>
<div aria-live="polite" class="gap-2 status"><p id="line" class="type-body step" hidden></p><p id="waiting" class="type-supporting-body muted waiting step" hidden>${workingSvg()}<span>${escaped(words.waiting)} <span id="waiting-hint"></span></span></p><button id="again" type="button" class="button outline step" hidden><span id="again-expired">${escaped(words.expired)}</span><span id="again-failed" hidden>${escaped(words.busy)}</span></button></div>
<div id="fields" class="gap-4"><div class="gap-2"><label class="type-label" for="portal-number">${escaped(words.numberLabel)}</label><div class="row"><span class="select"><select id="portal-country" class="field" aria-label="${escaped(words.numberLabel)}"><option value="">+</option>${options}</select></span><input id="portal-number" class="field" type="tel" inputmode="tel" autocomplete="tel" required aria-describedby="code-notice"></div><p id="code-notice" class="type-caption muted step" hidden>${escaped(words.codeNotice)}</p></div>
<div id="waitlist-extra" class="gap-4 step" hidden><div id="consent-box" class="row check"><input id="portal-consent" type="checkbox"><label class="type-supporting-body" for="portal-consent">${escaped(words.waitlistConsent)}</label></div>
<div class="gap-2"><label class="type-label" for="portal-email">${escaped(words.emailOptionalLabel)}</label><input id="portal-email" class="field" type="email" inputmode="email" autocomplete="email" maxlength="254" aria-describedby="portal-email-hint"><p id="portal-email-hint" class="type-caption muted">${escaped(words.emailHint)}</p></div></div>
<p id="missing" class="type-supporting-body step" hidden></p>
<button id="continue" type="button" class="button primary">${escaped(words.continue)}${arrowSvg}</button></div>
<div id="code-step" class="gap-4 step" hidden><p id="code-sent" class="type-supporting-body" tabindex="-1"></p><div class="gap-2"><label class="type-label" for="portal-code">${escaped(words.codeLabel)}</label><input id="portal-code" class="field" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7" aria-describedby="code-line"></div>
<p id="code-line" class="type-supporting-body step" hidden></p>
<button id="check-code" type="button" class="button primary">${escaped(words.continue)}${arrowSvg}</button>
<p class="row"><button id="resend-code" type="button" class="type-supporting-body link">${escaped(words.resendCode)}</button><button id="change-number" type="button" class="type-supporting-body link">${escaped(words.changeNumber)}</button></p>
<p><button id="skip-code" type="button" class="type-supporting-body link" hidden>${escaped(words.skipCode)}</button></p></div>
<div id="open" class="gap-3 step" hidden>
<div id="imessage" class="gap-3" hidden><p id="imessage-consent" class="type-supporting-body muted consent" tabindex="-1"><span id="consent-attest" hidden>${consentLine(words, words.consentAttest, terms)}</span><span id="consent-plain">${consentLine(words, words.consentPlain, terms)}</span> ${escaped(words.processing)} <span id="no-training" hidden>${escaped(words.noTraining)} </span>${escaped(words.stopAnyTime)} <a href="${escaped(ownPrivacy)}">${escaped(words.noticeLabel)}</a></p><a id="go-imessage" class="button primary">${escaped(words.openImessage)}${arrowSvg}</a><p class="type-caption muted">${escaped(words.refNote)}</p></div>
<div id="telegram" class="gap-3" hidden><a id="go-telegram" class="button primary">${escaped(words.openTelegram)}${arrowSvg}</a><p class="type-caption muted">${escaped(words.nameFromTelegram)} <span id="need-telegram" hidden>${escaped(words.needTelegram)}</span></p>${policies("no-training-telegram")}</div>
<div id="qr" class="gap-4" hidden><p id="qr-lead" class="type-supporting-body muted" tabindex="-1"><span id="no-phone-both" hidden>${escaped(words.noSmartphone)}</span><span id="no-phone-telegram" hidden>${escaped(words.noSmartphoneTelegram)}</span></p><h2 id="qr-heading" class="type-card-title" hidden>${escaped(words.qrHeading)}</h2><div id="qr-codes" class="codes"></div><a id="go-telegram-desktop" class="button outline" hidden>${escaped(words.openTelegramDesktop)}${arrowSvg}</a><div id="mac" class="gap-2" hidden><a id="go-messages-mac" class="button outline">${escaped(words.openMessagesMac)}${arrowSvg}</a><p class="type-caption muted">${escaped(words.macWarning)}</p></div><p id="qr-text" class="type-caption muted" hidden></p>${policies("no-training-qr")}</div>
<a id="use-telegram" class="type-supporting-body link" hidden>${escaped(words.useTelegram)}</a>
</div>
<p id="team-pass" class="type-caption muted" hidden>${escaped(words.teamPass)}</p>
<noscript><p class="type-supporting-body">${escaped(words.unavailable)}</p></noscript>
</div><div id="done" class="done" hidden>${furDotHtml("settled")}<div id="done-text" class="alert" tabindex="-1"></div></div>
<p id="announce" class="sr" role="status" aria-live="polite" aria-atomic="true"></p></div>
</div>
<section aria-labelledby="portal-examples" class="examples card rise r3"><h2 id="portal-examples" class="type-card-title">${escaped(words.examplesHeading)}</h2><ul>${examples}</ul></section>
</main>
<footer class="foot rise r4"><p>${escaped(words.personal)}</p><p><a href="/trust">${escaped(words.trustLink)}</a></p><p><a href="/status">${escaped(words.statusLink)}</a></p><p><a href="/account/signin">${escaped(accountCopy.signInLink)}</a></p></footer>
</div><script type="application/json" id="portal-words">${data}</script><script>${portalScriptSource}</script></body></html>`;
}

/**
 * What a pasted link shows (FCS43): the name, the page's one line and the share picture made with
 * the mark (`/brand/share.jpg`), on this deployment's own address; where it has none, no picture.
 * An invite's link is the same page, so its preview says nothing of the invite. Meta tags only:
 * the page fetches nothing for them.
 */
function sharePreview(name: string, line: string, origin: string | undefined) {
  const words = `<meta property="og:type" content="website"><meta property="og:site_name" content="${name}"><meta property="og:title" content="${name}"><meta property="og:description" content="${line}">`;
  if (origin === undefined)
    return `${words}<meta name="twitter:card" content="summary">`;
  const picture = escaped(new URL("/brand/share.jpg", origin).href);
  return `${words}<meta property="og:image" content="${picture}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${name}"><meta name="twitter:card" content="summary_large_image">`;
}

async function sha256Of(text: string) {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

/**
 * The policy the page is served under: its one script and its one stylesheet by their hashes, our
 * own icon, calls back to our own origin only, and no frame, form, base or anything else.
 */
export async function portalPolicy() {
  const [script, style] = await Promise.all([
    sha256Of(portalScriptSource),
    sha256Of(portalStyle),
  ]);
  return `default-src 'none'; script-src 'sha256-${script}'; style-src 'sha256-${style}'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

/**
 * The page for a request: never stored by anything between, no referrer to the chat app it opens,
 * and an invite's link kept out of every index. Nothing of the request is read: every device gets
 * the same form (OBW1).
 */
export async function portalResponse(where: { readonly invite: boolean }) {
  const html = portalPage({ invite: where.invite, origin: publicWebOrigin() });
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": await portalPolicy(),
    "cache-control": "no-store, no-transform",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
  });
  if (where.invite) headers.set("x-robots-tag", "noindex, nofollow");
  return new Response(html, { headers });
}
