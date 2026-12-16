/**
 * Our own public status page (decisions MS8 and KI1), like status.openai.com or status.claude.com
 * but for this product: the overall state, each component's state now with 90 days of bars and
 * its uptime, what is happening now and the incidents of the past 14 days with every update, and
 * the form for status emails (MS7). It reads the public feed (`/status/v1`, through
 * `statusFeedSchema`) and nothing else, so it shows exactly what any origin may read there:
 * nothing about a person, no vendor and no operator.
 *
 * Like the sign-up page beside it (`app/_portal/page.ts`), it is server-rendered HTML with its
 * stylesheet inside, and here no script at all: it has to load on a bad day, on a slow phone, from
 * a link in a mail. The policy allows its one stylesheet by its hash and a form to our own origin.
 */
import controlPlane from "@config/control-plane";
import { iconLinks, markSvg, worldColours } from "@core/brand/page";
import { statusBoardWords } from "@core/status/copy";
import type { StatusBoardWords } from "@core/status/copy";
import { fillName } from "@core/turn/entry";
import type { StatusFeed } from "../_lib/feed";
import { statusBoardStyle } from "./style";

type FeedComponent = StatusFeed["components"][number];
type FeedIncident = StatusFeed["incidents"][number];

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** A template's `{{key}}`s filled, then made safe for HTML. */
function say(template: string, values: Readonly<Record<string, string>> = {}) {
  return escaped(
    Object.entries(values).reduce(
      (text, [key, value]) => text.replaceAll(`{{${key}}}`, value),
      template
    )
  );
}

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dayFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
});

const timeOf = (iso: string) => timeFormat.format(new Date(iso));

/** An uptime as the feed gives it, to two places at most, never rounded up. */
const percent = (uptime: number) => String(uptime);

function bar(day: FeedComponent["days"][number], words: StatusBoardWords) {
  const date = dayFormat.format(new Date(`${day.day}T00:00:00Z`));
  const label =
    day.uptime === null
      ? say(words.barNoData, { day: date })
      : say(words.barDay, { day: date, uptime: percent(day.uptime) });
  const worst = day.worst === null ? "" : ` w-${day.worst}`;
  return `<span class="bar${worst}" role="img" aria-label="${label}" title="${label}"></span>`;
}

function component(each: FeedComponent, words: StatusBoardWords) {
  const uptime =
    each.uptime === null
      ? say(words.noUptime)
      : say(words.uptime, { uptime: percent(each.uptime) });
  return `<li class="component" id="c-${each.id}"><div class="head"><h3 class="type-card-title">${escaped(each.name)}</h3><span class="type-supporting-body banner"><span class="dot s-${each.state}" aria-hidden="true"></span>${say(words.states[each.state])}</span></div><div class="bars">${each.days.map((day) => bar(day, words)).join("")}</div><div class="ends type-caption muted"><span><span class="long">${say(words.daysAgo)}</span><span class="short">${say(words.daysAgoShort)}</span></span><span>${uptime}</span><span>${say(words.today)}</span></div></li>`;
}

function incident(
  each: FeedIncident,
  words: StatusBoardWords,
  names: ReadonlyMap<string, string>
) {
  const affected = each.components
    .map((id) => names.get(id))
    .filter((name) => name !== undefined)
    .join(", ");
  const updates = each.updates
    .toSorted((one, other) => other.at.localeCompare(one.at))
    .map(
      (update) =>
        `<li class="gap-2"><p class="type-supporting-body"><strong>${say(words.incidentStatuses[update.status])}</strong> · <time datetime="${escaped(update.at)}">${say(timeOf(update.at))} UTC</time></p><p class="type-body">${escaped(update.body)}</p></li>`
    )
    .join("");
  const affects =
    affected === ""
      ? ""
      : `<p class="type-supporting-body muted">${say(words.affects, { components: affected })}</p>`;
  return `<article class="incident i-${each.impact} gap-3" id="i-${escaped(each.id)}"><header class="gap-2"><h3 class="type-card-title">${say(words.impacts[each.impact])} · ${say(words.incidentStatuses[each.status])}</h3>${affects}</header><ul class="gap-3">${updates}</ul></article>`;
}

