/**
 * The web account's screens (the face round, decisions FCO9 to FCO12), in the world's short page
 * (`core/brand/page.ts`): the mark, one heading, one sentence, one action. Sign in, the code, the
 * welcome, the account with what is connected, the disconnect confirm, and the ends (signed out, a
 * code run out or locked, too many tries, a market not open). Plain HTML and forms that post to our
 * own origin, no script, so a phone, a computer, a keyboard and a screen reader all take the same
 * path, and nothing here can run anyone else's code. Every word is `accountCopy`'s. The screens of
 * someone signed in (the welcome, the account, the disconnect confirm) carry the quiet nav beside
 * the mark (WEB-4); signing in, the code and the ends carry none.
 */
import controlPlane from "@config/control-plane";
import { accountCopy, agentAppsCopy, payMandatePageCopy } from "@config/copy";
import { brandName } from "@core/brand/mark";
import { arrowSvg, furDotHtml, worldShortPage } from "@core/brand/page";
import { connectorProviders } from "@core/ports/connector";
import { fillName } from "@core/turn/entry";
import { signedInChrome } from "./chrome";

/** What every screen here is sent with: never kept, never framed, never indexed, ours alone. */
export const accountHeaders = {
  "cache-control": "no-store, no-transform",
  // Not `no-referrer`: a browser then says `Origin: null` on a form, which is refused (proxy.ts).
  "referrer-policy": "same-origin",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "content-type": "text/html; charset=utf-8",
};

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** The product's name filled in, and any of the screen's own values. */
export function words(
  text: string,
  values: Readonly<Record<string, string>> = {}
) {
  return Object.entries(values).reduce(
    (done, [key, value]) => done.replaceAll(`{{${key}}}`, value),
    fillName(controlPlane, text)
  );
}

/**
 * The screens' own rules, after the kit's. The code is one wide field of large tabular digits, so
 * a phone's one-time-code AutoFill, a paste and a screen reader all meet one field. A list of what is
 * connected sits on hairlines, never in cards. A wrong code nudges the field sideways once, by
 * `--travel` (still under reduced motion), and the fur dot settles on a screen that is done.
 */
const accountRules = [
  ".body .hint{margin-top:.5rem;font-size:.875rem;line-height:1.45;color:var(--soft)}",
  ".body .error{margin-top:.625rem;font-size:.9375rem;line-height:1.45;color:var(--ink);font-weight:520;animation:arrive var(--move) var(--settle) backwards}",
  ".body input.code{height:4.5rem;padding-inline:0;text-align:center;font-size:2rem;font-weight:640;letter-spacing:.5em;text-indent:.5em;font-variant-numeric:tabular-nums;caret-color:var(--orange)}",
  ".body input.code::placeholder{color:color-mix(in srgb,var(--soft) 55%,transparent);letter-spacing:.5em}",
  ".body input[aria-invalid=true]{box-shadow:inset 0 0 0 1.5px var(--ink);animation:no 420ms var(--settle)}",
  "@keyframes no{20%{transform:translateX(calc(-7px * var(--travel)))}45%{transform:translateX(calc(6px * var(--travel)))}70%{transform:translateX(calc(-3px * var(--travel)))}}",
  ".body .quiet{display:inline-flex;width:auto;min-width:0;min-height:2.75rem;align-items:center;gap:.375rem;padding:0;margin:0;border:0;border-radius:.375rem;background:none;box-shadow:none;color:var(--soft);font:inherit;font-size:.9375rem;font-weight:520;text-decoration-line:underline;text-decoration-thickness:1px;text-underline-offset:.24em;text-decoration-color:color-mix(in srgb,currentColor 38%,transparent);cursor:pointer;transition:color var(--tap) var(--state),text-decoration-color var(--tap) var(--state)}",
  ".body .quiet:hover{background:none;color:var(--ink);text-decoration-color:currentColor}",
  ".body .quiet:active{transform:none}",
  ".body form.inline{display:inline;margin:0}",
  ".body p.again{margin-top:.25rem}",
  ".links{display:flex;flex-wrap:wrap;align-items:center;gap:0 1.5rem;margin-top:2rem}",
  ".links a{display:inline-flex;align-items:center;min-height:2.75rem;color:var(--soft);font-size:.9375rem;font-weight:520}",
  ".links a:hover{color:var(--ink)}",
  // A group's heading is Title type in Ink, with more room above it than below (design finding 5).
  ".body .label{font-size:1.1875rem;line-height:1.3;font-weight:600;letter-spacing:-.008em;color:var(--ink);margin-top:2.25rem}",
  ".body .label+form.first{margin-top:.25rem}",
  ".body .label+form.first+.list{margin-top:1.25rem}",
  ".list{margin-top:.5rem;border-top:1px solid var(--line)}",
  ".list li{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:1rem 0;border-bottom:1px solid var(--line);animation:arrive var(--arrive) var(--settle) backwards;animation-delay:calc(var(--i,2) * var(--stagger))}",
  ".list .what{min-width:0}",
  ".list li>.quiet,.list li>form{flex:none;white-space:nowrap;overflow-wrap:normal}",
  // A row's way forward (Connect, Add a key, Reconnect) is Ink at Label weight, a 44 px block, so
  // it reads as the action it is; Disconnect stays the quiet Ink soft words (design finding 6).
  ".list li>form .quiet{color:var(--ink);font-size:1rem;font-weight:600;padding-inline:.625rem;margin-inline:-.625rem;text-decoration-color:color-mix(in srgb,currentColor 45%,transparent)}",
  ".list .name{font-size:1.0625rem;line-height:1.3;font-weight:620;letter-spacing:-.006em}",
  ".list .allows{margin-top:.125rem;font-size:.875rem;line-height:1.45;color:var(--soft);text-wrap:pretty}",
  ".body .note{display:flex;align-items:center;gap:.75rem;padding:.875rem 1rem;border-radius:var(--radius);background:color-mix(in srgb,var(--sunk) 82%,transparent);color:var(--ink);font-size:.9375rem;line-height:1.45}",
  ".note .fur{width:1rem;height:1rem;animation:settle var(--arrive) var(--settle) .25s backwards}",
  ".body .small{font-size:.875rem;line-height:1.5;color:var(--soft)}",
  ".done{width:3.25rem;height:3.25rem;margin-bottom:.25rem;animation:settle 1.1s var(--settle) .15s backwards}",
  "@media (prefers-reduced-motion:reduce){.list li,.body .error{animation:none}.note .fur,.done{animation:dawn var(--arrive) var(--settle) backwards}}",
].join("");

