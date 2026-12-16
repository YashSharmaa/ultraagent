/**
 * Where a connect link lands, and the one fixed address per provider that the vendor sends
 * anyone back to: `/connect/google/callback`, and since wave 4 `/connect/microsoft/callback`,
 * `/connect/slack/callback` and `/connect/notion/callback`. A link preview fetches every link it
 * sees, so the link's GET shows a button and reads nothing, and only the button's POST opens
 * it: again, within its time, until a sign-in on it comes back (decision OIB2), since a browser
 * that could not sign in must not use it up. A browser inside another app, Telegram's own, gets
 * the one step to open it in Chrome or Safari instead, and starts nothing (OIB1). A link can be
 * forwarded, so what comes back from the vendor is held, sealed, and the last
 * page shows a code and the account it was: nothing reads through it until that code arrives in
 * the chat the link was sent to (decision FX15). A callback on one provider's address for an
 * attempt made for another is refused. Each press gives its browser a cookie, and its callback
 * finishes only in a browser carrying that press's cookie (decision OIB6): one loaded anywhere else,
 * a browser signed in to the owner's web account included, finishes nothing and spends nothing. See
 * `agent/lib/google-workspace/connect.ts`.
 *
 * A provider of the `key` kind (Affinity, 8G) has no vendor to send anyone to: its link's page is
 * a form that takes the key the person made at the vendor, posted to `/connect/key/<token>`, which
 * only opens behind our own TLS (decision IV3). The key is tried once at the vendor, and only then
 * held, sealed, as any grant is, until the code from the owner's chat arrives. It is never shown
 * again, never logged, and never reaches a model.
 */
import { createHash } from "node:crypto";
import { defineChannel, GET, POST } from "eve/channels";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { errorTagOf } from "@core/telemetry/sanitize";
import { brandName } from "@core/brand/mark";
import { arrowSvg, worldShortPage } from "@core/brand/page";
import { fillName } from "@core/turn/entry";
import { maskedChatOf } from "@core/rights/copy";
import { inAppBrowserOf } from "@core/turn/in-app-browser";
import { db } from "@db";
import { confirmByCode, shownCode } from "@db/services/confirmations";
import {
  connectLinkMinutes,
  connectLinkOwner,
  finishConnectAttempt,
  finishKeyAttempt,
  holdConnectorGrant,
  keyCheckMs,
  openConnectAttempt,
} from "@db/services/connectors";
import { chatOfUser } from "@db/services/messaging";
import { PortError } from "@core/ports/common";
import type { ConnectorProvider } from "@core/ports/connector";
import { connectorProviders, credentialKindOf } from "@core/ports/connector";
import { fileStores } from "@config/settings";
import { finishPickerWait } from "@db/services/destinations";
import {
  connectLinkAddressOf,
  fillProvider,
  isConnectorProvider,
  redirectUriOf,
} from "@agent/lib/google-workspace/connect";
import {
  pressCookieHeader,
  pressCookieOf,
} from "@agent/lib/connected/browser-cookie";
import { inAppPage } from "@agent/lib/connected/in-app-page";
import { webPersonOf } from "@agent/lib/account/web";
import { sendCodeLink } from "@agent/lib/messaging/code-button";
import { releaseConfirmedGrant } from "@agent/lib/messaging/link-codes";
import {
  acceptAppKey,
  openAppLink,
  showAppLink,
  verifyAppReturn,
} from "@agent/lib/apps/connection/connect";

const noStore = {
  "cache-control": "no-store, no-transform",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
};