/** The subscribe form (MS7), with the line its last post came back with, if any. */
function subscribeForm(result: string | undefined) {
  const page = controlPlane.copy.statusPage;
  const named = (text: string) => escaped(fillName(controlPlane, text));
  const line = Object.entries(page.results).find(([key]) => key === result);
  const alert =
    line === undefined
      ? ""
      : `<div class="alert" role="status">${named(line[1])}</div>`;
  return `<section aria-labelledby="emails" class="gap-4 form"><h2 id="emails" class="type-card-title">${named(page.subscribeHeading)}</h2>${alert}<p class="type-supporting-body muted">${named(page.subscribeBody)}</p><form action="/status/subscribe" method="post" class="gap-4"><div class="gap-2"><label class="type-label" for="status-email">${named(page.emailLabel)}</label><input class="field" id="status-email" name="email" type="email" autocomplete="email" required></div><div class="row"><input id="status-consent" name="consent" type="checkbox" value="yes" required><label class="type-supporting-body" for="status-consent">${named(page.consent)}</label></div><button class="button primary" type="submit">${named(page.subscribeButton)}</button></form></section>`;
}

/**
 * The page for one reading of the feed, or for none when the feed could not be read. `result`
 * is the subscribe form's last answer, shown only as one of the page's own lines.
 */
export function statusBoardPage(input: {
  readonly feed: StatusFeed | undefined;
  readonly result?: string | undefined;
}) {
  const words = statusBoardWords(controlPlane.copy.statusPage);
  const title = escaped(fillName(controlPlane, words.title));
  const { feed } = input;
  const body =
    feed === undefined
      ? `<div class="alert" role="alert">${say(words.unavailable)}</div>`
      : board(feed, words);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="${worldColours.light.ground}" media="(prefers-color-scheme: light)"><meta name="theme-color" content="${worldColours.dark.ground}" media="(prefers-color-scheme: dark)"><title>${title}</title><meta name="description" content="${title}">${iconLinks}<style>${statusBoardStyle}</style></head><body><div class="frame"><div class="top rise"><a class="home" href="/trust" aria-label="${escaped(controlPlane.product.name)}">${markSvg()}</a></div><main class="column wide gap-8"><header class="rise r1"><h1 class="type-page-title">${title}</h1></header><div class="gap-8 rise r2">${body}</div><div class="rise r3">${subscribeForm(input.result)}</div></main><footer class="foot"><p><a href="/status/v1">/status/v1</a></p><p><a href="/trust">${escaped(controlPlane.product.name)}</a></p></footer></div></body></html>`;
}

/**
 * When the newest check ran, not when the page was asked for: a page served after the checker
 * stopped would otherwise say it was checked just now (cold audit 124). No check, no stamp.
 */
function stamp(feed: StatusFeed, words: StatusBoardWords) {
  const newest = feed.components
    .map((each) => each.checkedAt)
    .filter((at): at is string => at !== null)
    .toSorted()
    .at(-1);
  if (newest === undefined) return "";
  return `<p class="type-caption muted"><time datetime="${escaped(newest)}">${say(words.updated, { time: timeOf(newest) })}</time></p>`;
}

function board(feed: StatusFeed, words: StatusBoardWords) {
  const names = new Map(feed.components.map((each) => [each.id, each.name]));
  const open = feed.incidents.filter((each) => each.status !== "resolved");
  const past = feed.incidents.filter((each) => each.status === "resolved");
  const components =
    feed.components.length === 0
      ? `<p class="type-supporting-body muted">${say(words.noComponents)}</p>`
      : `<ul class="gap-3">${feed.components.map((each) => component(each, words)).join("")}</ul>`;
  const openSection =
    open.length === 0
      ? ""
      : `<section aria-labelledby="open" class="gap-4"><h2 id="open" class="type-card-title">${say(words.openHeading)}</h2>${open.map((each) => incident(each, words, names)).join("")}</section>`;
  const pastBody =
    past.length === 0
      ? `<p class="type-supporting-body muted">${say(words.noIncidents)}</p>`
      : past.map((each) => incident(each, words, names)).join("");
  return `<section aria-labelledby="now" class="gap-2"><h2 id="now" class="banner type-body"><span class="dot s-${feed.state}" aria-hidden="true"></span>${say(words.overall[feed.state])}</h2>${stamp(feed, words)}</section>${openSection}<section aria-labelledby="components" class="gap-4"><h2 id="components" class="type-card-title">${say(words.componentsHeading)}</h2>${components}</section><section aria-labelledby="past" class="gap-4"><h2 id="past" class="type-card-title">${say(words.pastHeading)}</h2>${pastBody}</section>`;
}

async function sha256Of(text: string) {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

/**
 * The policy the page is served under: no script at all, its one stylesheet by its hash, our own
 * icon, the form back to our own origin, and no frame, base or anything else.
 */
export async function statusBoardPolicy() {
  const style = await sha256Of(statusBoardStyle);
  return `default-src 'none'; script-src 'none'; style-src 'sha256-${style}'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}
