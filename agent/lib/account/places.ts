/**
 * The web's People and Invites (the founder, 2026-11-26; decisions WD5 and WD6), in the world's short
 * page with the dock and the menu (WD1, WD2). Plain HTML and forms that post to our own origin, so a
 * phone, a keyboard and a screen reader take the same path; the one script, allowed by its hash
 * alone, only adds Copy and Share beside a link that is already shown in full. Rows sit between
 * hairlines, never in cards, an empty group says so in one quiet line, and every word is
 * `placesCopy`'s. Nothing an AI agent wrote is shown here: a request from one is named by its
 * verified web address alone, and read in the chat, where it is screened.
 */
import { createHash } from "node:crypto";
import controlPlane from "@config/control-plane";
import { placesCopy } from "@config/copy";
import type { DockPlace } from "@core/brand/dock";
import { brandName } from "@core/brand/mark";
import { furDotHtml, worldShortPage } from "@core/brand/page";
import { signedInChrome } from "./chrome";
import { accountHeaders, words } from "./pages";

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Copy and Share, for a browser that has them: each button starts hidden, so a page without script
 * shows the link alone, which can be selected and copied by hand.
 */
const copyScript = [
  'document.querySelectorAll("[data-copy]").forEach(function(b){',
  'var f=document.getElementById(b.getAttribute("data-copy"));if(!f)return;b.hidden=false;',
  'b.addEventListener("click",function(){var done=function(){b.textContent=b.getAttribute("data-done");};',
  "if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(f.value).then(done,function(){f.select();});}else{f.select();}});});",
  'document.querySelectorAll("[data-share]").forEach(function(b){',
  'var f=document.getElementById(b.getAttribute("data-share"));if(!f||!navigator.share)return;b.hidden=false;',
  'b.addEventListener("click",function(){navigator.share({text:b.getAttribute("data-text"),url:f.value}).catch(function(){});});});',
].join("");

/** The places' policy: the account's, with this one script allowed by its hash and no other. */
const placeHeaders = {
  ...accountHeaders,
  "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; script-src 'sha256-${createHash("sha256").update(copyScript).digest("base64")}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
};