/** One screen: a heading, what the caller wrote (already escaped), and the screen's own rules. */
function screen(input: {
  readonly title: string;
  readonly heading: string;
  readonly body: string;
  readonly status?: number;
  readonly headers?: Headers;
  /** The fur dot settling over the heading: this screen means something is done. */
  readonly done?: boolean;
  /** A signed-in screen: the dock and the menu, with Settings marked as the place they are in. */
  readonly signedIn?: boolean;
  /** A screen under that page (the welcome, the disconnect confirm): marked as its section. */
  readonly under?: boolean;
  /** Rules of this screen alone, after the account's (the one account page's, ACW2). */
  readonly style?: string;
}) {
  const headers = new Headers(accountHeaders);
  for (const [name, value] of input.headers ?? []) headers.append(name, value);
  return new Response(
    worldShortPage({
      title: words(input.title),
      heading: words(input.heading),
      body: input.body,
      productName: brandName(controlPlane),
      style: `${accountRules}${input.style ?? ""}`,
      above: input.done === true ? furDotHtml("done rise") : undefined,
      // A signed-in screen carries the dock and the menu (WD1, WD2): the account is Settings.
      chrome:
        input.signedIn === true
          ? signedInChrome("settings", input.under === true)
          : undefined,
    }),
    { status: input.status ?? 200, headers }
  );
}

const paragraph = (text: string, className?: string) =>
  `<p${className === undefined ? "" : ` class="${className}"`}>${escaped(text)}</p>`;

const button = (label: string) =>
  `<button type="submit">${escaped(label)}${arrowSvg}</button>`;

/** The number, and nothing else. What they typed comes back on an error, so it is not typed twice. */
export function signInScreen(input: {
  readonly typed?: string;
  readonly error?: string;
  readonly status?: number;
  readonly headers?: Headers;
}) {
  const error = input.error === undefined ? undefined : words(input.error);
  return screen({
    title: accountCopy.signInTitle,
    heading: accountCopy.signInHeading,
    status: input.status,
    headers: input.headers,
    body: [
      paragraph(words(accountCopy.signInBody)),
      `<form method="post" action="/account/signin" novalidate>`,
      `<div><label for="number">${escaped(accountCopy.numberLabel)}</label>`,
      `<input id="number" name="number" type="tel" inputmode="tel" autocomplete="tel" required maxlength="24" spellcheck="false" aria-describedby="number-hint${error === undefined ? "" : " number-error"}"${error === undefined ? "" : ' aria-invalid="true" autofocus'}${input.typed === undefined ? "" : ` value="${escaped(input.typed)}"`}>`,
      `<p id="number-hint" class="hint">${escaped(accountCopy.numberHint)}</p>`,
      error === undefined
        ? ""
        : `<p id="number-error" class="error" role="alert">${escaped(error)}</p>`,
      `</div>`,
      button(accountCopy.sendCode),
      `</form>`,
    ].join(""),
  });
}

/** The code: one field a phone fills from the message, and a way back for a new one. */
export function codeScreen(input: {
  readonly minutes: number;
  readonly error?: string;
  readonly status?: number;
  readonly headers?: Headers;
}) {
  const error = input.error === undefined ? undefined : words(input.error);
  return screen({
    title: accountCopy.codeHeading,
    heading: accountCopy.codeHeading,
    status: input.status,
    headers: input.headers,
    body: [
      paragraph(
        words(accountCopy.codeBody, { minutes: String(input.minutes) })
      ),
      `<form method="post" action="/account/code" novalidate>`,
      `<div><label for="code">${escaped(accountCopy.codeLabel)}</label>`,
      `<input id="code" class="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" required minlength="6" maxlength="7" pattern="[0-9 ]*" spellcheck="false" placeholder="······" autofocus${error === undefined ? "" : ' aria-invalid="true" aria-describedby="code-error"'}>`,
      error === undefined
        ? ""
        : `<p id="code-error" class="error" role="alert">${escaped(error)}</p>`,
      `</div>`,
      button(accountCopy.signIn),
      `</form>`,
      `<p class="again"><a class="quiet" href="/account/signin">${escaped(accountCopy.newCode)}</a></p>`,
    ].join(""),
  });
}