const copy = () => controlPlane.copy.connect;

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function page(
  heading: string,
  paragraphs: readonly string[],
  options: {
    readonly button?: string;
    readonly status?: number;
    /** A link that does the next step for them, such as opening their chat with the code. */
    readonly link?: { readonly href: string; readonly label: string };
    /** The one field a key is typed into, and where it goes: our own page, never a chat. */
    readonly keyForm?: {
      readonly action: string;
      readonly label: string;
      readonly button: string;
    };
    /** A press's cookie cleared, on a callback's every answer (OIB6). */
    readonly headers?: Readonly<Record<string, string>>;
  } = {}
) {
  const form = options.keyForm
    ? `<form method="post" action="${escaped(options.keyForm.action)}"><p><label for="key">${escaped(options.keyForm.label)}</label><br><input id="key" name="key" type="password" required minlength="16" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false"></p><button type="submit">${escaped(options.keyForm.button)}</button></form>`
    : options.button
      ? `<form method="post"><button type="submit">${escaped(options.button)}</button></form>`
      : options.link
        ? `<p><a class="button" href="${escaped(options.link.href)}">${escaped(options.link.label)}${arrowSvg}</a></p>`
        : "";
  const body = paragraphs.map((text) => `<p>${escaped(text)}</p>`).join("");
  // Soft daylight (face round, FCS6): the mark, the heading, the words and the one action.
  return new Response(
    worldShortPage({
      title: heading,
      heading,
      body: `${body}${form}`,
      productName: brandName(controlPlane),
    }),
    {
      status: options.status ?? 200,
      headers: {
        ...noStore,
        "content-type": "text/html; charset=utf-8",
        // The button posts here, and this answers with a redirect to wherever the person agrees,
        // which a browser checks against `form-action` too. Only https goes.
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https:; base-uri 'none'",
        ...options.headers,
      },
    }
  );
}

/** The connect words with this provider's name in them, and the product's. */
const said = (words: string, provider: string) =>
  fillProvider(fillName(controlPlane, words), provider);
const heading = (provider: string) => said(copy().heading, provider);
const backToMessages = (
  words: string,
  provider: string,
  status = 200,
  headers?: Readonly<Record<string, string>>
) => page(heading(provider), [said(words, provider)], { status, headers });

/** What a key page says: where to make it, what it can reach, and the one field. */
function keyPage(
  token: string,
  provider: ConnectorProvider,
  chat: Parameters<typeof maskedChatOf>[0]
) {
  const words = copy();
  // Each key provider's own lines, where the copy has them (Affinity, then Granola, Linear and
  // GitHub, WA5); any other says where in general and nothing about reach.
  const where =
    new Map(Object.entries(words.keyWhere)).get(provider) ?? "in its settings";
  const reach = [new Map(Object.entries(words.keyReach)).get(provider)].flatMap(
    (line) => line ?? []
  );
  return page(
    heading(provider),
    [
      said(words.keyBody, provider)
        .replaceAll("{{chat}}", maskedChatOf(chat))
        .replaceAll("{{where}}", where),
      ...reach,
    ],
    {
      keyForm: {
        action: `/connect/key/${encodeURIComponent(token)}`,
        label: said(words.keyLabel, provider),
        button: said(words.keyButton, provider),
      },
    }
  );
}

/** The key a form sent, read from its body alone and never from an address. */
async function keyOfForm(request: Request) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) return undefined;
  const body = await request.text().catch(() => "");
  if (body.length > 4096) return undefined;
  const key = new URLSearchParams(body).get("key")?.trim();
  return key === undefined || key === "" ? undefined : key;
}

/**
 * A key typed on our own page: the link is spent, the key tried once at the vendor, and only a key
 * it took is held, sealed, for the code from the owner's chat (FX15), as a grant from a sign-in is.
 */