/** The places' own rules, after the kit's: groups on hairlines, small buttons, the link's field. */
const placeRules = [
  ".body .label{display:flex;align-items:center;gap:.625rem;font-size:1.1875rem;line-height:1.3;font-weight:600;letter-spacing:-.008em;color:var(--ink);margin-top:2.5rem}",
  ".body>.label:first-child,.body>.note+.label{margin-top:.5rem}",
  ".body .state{display:inline-flex;align-items:center;gap:.375rem;padding:.125rem .625rem;border-radius:999px;font-size:.8125rem;font-weight:620;letter-spacing:.01em;background:color-mix(in srgb,var(--sunk) 90%,transparent);color:var(--soft)}",
  ".body .state.on{color:var(--ink)}",
  ".body .state.on::before{content:'';width:.375rem;height:.375rem;border-radius:50%;background:currentColor}",
  ".list{margin-top:.75rem;border-top:1px solid var(--line)}",
  ".list li{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem 1rem;padding:1rem 0;border-bottom:1px solid var(--line);animation:arrive var(--arrive) var(--settle) backwards;animation-delay:calc(var(--i,2) * var(--stagger))}",
  // The words keep at least 12rem: with less, a row's actions go under them, never squeeze them.
  ".list .what{min-width:0;flex:1 1 12rem}",
  ".list .name{overflow-wrap:anywhere}",
  ".list .name{font-size:1.0625rem;line-height:1.3;font-weight:620;letter-spacing:-.006em}",
  ".list .line{margin-top:.125rem;font-size:.875rem;line-height:1.45;color:var(--soft);text-wrap:pretty}",
  ".acts{display:flex;flex:none;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:.375rem}",
  ".body .acts form,.body form.inline{display:inline;margin:0}",
  ".body .chip{display:inline-flex;width:auto;min-width:0;min-height:2.75rem;align-items:center;justify-content:center;gap:.375rem;padding:0 1.125rem;border:0;border-radius:999px;background:none;color:var(--ink);font:inherit;font-size:.9375rem;font-weight:600;line-height:1.2;text-decoration:none;box-shadow:inset 0 0 0 1px var(--line-strong);cursor:pointer}",
  ".body .chip:hover{background:color-mix(in srgb,var(--sunk) 80%,transparent)}",
  ".body .chip.solid{background:var(--action);color:var(--on);box-shadow:0 1px 0 rgb(0 0 0 / .06),0 12px 24px -16px var(--lift)}",
  ".body .chip.solid:hover{background:var(--press)}",
  ".body .empty{margin-top:.75rem;font-size:.9375rem;line-height:1.5;color:var(--soft)}",
  ".body .small{font-size:.875rem;line-height:1.5;color:var(--soft);text-wrap:pretty}",
  ".body .quiet{display:inline-flex;align-items:center;min-height:2.75rem;width:auto;min-width:0;padding:0;margin:0;border:0;background:none;box-shadow:none;color:var(--ink);font:inherit;font-size:inherit;font-weight:560;text-decoration-line:underline;text-decoration-thickness:1px;text-underline-offset:.24em;text-decoration-color:color-mix(in srgb,currentColor 38%,transparent);cursor:pointer}",
  ".body .quiet:hover{background:none;text-decoration-color:currentColor}",
  ".list .acts{column-gap:1rem}",
  ".acts .quiet{color:var(--soft);font-size:.9375rem;font-weight:520}",
  ".acts .quiet.go{color:var(--ink);font-size:1rem;font-weight:600;text-decoration-color:color-mix(in srgb,currentColor 45%,transparent)}",
  ".linkrow{display:grid;gap:.75rem;margin-top:1rem}",
  ".link-group{margin-top:1.75rem}",
  ".link-group .name{font-size:1.0625rem;line-height:1.3;font-weight:620;letter-spacing:-.006em}",
  ".link-group .line{margin-top:.25rem;font-size:.875rem;line-height:1.45;color:var(--soft);text-wrap:pretty}",
  ".link-group .linkrow{margin-top:.875rem}",
  // The code beside a Telegram link sits under its own line, a step below the link (WD16).
  ".link-group .also{margin-top:1.25rem}",
  // Not the kit's grid of a form: the quiet way keeps its own width, on the column's edge.
  ".body form.renew{display:block;margin:.375rem 0 0}",
  ".body .linkrow input{height:3rem;font-size:.9375rem;font-variant-numeric:tabular-nums;color:var(--ink)}",
  ".linkrow .acts{justify-content:flex-start}",
  ".body .note{display:flex;align-items:center;gap:.75rem;padding:.875rem 1rem;border-radius:var(--radius);background:color-mix(in srgb,var(--sunk) 82%,transparent);color:var(--ink);font-size:.9375rem;line-height:1.45}",
  ".note .fur{width:1rem;height:1rem;animation:settle var(--arrive) var(--settle) .25s backwards}",
  ".body .tally{margin-top:1.5rem;font-size:1.0625rem;line-height:1.4;font-weight:580;font-variant-numeric:tabular-nums;color:var(--ink)}",
  ".tally+.linkrow,.tally+.empty{margin-top:.5rem}",
  "@media (min-width:40rem){.linkrow{grid-template-columns:1fr auto;align-items:center}}",
  "@media (prefers-reduced-motion:reduce){.list li{animation:none}}",
].join("");

/** One place's screen, with the dock marking it. */
function placeScreen(input: {
  readonly place: DockPlace;
  readonly title: string;
  readonly heading: string;
  readonly body: string;
  readonly status?: number;
}) {
  return new Response(
    worldShortPage({
      title: words(input.title),
      heading: words(input.heading),
      body: input.body,
      productName: brandName(controlPlane),
      style: placeRules,
      chrome: signedInChrome(input.place),
      script: copyScript,
    }),
    { status: input.status ?? 200, headers: new Headers(placeHeaders) }
  );
}

const noteHtml = (note: string | undefined) =>
  note === undefined
    ? ""
    : `<p class="note" role="status">${furDotHtml("", true)}<span>${escaped(note)}</span></p>`;

const hidden = (name: string, value: string) =>
  `<input type="hidden" name="${escaped(name)}" value="${escaped(value)}">`;

/** A small button in its own form, posting to our own origin. */
const postButton = (input: {
  readonly action: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly label: string;
  /** What a screen reader hears after the label: whose row it is. */
  readonly about?: string;
  /**
   * A row's actions as DESIGN.md has them: its way forward in Ink at 600 (`go`), its way out in
   * the quiet Ink soft words (`out`), its own act an outline pill (`chip`). The near-black pill is
   * a screen's one action, never a row's.
   */
  readonly look: "go" | "out" | "chip";
}) =>
  `<form method="post" action="${escaped(input.action)}">${Object.entries(
    input.fields
  )
    .map(([name, value]) => hidden(name, value))
    .join(
      ""
    )}<button class="${input.look === "chip" ? "chip" : input.look === "go" ? "quiet go" : "quiet"}" type="submit">${escaped(input.label)}${input.about === undefined ? "" : `<span class="sr"> ${escaped(input.about)}</span>`}</button></form>`;