/** An end: a heading, one sentence, and the one way on. */
export function endScreen(input: {
  readonly title: string;
  readonly heading: string;
  readonly body: string;
  readonly link: { readonly href: string; readonly label: string };
  readonly status?: number;
  readonly headers?: Headers;
}) {
  return screen({
    title: input.title,
    heading: input.heading,
    status: input.status,
    headers: input.headers,
    body: [
      paragraph(input.body),
      `<p><a class="button" href="${escaped(input.link.href)}">${escaped(input.link.label)}${arrowSvg}</a></p>`,
    ].join(""),
  });
}

/** After a first sign-in with nothing connected: the one thing worth doing next, and a way past it. */
export function welcomeScreen() {
  return screen({
    title: accountCopy.welcomeTitle,
    heading: accountCopy.welcomeHeading,
    done: true,
    signedIn: true,
    under: true,
    body: [
      paragraph(words(accountCopy.welcomeBody)),
      `<form method="post" action="/account/connect"><input type="hidden" name="provider" value="google">${button(accountCopy.connectGoogle)}</form>`,
      `<p class="again"><a class="quiet" href="/account">${escaped(accountCopy.notNow)}</a></p>`,
    ].join(""),
  });
}

/** One account of a provider, as the list shows it. */
export interface ConnectedRow {
  readonly provider: string;
  readonly account: string;
  /** The provider's name, and the account's own name for it where there are several. */
  readonly name: string;
  readonly allows: string;
  readonly lapsed: boolean;
  /**
   * A lapsed account can be connected again here: the gate allows it and its address exists
   * (UIV2). Without that it gets no Reconnect, only the line saying so and the disconnect.
   */
  readonly reconnect: boolean;
}

/** A service this place can connect for them, as the list offers it (WEB-2). */
export interface OfferedRow {
  readonly provider: string;
  readonly name: string;
  /** What a first connection lets it do: its reading, and nothing more. */
  readonly allows: string;
  /** Connected with a key typed on a page of ours, not through the vendor's own page. */
  readonly byKey: boolean;
}

/** One app of "More apps", through the connection service (the apps round). */
export type { MoreAppRow } from "@agent/lib/apps/connection/connect";
import type { MoreAppRow } from "@agent/lib/apps/connection/connect";

/** The connect form a row posts: the provider, a quiet button, and the name for a screen reader. */
const connectForm = (input: {
  readonly provider: string;
  readonly account?: string;
  readonly label: string;
  readonly name: string;
}) =>
  `<form class="inline" method="post" action="/account/connect"><input type="hidden" name="provider" value="${escaped(input.provider)}">${input.account === undefined ? "" : `<input type="hidden" name="account" value="${escaped(input.account)}">`}<button class="quiet" type="submit">${escaped(input.label)}<span class="sr"> ${escaped(input.name)}</span></button></form>`;

/** A way out of a row (Disconnect, Delete): the quiet link's words, and its name for a reader. */
const quietLink = (href: string, label: string, name: string) =>
  `<a class="quiet" href="${escaped(href)}">${escaped(label)}<span class="sr"> ${escaped(name)}</span></a>`;

/** A row's way forward that opens a screen of its own (Change, Add): the row's outline action. */
const stepLink = (href: string, label: string, name: string) =>
  `<a class="step" href="${escaped(href)}">${escaped(label)}<span class="sr"> ${escaped(name)}</span></a>`;

/**
 * The line drawings a row leads with (ACW2), on a 24 grid at the arrow's 1.75 stroke, in the
 * text's colour. Our own, plain and generic: no vendor's logo is drawn or fetched (an app is a
 * monogram of its own name), so the page still asks nothing of another origin.
 */
const glyphs = {
  chat: '<path d="M4.75 6.75a2 2 0 0 1 2-2h10.5a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H11l-4.25 3.5v-3.5a2 2 0 0 1-2-2z"/>',
  mail: '<path d="M4.75 6.25h14.5v11.5H4.75z"/><path d="m5.25 7 6.75 5.5L18.75 7"/>',
  person:
    '<circle cx="12" cy="8.5" r="3.5"/><path d="M5.25 19.25c1.1-3.2 3.7-4.9 6.75-4.9s5.65 1.7 6.75 4.9"/>',
  phone:
    '<path d="M8.25 3.75h7.5a1.5 1.5 0 0 1 1.5 1.5v13.5a1.5 1.5 0 0 1-1.5 1.5h-7.5a1.5 1.5 0 0 1-1.5-1.5V5.25a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M11 17h2"/>',
  at: '<circle cx="12" cy="12" r="3.25"/><path d="M15.25 12v1.25a2.5 2.5 0 0 0 5 0V12a8.25 8.25 0 1 0-3.4 6.7"/>',
  link: '<path d="M10.25 13.75a3.5 3.5 0 0 0 4.95 0l3-3a3.5 3.5 0 0 0-4.95-4.95l-1 1"/><path d="M13.75 10.25a3.5 3.5 0 0 0-4.95 0l-3 3a3.5 3.5 0 0 0 4.95 4.95l1-1"/>',
} as const;

const glyph = (name: keyof typeof glyphs) =>
  `<span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${glyphs[name]}</svg></span>`;

/** An app's tile: the first letter of its own name, so no logo is fetched or copied. */
const monogram = (name: string) =>
  `<span class="icon letter" aria-hidden="true">${escaped((/[\p{L}\p{N}]/u.exec(name)?.[0] ?? "•").toUpperCase())}</span>`;