async function acceptKeyOf(request: Request, token: string) {
  const key = await keyOfForm(request);
  // Whose link it is, read before it is spent, since a spent link names no one.
  const owner = key
    ? await connectLinkOwner(token, new Date()).catch(() => undefined)
    : undefined;
  const opened = owner
    ? await openConnectAttempt(token, new Date()).catch((cause: unknown) => {
        console.error(`[connect] could not open: ${errorTagOf(cause)}`);
        return undefined;
      })
    : undefined;
  if (!opened || !owner || key === undefined) {
    return page(
      fillName(controlPlane, controlPlane.copy.webLink.goneHeading),
      [fillName(controlPlane, controlPlane.copy.webLink.goneBody)],
      { status: 410 }
    );
  }
  const provider = opened.provider;
  // A link this spent and that took no key ends here, so its state says so (CK15), and why
  // (CK21): "that key didn't work" only on the vendor's refusal, "I couldn't check that key" for
  // anything else, never a sign-in still in progress.
  const ended = (outcome: "refused" | "unchecked") =>
    finishKeyAttempt(opened, new Date(), outcome).catch((cause: unknown) => {
      console.error(`[connect] could not end a key link: ${errorTagOf(cause)}`);
    });
  if (!isConnectorProvider(provider) || credentialKindOf[provider] !== "key") {
    await ended("unchecked");
    return backToMessages(copy().failed, provider, 410);
  }
  try {
    const connector = productionComposition
      .stackFor(opened.market)
      .connectorFor(provider);
    if (!connector.acceptKey) {
      throw new PortError("connector.unsupported", "No key is taken here.");
    }
    const accepted = await connector.acceptKey(
      { key },
      {
        market: opened.market,
        signal: AbortSignal.timeout(keyCheckMs),
        correlationHash: opened.subjectHash,
      }
    );
    // Kept to what the link asked for, whatever the key could reach (CN3).
    const grant = {
      ...accepted,
      abilities: accepted.abilities.filter((ability) =>
        opened.abilities.includes(ability)
      ),
    };
    const held = await holdConnectorGrant({
      userId: owner.userId,
      provider,
      account: opened.account,
      subjectHash: opened.subjectHash,
      market: opened.market,
      grant,
      now: Date.now(),
    });
    const chat = await chatOfUser(db, owner.userId).catch(() => undefined);
    const fill = (words: string) =>
      said(words, provider)
        .replaceAll("{{chat}}", chat ? maskedChatOf(chat) : "yours")
        .replaceAll("{{code}}", shownCode(held.code))
        .replaceAll("{{minutes}}", String(held.minutes))
        .replaceAll("{{account}}", grant.accountShown ?? "");
    return page(
      fill(copy().confirmHeading),
      [
        fill(copy().confirmBody),
        ...(grant.accountShown ? [fill(copy().keyAccount)] : []),
        fill(copy().confirmWarning),
      ],
      { link: await sendCodeLink(chat?.channel, held.code, chat?.market) }
    );
  } catch (cause) {
    const refused =
      cause instanceof PortError && cause.code === "connector.unauthorized";
    await ended(refused ? "refused" : "unchecked");
    if (refused) return backToMessages(copy().keyRefused, provider, 401);
    console.error(`[connect] could not take a key: ${errorTagOf(cause)}`);
    return backToMessages(copy().failed, provider, 424);
  }
}

/** Back to the web account with what happened, for a browser that started there (FCO8). */
function toAccount(
  done: string,
  provider: string,
  headers?: Readonly<Record<string, string>>
) {
  return new Response(null, {
    status: 303,
    headers: {
      ...noStore,
      "referrer-policy": "same-origin",
      location: `/account?done=${done}&provider=${encodeURIComponent(provider)}`,
      ...headers,
    },
  });
}

/**
 * The cookie a press gives its browser (OIB6), named for that press's state, so two links pressed
 * in one browser each keep their own, and on `/connect` alone, where the press and every callback
 * are (a cookie's scope, not a route of its own). Its value is the one `openConnectAttempt` bound
 * the state to.
 */
const pressCookieScope = "/connect";
const pressCookieName = (state: string) =>
  `connect_press_${createHash("sha256").update(state).digest("hex").slice(0, 16)}`;
const pressCookie = (state: string, value: string, maxAgeSeconds: number) =>
  pressCookieHeader({
    name: pressCookieName(state),
    value,
    path: pressCookieScope,
    maxAgeSeconds,
  });

/**
 * Whether the browser coming back from the vendor is signed in as the link's own person (FCO8). It
 * proved their chat when it signed in, with the code the chat was sent, so the account it just
 * agreed to needs no second code: it is confirmed here, the one way a code confirms it. Asked only
 * once the callback carries the cookie of the press it finishes (OIB6), so it is the browser that
 * pressed and agreed, and never one made to load someone else's callback.
 */