/** The link in full in a field anyone can select, and Copy and Share where the browser has them. */
function linkRow(input: {
  readonly id: string;
  readonly value: string;
  readonly label: string;
  readonly share?: string;
  readonly copy: string;
  readonly copied: string;
  readonly shareLabel?: string;
}) {
  const share =
    input.share === undefined || input.shareLabel === undefined
      ? ""
      : `<button class="chip solid" type="button" hidden data-share="${input.id}" data-text="${escaped(input.share)}">${escaped(input.shareLabel)}</button>`;
  return `<div class="linkrow"><label class="sr" for="${input.id}">${escaped(input.label)}</label><input id="${input.id}" type="text" readonly value="${escaped(input.value)}" spellcheck="false" autocomplete="off"><div class="acts">${share}<button class="chip" type="button" hidden data-copy="${input.id}" data-done="${escaped(input.copied)}">${escaped(input.copy)}</button></div></div>`;
}

/** A request waiting for them, as the People page lists it. */
export type PersonRequest =
  | { readonly kind: "person"; readonly id: string; readonly from: string }
  | { readonly kind: "agent"; readonly id: string; readonly host: string };

/** Where they stand with other AI agents: open to them or not here, and on or off. */
export type AgentsState = "not_here" | "on" | "off";

/**
 * Their link to connect: a link Telegram opens with its code beside it, for a chat app with no
 * start links (WD16); the code alone, to send; or nothing where it is off.
 */
export type ConnectOffer =
  | { readonly kind: "link"; readonly value: string; readonly code: string }
  | { readonly kind: "code"; readonly value: string }
  | { readonly kind: "off" };

/** People: requests, trusted people with the link to connect, and agent to agent. */
export function peopleScreen(input: {
  readonly requests: readonly PersonRequest[];
  readonly trusted: readonly string[];
  readonly connect: ConnectOffer;
  readonly agents: AgentsState;
  readonly note: string | undefined;
  /**
   * Their own handle, as people add them ("@yash.a"), where people messaging is on: undefined
   * where it is off, and "" where they have none yet (PX18).
   */
  readonly handle?: string | undefined;
}) {
  const copy = placesCopy.people;
  const requests = input.requests.map((request, at) => {
    const order = `style="--i:${String(Math.min(at + 3, 6))}"`;
    if (request.kind === "person") {
      return `<li ${order}><div class="what"><p class="name">${escaped(request.from)}</p><p class="line">${escaped(words(copy.personAsks))}</p></div><div class="acts">${postButton(
        {
          action: "/account/people/answer",
          fields: { kind: "person", id: request.id, answer: "yes" },
          label: copy.accept,
          about: request.from,
          look: "go",
        }
      )}${postButton({
        action: "/account/people/answer",
        fields: { kind: "person", id: request.id, answer: "no" },
        label: copy.notNow,
        about: request.from,
        look: "out",
      })}</div></li>`;
    }
    return `<li ${order}><div class="what"><p class="name">${escaped(request.host)}</p><p class="line">${escaped(words(copy.agentAsks))}</p></div><div class="acts"><a class="quiet go" href="/account/chat">${escaped(copy.answerInChat)}</a>${postButton(
      {
        action: "/account/people/answer",
        fields: { kind: "agent", id: request.id, answer: "no" },
        label: copy.decline,
        about: request.host,
        look: "out",
      }
    )}</div></li>`;
  });
  const trusted = input.trusted.map(
    (name, at) =>
      `<li style="--i:${String(Math.min(at + 4, 7))}"><div class="what"><p class="name">${escaped(name)}</p></div></li>`
  );
  // Beside a Telegram link, its code, for someone who chats with us on an app with no start links,
  // where the code (or the link) is sent as a message (WD16).
  const codeBeside =
    input.connect.kind === "link"
      ? `<p class="line also">${escaped(words(copy.codeAlso))}</p>${linkRow({
          id: "connect-code",
          value: input.connect.code,
          label: copy.codeName,
          copy: copy.copy,
          copied: copy.copied,
        })}`
      : "";
  const connect =
    input.connect.kind === "off"
      ? `<p class="small">${escaped(words(copy.peopleOff))}</p>`
      : // Their link as one group: its name and line, the link itself right under them, its code
        // beside a Telegram link, and making a new one after it, as the quieter way (WD14).
        `<div class="link-group"><p class="name">${escaped(copy.linkName)}</p><p class="line">${escaped(words(input.connect.kind === "link" ? copy.linkLine : copy.codeLine))}</p>${linkRow(
          {
            id: "connect-link",
            value: input.connect.value,
            label: copy.linkName,
            copy: copy.copy,
            copied: copy.copied,
          }
        )}${codeBeside}<form class="renew" method="post" action="/account/people/link"><button class="quiet line" type="submit">${escaped(copy.newLink)}</button></form></div>`;
  const agents =
    input.agents === "not_here"
      ? `<p class="small">${escaped(words(copy.agentsNotHere))}</p>`
      : `<ul class="list"><li><div class="what"><p class="line">${escaped(words(input.agents === "on" ? copy.agentsOnLine : copy.agentsOffLine))}</p></div><div class="acts">${postButton(
          {
            action: "/account/people/agents",
            fields: { to: input.agents === "on" ? "off" : "on" },
            label: input.agents === "on" ? copy.pause : copy.turnOn,
            look: "chip",
          }
        )}</div></li></ul>`;
  return placeScreen({
    place: "people",
    title: copy.title,
    heading: copy.heading,
    body: [
      noteHtml(input.note),
      handleHtml(input.handle),
      `<h2 class="label" id="requests">${escaped(copy.requests)}</h2>`,
      requests.length === 0
        ? `<p class="empty">${escaped(copy.requestsEmpty)}</p>`
        : `<ul class="list" aria-labelledby="requests">${requests.join("")}</ul>`,
      `<h2 class="label" id="trusted">${escaped(copy.trusted)}</h2>`,
      trusted.length === 0
        ? `<p class="empty">${escaped(copy.trustedEmpty)}</p>`
        : `<ul class="list" aria-labelledby="trusted">${trusted.join("")}</ul>`,
      connect,
      `<h2 class="label" id="agents">${escaped(copy.agents)}${input.agents === "not_here" ? "" : ` <span class="state${input.agents === "on" ? " on" : ""}">${escaped(input.agents === "on" ? copy.agentsOn : copy.agentsOff)}</span>`}</h2>`,
      agents,
    ].join(""),
  });
}