/** The chevron at the end of a row that goes somewhere. */
const chevron =
  '<svg class="chevron" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="m8 5 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** One row of a group: its tile, its name and line, and at most one action at its end. */
function row(input: {
  /** The row's tile; empty for a row that leads with words alone (the data group's). */
  readonly icon: string;
  readonly name: string;
  readonly line?: string;
  /** Escaped HTML under the line (the address to select). */
  readonly extra?: string;
  readonly tag?: string;
  readonly action?: string;
  /** What the row is, for a reader of the page's own tests and the lane: never shown. */
  readonly state?: string;
  readonly at: number;
}) {
  return `<li${input.state === undefined ? "" : ` data-state="${escaped(input.state)}"`} style="--i:${String(Math.min(input.at + 3, 8))}"><div class="lead">${input.icon}<div class="what"><p class="name">${escaped(input.name)}${input.tag === undefined ? "" : ` <span class="tag">${escaped(input.tag)}</span>`}</p>${input.line === undefined ? "" : `<p class="allows">${escaped(input.line)}</p>`}${input.extra ?? ""}</div></div>${input.action ?? ""}</li>`;
}

/** A group: its heading in Title type over its rows between hairlines. An empty group is left out. */
const group = (id: string, label: string, rows: readonly string[]) =>
  rows.length === 0
    ? ""
    : `<h2 class="label" id="${id}">${escaped(label)}</h2><ul class="list" aria-labelledby="${id}">${rows.join("")}</ul>`;

/** A chat the person can open from here (Telegram, iMessage where it is theirs). */
export interface ReachRow {
  readonly channel: string;
  /** The chat app's own name, the one vendor a person may see: the app they use. */
  readonly name: string;
}

/** Their details as the page shows them: what they asked to be called, the masked number, email. */
export interface DetailsView {
  readonly name: string | undefined;
  /** Masked (`maskedNumber`), or undefined where no number was proved. */
  readonly phone: string | undefined;
  readonly email: string | undefined;
}

/**
 * The one account page (the founder, 2026-11-26; ACW1 to ACW9): one quiet column of five groups.
 * How to reach me (their chats, and my own email address where they have one); their details;
 * every app they may connect here in one list, Google first, each with one action; privacy; and
 * their data (disconnect every app, delete the account). Every action is a link to a screen of its
 * own or a same-origin form; no group is shown empty; the near-black pill is on no row.
 */