async function signedInOwner(request: Request, userId: string) {
  const person = await webPersonOf(request.headers).catch(() => undefined);
  return person?.userId === userId;
}

/**
 * Whether the vendor sent the sign-in back because the person's company makes an admin approve our
 * app first: by protocol codes only, never words read for a meaning, and no word of a description
 * is kept or shown. Salesforce's `OAUTH_APPROVAL_ERROR_GENERIC` and `OAUTH_APP_BLOCKED` (B2SF10;
 * `access_denied` is not one, since a plain "Deny" sends it too, so it stays "Nothing was
 * connected"). Microsoft's `consent_required`, or Entra's AADSTS90094 or AADSTS90095 at the head
 * of the description, its codes for a grant that needs an admin and an admin approval asked for
 * (B2TEAMS7).
 */
function adminApprovalNeeded(
  provider: ConnectorProvider,
  query: URLSearchParams
) {
  const error = query.get("error");
  if (provider === "salesforce") {
    return (
      error === "OAUTH_APPROVAL_ERROR_GENERIC" || error === "OAUTH_APP_BLOCKED"
    );
  }
  if (provider !== "microsoft") return false;
  return (
    error === "consent_required" ||
    /^AADSTS(?:90094|90095)\b/u.test(query.get("error_description") ?? "")
  );
}

/**
 * A browser inside another app, for a provider that signs in at its vendor: the one step to open
 * the link in Chrome or Safari, where they are signed in (OIB1). It starts no sign-in and spends
 * nothing, so Google's refusal page is never reached from there and the link still works in the
 * browser they move to. Undefined for a real browser or a key provider, whose page is our own form.
 */
function inAppStep(
  request: Request,
  provider: ConnectorProvider,
  token: string
) {
  const platform = inAppBrowserOf(request.headers.get("user-agent"));
  if (platform === undefined || credentialKindOf[provider] === "key") {
    return undefined;
  }
  return inAppPage({
    name: controlPlane.copy.connect.providers[provider],
    address: connectLinkAddressOf(provider, token),
    platform,
  });
}

/**
 * One provider's fixed callback. What came back is good only for an attempt made for it, and only
 * in the browser that pressed for it (OIB6): without that press's cookie, or with another value in
 * it, nothing is finished, exchanged or confirmed, the signed-in shortcut is never reached, and the
 * press stays as it was for its own browser. Every answer clears the cookie it read.
 */
