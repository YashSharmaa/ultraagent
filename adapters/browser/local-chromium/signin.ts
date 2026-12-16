/**
 * "Keep me signed in", only when the person ticked it (decision BW14): one site's cookies and
 * `localStorage`, taken from a browser for the vault to seal, and put back into a later browser
 * before its first page loads. Never a whole profile: `persistProfile` stays refused here.
 *
 * Ported from browser-use (MIT), commit b49a68e4:
 *   browser_use/browser/watchdogs/storage_state_watchdog.py lines 250-266 (session cookies are
 *   saved with expires 0 or -1, which the protocol reads as already expired, so expires is left
 *   off for them on the way back in). Its merge (lines 324-346) is not taken: a sign-in is
 *   exported whole from the browser that holds it, so there is nothing to merge yet.
 * What changed: rewritten in TypeScript for Playwright's context API; narrowed to one origin, so a
 * site's sign-in never carries another site's cookies; `localStorage` is put back by a fixed
 * program that writes a key only where the page has none. Copyright (c) 2024 Gregor Zunic.
 * Modified. See THIRD_PARTY_NOTICES.md and licenses/browser-use-MIT.txt.
 */
import type { BrowserContext, Page } from "playwright-core";
import type { SignInState } from "@core/ports/browser";
import { BrowserRefusedError } from "@core/ports/browser";

const maxCookies = 200;
const maxItems = 200;
const maxValue = 16_384;

function originOf(address: string) {
  let parsed: URL;
  try {
    parsed = new URL(address);
  } catch {
    throw new BrowserRefusedError("that is not an address");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new BrowserRefusedError("only a web origin keeps a sign-in");
  }
  return parsed.origin;
}

/** One origin's sign-in, from what this browser holds now. */
export async function exportSignIn(
  context: BrowserContext,
  page: Page,
  address: string
): Promise<SignInState> {
  const origin = originOf(address);
  // Only the cookies a request to this origin would carry: never another site's.
  const cookies = (await context.cookies([origin]))
    .slice(0, maxCookies)
    .map((cookie) => ({
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path,
      expires: cookie.expires,
      httpOnly: cookie.httpOnly,
      secure: cookie.secure,
      sameSite: cookie.sameSite,
    }));
  const frame = page.frames().find((candidate) => {
    try {
      return new URL(candidate.url()).origin === origin;
    } catch {
      return false;
    }
  });
  const localStorage = frame
    ? await frame
        .evaluate(
          ({ most, longest }) => {
            const items: { name: string; value: string }[] = [];
            const store = window.localStorage;
            for (
              let at = 0;
              at < store.length && items.length < most;
              at += 1
            ) {
              const name = store.key(at);
              const value = name === null ? null : store.getItem(name);
              if (name !== null && value !== null && value.length <= longest) {
                items.push({ name, value });
              }
            }
            return items;
          },
          { most: maxItems, longest: maxValue }
        )
        .catch(() => [])
    : [];
  return { origin, cookies, localStorage };
}

/** Put a kept sign-in back, before any page of this browser loads. */
export async function restoreSignIn(
  context: BrowserContext,
  state: SignInState
) {
  const origin = originOf(state.origin);
  const host = new URL(origin).hostname;
  // A cookie for some other site in a kept state is not put back, whoever wrote it.
  const forThisSite = state.cookies.filter((cookie) => {
    const domain = cookie.domain.replace(/^\./u, "");
    return host === domain || host.endsWith(`.${domain}`);
  });
  await context.addCookies(
    forThisSite.slice(0, maxCookies).map((cookie) => ({
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path,
      httpOnly: cookie.httpOnly,
      secure: cookie.secure,
      sameSite: cookie.sameSite,
      expires:
        cookie.expires === 0 || cookie.expires === -1
          ? undefined
          : cookie.expires,
    }))
  );
  if (state.localStorage.length === 0) return;
  await context.addInitScript(
    ({ where, items }) => {
      if (window.location.origin !== where) return;
      for (const { name, value } of items) {
        if (window.localStorage.getItem(name) === null) {
          window.localStorage.setItem(name, value);
        }
      }
    },
    { where: origin, items: state.localStorage.slice(0, maxItems) }
  );
}