export function accountScreen(input: {
  readonly chat: string;
  /** Their chats, in the order the door lists them. */
  readonly reach?: readonly ReachRow[];
  /** My own address for them (`<handle>.ua@<domain>`), where they have one. */
  readonly mail?: string | undefined;
  readonly details?: DetailsView;
  readonly rows: readonly ConnectedRow[];
  /** Every service offered here, Google among them, in the connectors' order: never one that is not. */
  readonly offered: readonly OfferedRow[];
  /**
   * Why nothing at all is offered, where nothing is: no address for a link to open on, or a place
   * where the gate allows nothing. Undefined while something is offered or connected.
   */
  readonly closed: "noAddress" | "notHere" | undefined;
  /** Other apps: theirs, in their state, then the ones offered here (the apps round). */
  readonly more?: readonly MoreAppRow[];
  /** AI apps connected to our MCP server for them (P3), each with its Disconnect. */
  readonly agentApps?: readonly AgentAppRow[];
  /**
   * Our MCP server's address, where the gate serves it to them (SXS2-C2-13): shown with how to
   * connect their own AI app, on a line that selects whole, as their agent's email address is.
   */
  readonly mcpAddress?: string | undefined;
  readonly note: string | undefined;
}) {
  let at = 0;
  const next = () => (at += 1);

  // Reach me: each chat opens through /account/chat, so no address of another origin is on the
  // page; my email address selects whole on one tap.
  const reach = [
    ...(input.reach ?? []).map((chat) =>
      row({
        icon: glyph("chat"),
        name: chat.name,
        line: accountCopy.reachChat,
        action: `<a class="go" href="/account/chat?via=${encodeURIComponent(chat.channel)}" aria-label="${escaped(`${accountCopy.reachChat}: ${chat.name}`)}">${chevron}</a>`,
        state: "chat",
        at: next(),
      })
    ),
    ...(input.mail === undefined
      ? []
      : [
          row({
            icon: glyph("mail"),
            name: accountCopy.mailName,
            extra: `<p class="address-line">${escaped(input.mail)}</p><p class="allows">${escaped(words(accountCopy.mailLine))}</p><p class="hint">${escaped(accountCopy.mailSelect)}</p>`,
            state: "mail",
            at: next(),
          }),
        ]),
  ];

  const details =
    input.details === undefined
      ? []
      : [
          row({
            icon: glyph("person"),
            name: accountCopy.nameLabel,
            line: input.details.name ?? accountCopy.notAdded,
            action: stepLink(
              "/account/name",
              input.details.name === undefined
                ? accountCopy.add
                : accountCopy.change,
              accountCopy.nameLabel
            ),
            state: "name",
            at: next(),
          }),
          ...(input.details.phone === undefined
            ? []
            : [
                row({
                  icon: glyph("phone"),
                  name: accountCopy.phoneLabel,
                  line: input.details.phone,
                  extra: `<p class="hint">${escaped(accountCopy.phoneLine)}</p>`,
                  state: "phone",
                  at: next(),
                }),
              ]),
          row({
            icon: glyph("at"),
            name: accountCopy.emailLabel,
            line: input.details.email ?? accountCopy.notAdded,
            action: stepLink(
              "/account/email",
              input.details.email === undefined
                ? accountCopy.add
                : accountCopy.change,
              accountCopy.emailLabel
            ),
            state: "email",
            at: next(),
          }),
        ];

  // Connections: one list, in the connectors' order (Google first), each provider either as what
  // they hold there or as the offer to connect it; then the other apps, theirs before the offers.
  const connections: string[] = [];
  for (const provider of connectorProviders) {
    const theirs = input.rows.filter((held) => held.provider === provider);
    for (const held of theirs) {
      const action =
        held.lapsed && held.reconnect
          ? connectForm({
              provider: held.provider,
              account: held.account,
              label: accountCopy.reconnect,
              name: held.name,
            })
          : quietLink(
              `/account/disconnect?provider=${encodeURIComponent(held.provider)}&account=${encodeURIComponent(held.account)}`,
              accountCopy.disconnect,
              held.name
            );
      connections.push(
        row({
          icon: monogram(held.name),
          name: held.name,
          tag: held.lapsed ? undefined : accountCopy.connected,
          line: !held.lapsed
            ? words(accountCopy.allows, { what: held.allows })
            : words(
                held.reconnect ? accountCopy.lapsed : accountCopy.lapsedNotHere,
                { provider: held.name }
              ),
          action,
          state: held.lapsed ? "lapsed" : "connected",
          at: next(),
        })
      );
    }
    // A key provider's action says how it connects ("Add a key"), so no row carries a third line.
    for (const offer of input.offered.filter(
      (each) => each.provider === provider
    )) {
      connections.push(
        row({
          icon: monogram(offer.name),
          name: offer.name,
          line: words(accountCopy.allows, { what: offer.allows }),
          action: connectForm({
            provider: offer.provider,
            label: offer.byKey ? accountCopy.connectByKey : accountCopy.connect,
            name: offer.name,
          }),
          state: "offered",
          at: next(),
        })
      );
    }
  }
  // Other apps: an app connected or waiting can be disconnected; one offered here, or signed out
  // there, can be connected (again). Each by its own name, the service in the middle never named.
  for (const app of input.more ?? []) {
    // A connected app says what any app here does, under its Connected tag, as ours say theirs.
    const line =
      app.state === "held"
        ? accountCopy.appHeld
        : app.state === "reconnect"
          ? accountCopy.appReconnect
          : accountCopy.appOffered;
    const action =
      app.state === "none" || app.state === "reconnect"
        ? `<form class="inline" method="post" action="/account/apps/connect"><input type="hidden" name="app" value="${escaped(app.app)}"><button class="quiet" type="submit">${escaped(app.byKey ? accountCopy.connectByKey : accountCopy.connect)}<span class="sr"> ${escaped(app.name)}</span></button></form>`
        : quietLink(
            `/account/apps/disconnect?app=${encodeURIComponent(app.app)}`,
            accountCopy.disconnect,
            app.name
          );
    connections.push(
      row({
        icon: monogram(app.name),
        name: app.name,
        tag: app.state === "active" ? accountCopy.connected : undefined,
        line: words(line),
        action,
        state: app.state === "none" ? "offered" : `app-${app.state}`,
        at: next(),
      })
    );
  }

  // AI apps connected to our MCP server: each by its own name and its host, and one Disconnect
  // that takes its access back at once (AGB-p3-5).
  const agentApps = [
    ...(input.agentApps ?? []).map(
      (agent) =>
        `<li style="--i:${String(Math.min(next() + 3, 8))}"><div class="lead">${monogram(agent.name)}<div class="what"><p class="name">${escaped(`${agent.name} (${agent.host})`)}</p><p class="allows">${escaped(words(agentAppsCopy.row))}</p></div></div><form class="inline" method="post" action="/account/agents/disconnect"><input type="hidden" name="grant" value="${escaped(agent.grantId)}"><button class="quiet" type="submit">${escaped(accountCopy.disconnect)}<span class="sr"> ${escaped(agent.name)}</span></button></form></li>`
    ),
    // How to connect one: the address on a line that selects whole, as the agent's own email
    // address is, since these pages run no script of their own (SXS2-C2-13).
    ...(input.mcpAddress === undefined
      ? []
      : [
          row({
            icon: glyph("link"),
            name: agentAppsCopy.connectName,
            extra: `<p class="address-line">${escaped(input.mcpAddress)}</p><p class="allows">${escaped(words(agentAppsCopy.connectLine))}</p><p class="hint">${escaped(agentAppsCopy.connectSelect)}</p>`,
            state: "agent-connect",
            at: next(),
          }),
        ]),
  ];

  // Your data: disconnect every app (only while something is theirs), and delete the account.
  const anyConnected =
    input.rows.length > 0 ||
    (input.more ?? []).some((app) => app.state !== "none");
  const manage = [
    ...(anyConnected
      ? [
          row({
            icon: "",
            name: accountCopy.disconnectAllName,
            line: accountCopy.disconnectAllLine,
            action: quietLink(
              "/account/disconnect-all",
              accountCopy.delete,
              accountCopy.disconnectAllName.toLowerCase()
            ),
            state: "disconnect-all",
            at: next(),
          }),
        ]
      : []),
    row({
      icon: "",
      name: accountCopy.deleteAccountName,
      line: words(accountCopy.deleteAccountLine),
      action: quietLink(
        "/account/delete",
        accountCopy.delete,
        accountCopy.deleteAccountSr
      ),
      state: "delete-account",
      at: next(),
    }),
  ];

  return screen({
    title: accountCopy.accountTitle,
    heading: accountCopy.accountHeading,
    signedIn: true,
    style: pageRules,
    body: [
      paragraph(words(accountCopy.signedInAs, { chat: input.chat })),
      input.note === undefined
        ? ""
        : `<p class="note" role="status">${furDotHtml("", true)}<span>${escaped(input.note)}</span></p>`,
      group("reach", accountCopy.reachLabel, reach),
      group("details", accountCopy.detailsLabel, details),
      group("connections", accountCopy.connectionsLabel, connections),
      input.closed === "noAddress"
        ? paragraph(words(controlPlane.copy.app.connectNoAddress), "small")
        : input.closed === "notHere"
          ? paragraph(words(accountCopy.notHere), "small")
          : "",
      connections.length > 0
        ? paragraph(words(accountCopy.trustLine), "small")
        : "",
      group("agents", agentAppsCopy.label, agentApps),
      `<h2 class="label" id="privacy">${escaped(accountCopy.privacyLabel)}</h2>`,
      `<section class="privacy" aria-labelledby="privacy"><p class="promise">${escaped(words(accountCopy.privacyLine))}</p><p class="small">${escaped(words(accountCopy.forgetLine))}</p><p class="links"><a href="/memory">${escaped(accountCopy.memoryLink)}</a><a href="/trust">${escaped(accountCopy.trustLink)}</a></p></section>`,
      group("manage", accountCopy.manageLabel, manage),
      `<div class="links">`,
      `<form class="inline" method="post" action="/account/signout"><button class="quiet" type="submit">${escaped(accountCopy.signOut)}</button></form>`,
      `</div>`,
    ].join(""),
  });
}