function callback(provider: ConnectorProvider) {
  return GET(`/connect/${provider}/callback`, async (request) => {
    const url = new URL(request.url);
    const state = url.searchParams.get("state") ?? "";
    const cleared = { "set-cookie": pressCookie(state, "", 0) };
    const browser = pressCookieOf(request, pressCookieName(state));
    const attempt =
      browser === undefined
        ? undefined
        : await finishConnectAttempt(state, browser, new Date()).catch(
            (cause: unknown) => {
              console.error(`[connect] could not finish: ${errorTagOf(cause)}`);
              return undefined;
            }
          );
    if (attempt?.provider !== provider) {
      return backToMessages(copy().failed, provider, 410, cleared);
    }
    const owner = await signedInOwner(request, attempt.userId);
    const code = url.searchParams.get("code");
    // Their company's admin has to approve the app first. Nothing was granted or recorded.
    if (!code && adminApprovalNeeded(provider, url.searchParams)) {
      return backToMessages(copy().adminNeeded, provider, 200, cleared);
    }
    // They said no at the vendor, or closed it. Nothing was granted, so nothing is recorded.
    if (!code) {
      return owner
        ? toAccount("declined", provider, cleared)
        : backToMessages(copy().declined, provider, 200, cleared);
    }
    try {
      const ctl = {
        market: attempt.market,
        signal: AbortSignal.timeout(10_000),
        correlationHash: attempt.subjectHash,
      };
      const exchanged = await productionComposition
        .stackFor(attempt.market)
        .connectorFor(provider)
        .exchange(
          {
            code,
            codeVerifier: attempt.verifier,
            redirectUri: redirectUriOf(provider),
          },
          ctl
        );
      // Kept to what the link asked for, whatever the vendor says it would allow (CN3).
      const grant = {
        ...exchanged,
        abilities: exchanged.abilities.filter((ability) =>
          attempt.abilities.includes(ability)
        ),
      };
      // Held until the chat it was sent to says so, and on the ledger then (`confirmLink`), with
      // what the link asked, so the chat can say which boxes were left unticked (OB-10).
      const held = await holdConnectorGrant({
        userId: attempt.userId,
        provider: attempt.provider,
        account: attempt.account,
        subjectHash: attempt.subjectHash,
        market: attempt.market,
        grant,
        asked: attempt.abilities,
        now: Date.now(),
      });
      if (owner) {
        const now = new Date();
        const confirmed = await confirmByCode(db, {
          userId: attempt.userId,
          code: held.code,
          now,
        });
        const released =
          confirmed.outcome === "confirmed"
            ? await releaseConfirmedGrant(confirmed.row, now)
            : undefined;
        if (!released) return toAccount("failed", provider, cleared);
        // Some boxes left unticked at the vendor: connected, with less than was asked (G5).
        const partial = attempt.abilities.some(
          (ability) => !grant.abilities.includes(ability)
        );
        return toAccount(partial ? "partial" : "connected", provider, cleared);
      }
      const chat = await chatOfUser(db, attempt.userId).catch(() => undefined);
      const fill = (words: string) =>
        said(words, provider)
          .replaceAll("{{chat}}", chat ? maskedChatOf(chat) : "yours")
          .replaceAll("{{code}}", shownCode(held.code))
          .replaceAll("{{minutes}}", String(held.minutes))
          .replaceAll("{{account}}", grant.accountShown ?? "");
      return page(
        fill(copy().confirmHeading),
        [
          fill(copy().confirmBody),
          ...(grant.accountShown ? [fill(copy().confirmAccount)] : []),
          fill(copy().confirmWarning),
        ],
        {
          link: await sendCodeLink(chat?.channel, held.code, chat?.market),
          headers: cleared,
        }
      );
    } catch (cause) {
      console.error(`[connect] could not exchange: ${errorTagOf(cause)}`);
      return owner
        ? toAccount("failed", provider, cleared)
        : backToMessages(copy().failed, provider, 424, cleared);
    }
  });
}

/**
 * Where Google's Picker sends someone back after a tap on a folder they pasted (field round 2,
 * DFO3). Its state is one we gave, once, for a while, and only the folder the link was set to is
 * taken; nothing here reads their Drive or keeps a token. Their next file goes there if their own
 * connection reaches it, and to our app's folder if not.
 */
