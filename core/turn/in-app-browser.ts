/**
 * Whether a connect link was opened in a browser inside another app (decision OIB1), read from the
 * browser's own user agent: a published string, read as code, never words read for a meaning.
 * Google refuses a sign-in from an embedded browser (its `disallowed_useragent`), and in any of
 * them the person is rarely signed in, so a link opened in one shows one step, to open it in Chrome
 * or Safari, and starts nothing. Pure.
 *
 * Three readings, each a vendor's own published marker: an app that names itself in its browser's
 * agent (Telegram's, Facebook's, Instagram's, LINE's, WeChat's, LinkedIn's, Snapchat's, TikTok's);
 * Android's WebView, which carries `; wv)` (Chrome's own and its Custom Tabs never do); and an
 * iPhone or iPad page with WebKit and no `Safari/` token, which is a bare WKWebView (Safari, its
 * view inside apps, Chrome, Firefox, Edge and the rest on iOS all carry it). Anything else, or no
 * agent at all, is a real browser, and the sign-in goes on as before.
 */

/** Where the browser runs, as far as opening the same link in a real one goes. */
export type InAppPlatform = "android" | "ios" | "other";

/** Apps that name themselves in their own browser's user agent. */
const namedInApp =
  /Telegram|\bFBAN\/|\bFBAV\/|\bFB_IAB\/|\bInstagram\b|\bLine\/\d|\bMicroMessenger\/|\bLinkedInApp\b|\bSnapchat\b|\bmusical_ly_|\bBytedanceWebview\//u;

/** More than any real browser's agent: the rest is not read. */
const mostChars = 1024;

/** The platform an in-app browser runs on, or undefined for a real browser or no agent at all. */
export function inAppBrowserOf(
  userAgent: string | null | undefined
): InAppPlatform | undefined {
  const agent = (userAgent ?? "").slice(0, mostChars);
  if (agent.trim() === "") return undefined;
  const platform: InAppPlatform = /\bAndroid\b/u.test(agent)
    ? "android"
    : /\b(?:iPhone|iPad|iPod)\b/u.test(agent)
      ? "ios"
      : "other";
  if (namedInApp.test(agent)) return platform;
  if (platform === "android" && /;\s?wv\)/u.test(agent)) return platform;
  if (
    platform === "ios" &&
    /\bAppleWebKit\//u.test(agent) &&
    !/\bSafari\//u.test(agent)
  ) {
    return platform;
  }
  return undefined;
}

/**
 * An address that asks the phone to open the same https link in a real browser, where the platform
 * has one: Android's intent for Chrome, and iOS's for Safari. Undefined elsewhere, or for anything
 * that is not https, so only the copy step is shown.
 */
export function openInBrowserOf(address: string, platform: InAppPlatform) {
  const https = "https://";
  if (!address.startsWith(https)) return undefined;
  const rest = address.slice(https.length);
  if (platform === "android") {
    return `intent://${rest}#Intent;scheme=https;package=com.android.chrome;end`;
  }
  if (platform === "ios") return `x-safari-https://${rest}`;
  return undefined;
}