/**
 * The account page's own rules, after the screens': a wider column on a computer (still one
 * column, on the gutter), a tile at the start of each row, an outline action for a step, a
 * chevron for a row that goes somewhere, the address that selects whole, and the quiet groups.
 */
const pageRules = [
  "@media (min-width:48rem){main.column{max-width:40rem}}",
  ".list .lead{display:flex;align-items:center;gap:.875rem;min-width:0}",
  ".icon{display:grid;place-items:center;flex:none;width:2.5rem;height:2.5rem;border-radius:.75rem;background:color-mix(in srgb,var(--sunk) 82%,transparent);box-shadow:inset 0 0 0 1px var(--line);color:var(--ink)}",
  ".icon svg{width:1.25rem;height:1.25rem}",
  ".icon.letter{font-size:1.0625rem;font-weight:660;letter-spacing:-.01em}",
  ".list .tag{margin-inline-start:.375rem;font-size:.8125rem;font-weight:560;color:var(--soft);white-space:nowrap}",
  ".list li>.step{flex:none;display:inline-flex;align-items:center;min-height:2.75rem;padding-inline:1.125rem;border-radius:999px;box-shadow:inset 0 0 0 1px var(--line-strong);color:var(--ink);font-size:.9375rem;font-weight:600;text-decoration:none;transition:background-color var(--turn) var(--state),transform var(--tap) var(--state)}",
  ".list li>.step:hover{background:color-mix(in srgb,var(--sunk) 80%,transparent)}",
  ".list li>.step:active{transform:scale(.97);transition-timing-function:var(--press-ease)}",
  ".list li>.go{flex:none;display:grid;place-items:center;width:2.75rem;height:2.75rem;margin-inline-end:-.75rem;border-radius:999px;color:var(--soft)}",
  ".list li>.go:hover{color:var(--ink);background:color-mix(in srgb,var(--sunk) 80%,transparent)}",
  ".chevron{width:1.25rem;height:1.25rem}",
  ":dir(rtl) .chevron{scale:-1 1}",
  ".list li:has(>.go){position:relative}",
  ".list li>.go::after{content:'';position:absolute;inset:0}",
  ".address-line{margin-top:.125rem;font-size:1rem;font-weight:560;color:var(--ink);-webkit-user-select:all;user-select:all;cursor:text;overflow-wrap:anywhere;border-radius:.375rem}",
  ".address-line::selection{background:var(--selection)}",
  ".list .hint{margin-top:.25rem;font-size:.8125rem;line-height:1.45;color:var(--soft)}",
  ".privacy{margin-top:.5rem;padding-top:1rem;border-top:1px solid var(--line)}",
  ".privacy .promise{font-size:1.0625rem;line-height:1.45;font-weight:560;color:var(--ink);text-wrap:pretty}",
  ".privacy .small{margin-top:.375rem}",
  ".privacy .links{margin-top:.5rem}",
  // A row's one way forward to connect is the same outline as a step, so every app reads alike;
  // a way out (Disconnect, Delete) stays the quiet link's words (DESIGN.md, a row's actions).
  '.list li>form[action$="/connect"] .quiet{min-height:2.75rem;padding-inline:1.125rem;margin-inline:0;border-radius:999px;box-shadow:inset 0 0 0 1px var(--line-strong);font-size:.9375rem;text-decoration:none;transition:background-color var(--turn) var(--state),transform var(--tap) var(--state)}',
  '.list li>form[action$="/connect"] .quiet:hover{background:color-mix(in srgb,var(--sunk) 80%,transparent)}',
  '.list li>form[action$="/connect"] .quiet:active{transform:scale(.97);transition-timing-function:var(--press-ease)}',
  // On a phone the action stays at the row's end and the words wrap beside it, as one column.
  '@media (max-width:30rem){.list li{gap:.75rem}.list .lead{gap:.75rem}.icon{width:2.25rem;height:2.25rem;border-radius:.6875rem}.list li>.step,.list li>form[action$="/connect"] .quiet{padding-inline:.875rem}}',
].join("");