const picked = GET(fileStores.pickerPath, async (request) => {
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  const ids = (url.searchParams.get("picked_file_ids") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  const done =
    state === "" || url.searchParams.has("error") || ids.length === 0
      ? undefined
      : await finishPickerWait({ state, picked: ids, now: new Date() }).catch(
          (cause: unknown) => {
            console.error(`[connect] picker: ${errorTagOf(cause)}`);
            return undefined;
          }
        );
  return done
    ? backToMessages(copy().done, "google")
    : backToMessages(copy().declined, "google", 410);
});

export default defineChannel({
  routes: [
    picked,
    // A return from the vendor only for a provider that signs in there: a key has none.
    ...connectorProviders
      .filter((provider) => credentialKindOf[provider] === "oauth")
      .map(callback),
    // Another app, through the connection service (the apps round, CMCMPCONN3): its inert link,
    // the press that starts the sign-in, a key typed on our own page (behind our own TLS only),
    // and the service's return, which only the browser that pressed can finish.
    GET("/connect/apps/link/:token", (request, { params }) =>
      showAppLink(params.token ?? "", request.headers.get("user-agent"))
    ),
    POST("/connect/apps/link/:token", (request, { params }) =>
      openAppLink(params.token ?? "", request.headers.get("user-agent"))
    ),
    POST("/connect/apps/key/:token", (request, { params }) =>
      acceptAppKey(request, params.token ?? "")
    ),
    GET("/connect/apps/verify", (request) => verifyAppReturn(request)),
    // The key a key page's form sent (IV3), which only opens behind our own TLS.
    POST("/connect/key/:token", (request, { params }) =>
      acceptKeyOf(request, params.token ?? "")
    ),
    // Says whose chat it connects to, so someone sent another person's link can tell, and spends
    // nothing: a link preview fetches it too.
    GET("/connect/link/:token", async (request, { params }) => {
      const owner = await connectLinkOwner(
        params.token ?? "",
        new Date()
      ).catch(() => undefined);
      const provider = owner?.provider ?? "google";
      const chat = owner
        ? await chatOfUser(db, owner.userId).catch(() => undefined)
        : undefined;
      if (!chat) {
        return page(
          fillName(controlPlane, controlPlane.copy.webLink.goneHeading),
          [fillName(controlPlane, controlPlane.copy.webLink.goneBody)],
          { status: 410 }
        );
      }
      if (
        isConnectorProvider(provider) &&
        credentialKindOf[provider] === "key"
      ) {
        return keyPage(params.token ?? "", provider, chat);
      }
      const inApp = isConnectorProvider(provider)
        ? inAppStep(request, provider, params.token ?? "")
        : undefined;
      if (inApp !== undefined) return inApp;
      return page(
        heading(provider),
        [
          said(copy().body, provider).replaceAll(
            "{{chat}}",
            maskedChatOf(chat)
          ),
          // Only Google's screen says so, because only Google's review has not happened.
          ...(provider === "google" ? [said(copy().unverified, provider)] : []),
          ...(provider === "notion"
            ? [said(copy().notionPages, provider)]
            : []),
        ],
        { button: said(copy().button, provider) }
      );
    }),
    POST("/connect/link/:token", async (request, { params }) => {
      // A key provider's link is spent by its form, never by a bare press (IV3).
      const owner = await connectLinkOwner(
        params.token ?? "",
        new Date()
      ).catch(() => undefined);
      if (
        owner &&
        isConnectorProvider(owner.provider) &&
        credentialKindOf[owner.provider] === "key"
      ) {
        const chat = await chatOfUser(db, owner.userId).catch(() => undefined);
        if (chat) return keyPage(params.token ?? "", owner.provider, chat);
      }
      // A press from a browser inside another app opens nothing and goes nowhere (OIB1).
      const inApp =
        owner && isConnectorProvider(owner.provider)
          ? inAppStep(request, owner.provider, params.token ?? "")
          : undefined;
      if (inApp !== undefined) return inApp;
      const opened = await openConnectAttempt(
        params.token ?? "",
        new Date()
      ).catch((cause: unknown) => {
        console.error(`[connect] could not open: ${errorTagOf(cause)}`);
        return undefined;
      });
      if (!opened) {
        return page(
          fillName(controlPlane, controlPlane.copy.webLink.goneHeading),
          [fillName(controlPlane, controlPlane.copy.webLink.goneBody)],
          { status: 410 }
        );
      }
      const provider = opened.provider;
      if (!isConnectorProvider(provider)) {
        return backToMessages(copy().failed, provider, 410);
      }
      try {
        const location = await productionComposition
          .stackFor(opened.market)
          .connectorFor(provider)
          .authorizeUrl(
            {
              state: opened.state,
              codeChallenge: opened.codeChallenge,
              redirectUri: redirectUriOf(provider),
              abilities: opened.abilities,
            },
            {
              market: opened.market,
              signal: AbortSignal.timeout(5000),
              correlationHash: opened.subjectHash,
            }
          );
        // This browser alone can bring the sign-in back (OIB6): its cookie, for the link's time.
        return new Response(null, {
          status: 303,
          headers: {
            ...noStore,
            location,
            "set-cookie": pressCookie(
              opened.state,
              opened.browser,
              connectLinkMinutes * 60
            ),
          },
        });
      } catch (cause) {
        console.error(`[connect] could not start: ${errorTagOf(cause)}`);
        return backToMessages(copy().failed, provider, 503);
      }
    }),
  ],
});
