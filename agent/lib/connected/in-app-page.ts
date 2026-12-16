/**
 * The one step a connect link shows in a browser inside another app (decision OIB1): open it in
 * Chrome or Safari, where they are signed in. Telegram opens a link in its own browser, where Google
 * refuses to sign anyone in (`disallowed_useragent`) and nobody is signed in anyway, so the founder's
 * link went to Google's refusal page and was used up there (2026-11-24). This page starts no
 * sign-in and spends nothing: it shows the link in a field with a Copy button, and an "Open in
 * browser" button where the phone can open it in a real one (Android's intent for Chrome, iOS's for
 * Safari). The Google and other providers' links (`agent/channels/connect.ts`) and the apps' links
 * (`agent/lib/apps/connection/connect.ts`) both answer with it, for a sign-in link only: a key is
 * typed on our own page, which works anywhere.
 *
 * The page's one script is fixed text, allowed by its hash and nothing else, and copies the field.
 */
import { createHash } from "node:crypto";
import controlPlane from "@config/control-plane";
import { brandName } from "@core/brand/mark";
import { arrowSvg, worldShortPage } from "@core/brand/page";
import type { InAppPlatform } from "@core/turn/in-app-browser";
import { openInBrowserOf } from "@core/turn/in-app-browser";

/** Copies the link's field, and says so on the button; with no clipboard, selects it. */
const copyScript =
  '(function(){var b=document.getElementById("copy"),f=document.getElementById("link");if(!b||!f)return;b.addEventListener("click",function(){f.focus();f.select();var done=function(){b.textContent=b.getAttribute("data-done")};var old=function(){try{document.execCommand("copy");done()}catch(e){}};if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(f.value).then(done,old)}else{old()}})})();';

const scriptHash = createHash("sha256").update(copyScript).digest("base64");

/** The quiet second button, beside the page's one action. */
const quietButton =
  ".body button.quiet{background:transparent;color:var(--ink);box-shadow:inset 0 0 0 1px var(--line-strong)}.body button.quiet:hover{background:color-mix(in srgb,var(--sunk) 82%,transparent)}";

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * The page, for the link at `address` (the one they tapped, at our own public address) and the
 * provider's or app's name. `address` undefined still shows the step, with no field to copy.
 */
export function inAppPage(input: {
  readonly name: string;
  readonly address: string | undefined;
  readonly platform: InAppPlatform;
}) {
  const words = controlPlane.copy.connect.inApp;
  const fill = (text: string) => text.replaceAll("{{provider}}", input.name);
  const open =
    input.address === undefined
      ? undefined
      : openInBrowserOf(input.address, input.platform);
  const action =
    open === undefined
      ? ""
      : `<p><a class="button" href="${escaped(open)}">${escaped(words.openButton)}${arrowSvg}</a></p>`;
  const field =
    input.address === undefined
      ? ""
      : `<p><label for="link">${escaped(words.field)}</label><input id="link" type="url" readonly value="${escaped(input.address)}" autocomplete="off" autocapitalize="off" spellcheck="false"></p><p><button type="button" id="copy" class="quiet" data-done="${escaped(words.copied)}">${escaped(words.copyButton)}</button></p>`;
  const heading = fill(words.heading);
  return new Response(
    worldShortPage({
      title: heading,
      heading,
      body: `<p>${escaped(fill(words.body))}</p>${action}${field}${input.address === undefined ? "" : `<script>${copyScript}</script>`}`,
      productName: brandName(controlPlane),
      style: quietButton,
    }),
    {
      status: 200,
      headers: {
        "cache-control": "no-store, no-transform",
        "referrer-policy": "no-referrer",
        "x-robots-tag": "noindex, nofollow",
        "x-content-type-options": "nosniff",
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash}'; form-action 'none'; base-uri 'none'`,
      },
    }
  );
}