/** Disconnecting deletes, so it asks once, saying so, with the way to keep it. */
export function disconnectScreen(input: {
  readonly provider: string;
  readonly account: string;
  readonly name: string;
  /** Another app, through the connection service: its form posts the app instead. */
  readonly app?: string;
}) {
  return screen({
    title: accountCopy.disconnectTitle,
    heading: words(accountCopy.disconnectHeading, { provider: input.name }),
    signedIn: true,
    under: true,
    body: [
      paragraph(words(accountCopy.disconnectBody)),
      input.app === undefined
        ? `<form method="post" action="/account/disconnect"><input type="hidden" name="provider" value="${escaped(input.provider)}"><input type="hidden" name="account" value="${escaped(input.account)}">${button(accountCopy.disconnectButton)}</form>`
        : `<form method="post" action="/account/apps/disconnect"><input type="hidden" name="app" value="${escaped(input.app)}">${button(accountCopy.disconnectButton)}</form>`,
      `<p class="again"><a class="quiet" href="/account">${escaped(accountCopy.keep)}</a></p>`,
    ].join(""),
  });
}

/**
 * Their name or their email, changed (ACW3): one field, filled with what is held, a Save, and the
 * way back. What they typed comes back on an error, escaped, so it is not typed twice.
 */
export function detailScreen(input: {
  readonly kind: "name" | "email";
  readonly value: string | undefined;
  readonly error?: string;
  readonly status?: number;
}) {
  const name = input.kind === "name";
  const error = input.error === undefined ? undefined : words(input.error);
  const field = name
    ? `<input id="value" name="value" type="text" autocomplete="name" autocapitalize="words" required maxlength="40" spellcheck="false"`
    : `<input id="value" name="value" type="email" inputmode="email" autocomplete="email" required maxlength="254" spellcheck="false"`;
  return screen({
    title: name ? accountCopy.nameTitle : accountCopy.emailTitle,
    heading: name ? accountCopy.nameHeading : accountCopy.emailHeading,
    status: input.status,
    signedIn: true,
    under: true,
    body: [
      paragraph(words(name ? accountCopy.nameBody : accountCopy.emailBody)),
      `<form method="post" action="/account/${input.kind}" novalidate>`,
      `<div><label for="value">${escaped(name ? accountCopy.nameLabel : accountCopy.emailLabel)}</label>`,
      `${field}${input.value === undefined ? "" : ` value="${escaped(input.value)}"`}${error === undefined ? "" : ' aria-invalid="true" aria-describedby="value-error" autofocus'}>`,
      error === undefined
        ? ""
        : `<p id="value-error" class="error" role="alert">${escaped(error)}</p>`,
      `</div>`,
      button(accountCopy.save),
      `</form>`,
      `<p class="again"><a class="quiet" href="/account">${escaped(accountCopy.keepAsIs)}</a></p>`,
    ].join(""),
  });
}

/** Every app disconnected at once (ACW4): it asks once, naming each, saying it deletes. */
export function disconnectAllScreen(input: { readonly names: string }) {
  return screen({
    title: accountCopy.disconnectAllTitle,
    heading: accountCopy.disconnectAllHeading,
    signedIn: true,
    under: true,
    body: [
      paragraph(words(accountCopy.disconnectAllBody, { names: input.names })),
      `<form method="post" action="/account/disconnect-all">${button(accountCopy.disconnectAllButton)}</form>`,
      `<p class="again"><a class="quiet" href="/account">${escaped(accountCopy.keep)}</a></p>`,
    ].join(""),
  });
}

/**
 * Deleting the account, first step (ACW5): what goes, that it cannot be undone, what the law keeps
 * and where that is said, and one action that sends a code to their own chat. Nothing is deleted
 * here: the code is the yes.
 */
export function deleteScreen() {
  return screen({
    title: accountCopy.deleteTitle,
    heading: accountCopy.deleteHeading,
    signedIn: true,
    under: true,
    body: [
      paragraph(words(accountCopy.deleteBody)),
      paragraph(words(accountCopy.deleteKept)),
      `<form method="post" action="/account/delete">${button(accountCopy.deleteSendCode)}</form>`,
      `<p class="again"><a class="quiet" href="/account">${escaped(accountCopy.keepAccount)}</a></p>`,
    ].join(""),
  });
}