/** Their own handle at the top of People, so a handle given in passing is found again (PX18). */
function handleHtml(handle: string | undefined) {
  if (handle === undefined) return "";
  const copy = placesCopy.people;
  if (handle === "") {
    return `<p class="small">${escaped(words(copy.handleNone))}</p>`;
  }
  return `<div class="link-group"><p class="name">${escaped(copy.handleName)}</p><p class="name" id="own-handle">${escaped(handle)}</p><p class="line">${escaped(words(copy.handleLine).replaceAll("{{handle}}", handle))}</p></div>`;
}

/**
 * Invites: a founder's link with its count and a way to make a new one, or, for anyone else, why
 * there is none.
 */
export function invitesScreen(
  input:
    | {
        readonly kind: "link";
        readonly link: string;
        readonly used: number;
        readonly each: number;
      }
    | { readonly kind: "closed" | "not_here" | "no_address" },
  note?: string
) {
  const copy = placesCopy.invites;
  if (input.kind !== "link") {
    const line = {
      closed: copy.closed,
      not_here: copy.notHere,
      no_address: copy.noAddress,
    }[input.kind];
    return placeScreen({
      place: "invites",
      title: copy.title,
      heading: copy.title,
      body: `<p>${escaped(words(line))}</p>`,
    });
  }
  const left = Math.max(0, input.each - input.used);
  return placeScreen({
    place: "invites",
    title: copy.title,
    heading: copy.heading,
    body: [
      noteHtml(note),
      `<p>${escaped(words(copy.body))}</p>`,
      // The places left as one quiet line over the link, in our own words (WD14).
      `<p class="tally">${escaped(words(copy.count, { left: String(left), each: String(input.each) }))}</p>`,
      left === 0
        ? `<p class="empty">${escaped(words(copy.noneLeft))}</p>`
        : linkRow({
            id: "invite-link",
            value: input.link,
            label: copy.title,
            share: words(copy.shareText),
            shareLabel: copy.share,
            copy: copy.copy,
            copied: copy.copied,
          }),
      // A link that went further than meant is stopped by making a new one (WD18), the quieter
      // way after the link, as People's is.
      left === 0
        ? ""
        : `<form class="renew" method="post" action="/account/invites/link"><button class="quiet line" type="submit">${escaped(copy.newLink)}</button></form>`,
      `<p class="small">${escaped(words(copy.small))}</p>`,
    ].join(""),
  });
}