/** Deleting the account, the yes: the code from their chat, in the one field a phone fills. */
export function deleteCodeScreen(input: {
  readonly minutes: number;
  readonly error?: string;
  readonly status?: number;
  readonly headers?: Headers;
}) {
  const error = input.error === undefined ? undefined : words(input.error);
  return screen({
    title: accountCopy.deleteTitle,
    heading: accountCopy.deleteCodeHeading,
    status: input.status,
    headers: input.headers,
    signedIn: true,
    under: true,
    body: [
      paragraph(
        words(accountCopy.deleteCodeBody, { minutes: String(input.minutes) })
      ),
      `<form method="post" action="/account/delete/code" novalidate>`,
      `<div><label for="code">${escaped(accountCopy.codeLabel)}</label>`,
      `<input id="code" class="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" required minlength="6" maxlength="7" pattern="[0-9 ]*" spellcheck="false" placeholder="······" autofocus${error === undefined ? "" : ' aria-invalid="true" aria-describedby="code-error"'}>`,
      error === undefined
        ? ""
        : `<p id="code-error" class="error" role="alert">${escaped(error)}</p>`,
      `</div>`,
      button(accountCopy.deleteButton),
      `</form>`,
      `<p class="again"><a class="quiet" href="/account">${escaped(accountCopy.keepAccount)}</a></p>`,
    ].join(""),
  });
}

/**
 * An AI app connected to our MCP server for them (P3): its own name and its host. No date: the
 * page has no clock of theirs to say one on (OS-5).
 */
export interface AgentAppRow {
  readonly grantId: string;
  readonly name: string;
  readonly host: string;
}

/**
 * The browser that started an app's sign-in, signed in, waiting for the person's yes in their own
 * chat (AGB-p3-3). It reloads itself every few seconds with no script (`Refresh`), and once the
 * yes is in, the reload goes on to the app.
 */
export function waitForChatScreen(input: {
  readonly client: string;
  readonly host: string;
}) {
  const headers = new Headers({ refresh: "4" });
  return screen({
    title: agentAppsCopy.waitTitle,
    heading: agentAppsCopy.waitHeading,
    headers,
    body: paragraph(
      words(agentAppsCopy.waitBody, { client: input.client, host: input.host })
    ),
  });
}

/**
 * The yes itself, on a page our code writes (never a model's words), opened from the link their
 * own chat was sent: the app by its own name and its host, what it could do, and two buttons.
 */
export function allowScreen(input: {
  readonly client: string;
  readonly host: string;
  readonly token: string;
}) {
  const values = { client: input.client, host: input.host };
  const form = (allow: boolean, label: string, quiet: boolean) =>
    `<form class="${quiet ? "inline" : ""}" method="post" action="/oauth/allow"><input type="hidden" name="token" value="${escaped(input.token)}"><input type="hidden" name="answer" value="${allow ? "allow" : "decline"}">${quiet ? `<button class="quiet" type="submit">${escaped(label)}</button>` : button(label)}</form>`;
  return screen({
    title: agentAppsCopy.allowTitle,
    heading: words(agentAppsCopy.allowHeading, values),
    body: [
      paragraph(words(agentAppsCopy.allowBody, values)),
      form(true, agentAppsCopy.allow, false),
      `<p class="again">${form(false, agentAppsCopy.decline, true)}</p>`,
    ].join(""),
  });
}

/**
 * A payment permission's own page (P6; AP2's non-agentic trusted surface, AGB-p6-p7-3): its limits
 * in `mandateSummary`'s words as the desk keeps them, never a model's, and two buttons that post to
 * our own origin. Nothing on it can be filled in or changed.
 */
export function mandateScreen(input: {
  readonly summary: string;
  readonly token: string;
}) {
  const form = (answer: "confirm" | "decline", label: string, quiet: boolean) =>
    `<form class="${quiet ? "inline" : ""}" method="post" action="/pay/mandate"><input type="hidden" name="token" value="${escaped(input.token)}"><input type="hidden" name="answer" value="${answer}">${quiet ? `<button class="quiet" type="submit">${escaped(label)}</button>` : button(label)}</form>`;
  return screen({
    title: payMandatePageCopy.title,
    heading: payMandatePageCopy.heading,
    body: [
      ...input.summary.split("\n").map((line) => paragraph(line)),
      paragraph(words(payMandatePageCopy.each), "hint"),
      form("confirm", payMandatePageCopy.confirm, false),
      `<p class="again">${form("decline", payMandatePageCopy.decline, true)}</p>`,
    ].join(""),
  });
}

/** Where a payment permission's page ends: on, already on, not turned on, run out or changed. */
export function mandateEndScreen(
  end: "on" | "already" | "declined" | "gone" | "changed" | "not_here",
  minutes: number
) {
  const copy = payMandatePageCopy;
  const ends = {
    on: { heading: copy.onHeading, body: copy.onBody, status: 200 },
    already: {
      heading: copy.alreadyHeading,
      body: copy.alreadyBody,
      status: 200,
    },
    declined: {
      heading: copy.declinedHeading,
      body: copy.declinedBody,
      status: 200,
    },
    gone: { heading: copy.goneHeading, body: copy.goneBody, status: 410 },
    changed: {
      heading: copy.declinedHeading,
      body: copy.changedBody,
      status: 409,
    },
    not_here: {
      heading: copy.declinedHeading,
      body: copy.notHereBody,
      status: 404,
    },
  } as const;
  const chosen = ends[end];
  return screen({
    title: end === "gone" ? copy.goneTitle : copy.title,
    heading: chosen.heading,
    status: chosen.status,
    done: end === "on",
    body: paragraph(words(chosen.body, { minutes: String(minutes) })),
  });
}
