/* An engine sends each function's own source text into the page, so its helpers have to live inside it, and each program is one function. */
/**
 * The programs a browser adapter runs inside a page to read it, as part of the port. They are written here once, so
 * every adapter reads a page the same way and none of them runs anything a model wrote: an
 * adapter hands one of these to its engine as it stands, with plain data for an argument.
 *
 * Each is one self-contained function. Its helpers live inside it, because an engine sends the
 * function's own source text into the page and nothing around it goes along.
 *
 * `readPage` is ported from Browser Use (the browser-use/browser-use repository), MIT,
 * "Copyright (c) 2024 Gregor Zunic", full text in `licenses/browser-use-MIT.txt`:
 * - 0.5.11 (commit eb3a82a8) `browser_use/dom/dom_tree/index.js` lines 1188-1400 (the
 *   buildDomTree walk, shadow roots at 1361-1366), 886-955 (the expanded viewport), 418-500 (text
 *   visibility), 788-884 (isTopElement) and 531-545 (isElementVisible);
 * - main (commit b49a68e4) `browser_use/dom/serializer/serializer.py` lines 44-58 and 772-900
 *   (a node inside its own button is dropped), 1003-1140 (the indented line format with `[ref]`,
 *   `*` on new nodes, `|scroll|`, `|IFRAME|` and `|SHADOW|`), and `browser_use/dom/views.py`
 *   628-830 (is_actually_scrollable and the "pages below" scroll text).
 * What changed: re-expressed in TypeScript as one function; the highlight overlay, xpath, the
 * hash map and the cursor:pointer heuristic are cut; refs are our `data-oi-ref` attribute and keep
 * across reads; values of secret fields are never read; aria-hidden and inert subtrees are
 * skipped; a covered element names what covers it; nav menus are cut to 25 links; elements are
 * capped by priority (on screen, then form controls, then the rest); iframes are left to the
 * adapter, which reads each frame with this function and puts its tree where the frame sits; and
 * 0.5.11's early viewport check, which skips an out-of-range element with all it holds, is not
 * kept: each node is judged on its own box, as Browser Use 0.13.14 does (main, commit b49a68e4,
 * `browser_use/dom/service.py` lines 252-355), so on-screen fixed or absolute content under an
 * off-screen parent is still read (decision RC5).
 */

/** The attribute a ref is kept on, so the same element keeps its ref across reads. */
export const refAttribute = "data-oi-ref";

/** The attribute an adapter puts on an iframe, naming the frame whose reading goes there. */
export const frameAttribute = "data-oi-frame";

/**
 * What a screenshot never shows: secrets, what the vault filled, the person's own details as a
 * form holds them, every field that holds a value, which capture marks just before the picture
 * (`markTypedFields`), whatever its markup calls it, so a name box marked only as text is still a
 * name (decision VS1), and the person's details where the page shows them as its own text
 * (`personalAttribute`, decision SW6). Only a field shown to be a search, a destination, a hotel's
 * name, a date or a count stays, so the picture still shows what was looked for (decision SW5). An
 * empty field is left alone, so a box hidden in a closed drawer is not painted over the page.
 */
export const typedAttribute = "data-oi-typed";
/** Text of the page's own that shows the person's details: an address, a number, their name. */
export const personalAttribute = "data-oi-personal";
export const maskedSelector = `input[type=password], [data-vault-secret="true"], input[autocomplete^="cc-"], input[autocomplete="one-time-code"], input[type=email], input[type=tel], input[autocomplete~="name"], input[autocomplete~="given-name"], input[autocomplete~="family-name"], input[autocomplete~="street-address"], input[autocomplete~="address-line1"], input[autocomplete~="postal-code"], input[autocomplete~="bday"], [${personalAttribute}], [${typedAttribute}]`;

/** Every field anyone types into, empty or not: what is masked when marking could not run. */
export const everyFieldSelector = `${maskedSelector}, input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=image]):not([type=reset]), textarea, select, [contenteditable=""], [contenteditable="true"]`;

/** The colour a masked field is painted: quiet, so a picture still reads as the page. */
export const maskColour = "#d4d4d8";

/**
 * Marks every field that holds a value, typed or put there, so a picture masks it, and unmarks the
 * rest (VS1), except one shown to be a search, a place to go, a date or a count, which stays on
 * the picture so it shows what was looked for (decision SW5, narrowing VS1): the search box, the
 * city, the hotel's name, the dates and the guests. Shown by its markup (a search field, a date, a
 * number) or by its own words (its name, id, placeholder, label or aria-label), and never when its
 * markup or its words make it personal (a name, an email, a phone, an address, a birthday, a
 * card, a code, a login): those, and any field nothing shows to be safe, are masked. Runs in the
 * page.
 */
export function markTypedFields(attribute: string): number {
  const notText = new Set([
    "hidden",
    "checkbox",
    "radio",
    "submit",
    "button",
    "image",
    "reset",
    "range",
    "color",
    "file",
  ]);
  const personalTypes = new Set(["password", "email", "tel"]);
  const plainTypes = new Set([
    "search",
    "date",
    "datetime-local",
    "month",
    "week",
    "time",
    "number",
  ]);
  const personalTokens =
    /^(?:name|honorific-prefix|given-name|additional-name|family-name|honorific-suffix|nickname|username|new-password|current-password|one-time-code|organization-title|street-address|address-line[1-3]|address-level[1-4]|postal-code|country|country-name|cc-.*|bday.*|sex|email|tel.*|impp|webauthn)$/u;
  const personalWords =
    /(?:^|[^a-z])(?:(?:first|last|full|middle|given|family|sur|user|nick|holder|recipient|contact|your|guest|passenger|traveller|traveler)[\s_-]?name|name|surname|e-?mail|phone|mobile|telephone|tel|whatsapp|contact[\s_-]?(?:no|number)|address|addr|street|house|flat|apartment|building|landmark|pin[\s_-]?code|pincode|post[\s_-]?code|postal|zip|d\.?o\.?b|birth|password|passcode|otp|verification[\s_-]?code|security[\s_-]?code|card|cvv|cvc|expiry|aadhaa?r|pan[\s_-]?(?:no|number|card)|passport|ssn|tfn|medicare|licen[cs]e[\s_-]?(?:no|number)|account[\s_-]?(?:no|number)|iban|ifsc|bsb|upi|vpa|login|note|message|instruction|comment)(?:$|[^a-z])/iu;
  const plainWords =
    /(?:^|[^a-z])(?:q|query|search|searchterm|keywords?|where|destination|going[\s_-]?to|(?:flying|leaving|travell?ing)[\s_-]?from|city|hotel|location|place|origin|departure|arrival|depart|return|check[\s_-]?in|check[\s_-]?out|dates?|when|guests?|adults?|children|kids|rooms?|travell?ers?|passengers?|quantity|qty|sort|filter|size|colou?r|coupon|promo|voucher|gift[\s_-]?code|product|item|store|restaurant|cuisine|dish|stay)(?:$|[^a-z])/iu;
  // A thing's name, not theirs: a "hotel name" or a "product name" is what was looked for.
  const thingName =
    /(?:hotel|product|item|store|shop|restaurant|property|place|city|dish|business|company|brand)[\s_-]?name/giu;
  const labelOf = (field: Element) => {
    const id = field.getAttribute("id");
    const labelled =
      id === null
        ? ""
        : Array.from(document.querySelectorAll("label"))
            .filter((label) => label.htmlFor === id)
            .map((label) => label.textContent)
            .join(" ");
    const wrapping = field.closest("label")?.textContent ?? "";
    return [
      field.getAttribute("name") ?? "",
      id ?? "",
      field.getAttribute("placeholder") ?? "",
      field.getAttribute("aria-label") ?? "",
      field.getAttribute("title") ?? "",
      labelled,
      wrapping,
    ]
      .filter((part) => part !== "")
      .join(" ")
      .slice(0, 400);
  };
  /** Shown to hold no detail of theirs, by its markup or its words. Anything else is masked. */
  const plain = (field: Element) => {
    const type =
      field instanceof HTMLInputElement ? field.type.toLowerCase() : "";
    if (personalTypes.has(type)) return false;
    const tokens = (field.getAttribute("autocomplete") ?? "")
      .toLowerCase()
      .split(/\s+/u);
    if (tokens.some((token) => personalTokens.test(token))) return false;
    const words = labelOf(field);
    if (personalWords.test(words.replaceAll(thingName, " "))) return false;
    return (
      plainTypes.has(type) ||
      field.getAttribute("role") === "searchbox" ||
      plainWords.test(words)
    );
  };
  for (const old of document.querySelectorAll(`[${attribute}]`)) {
    old.removeAttribute(attribute);
  }
  let marked = 0;
  for (const field of document.querySelectorAll(
    "input, textarea, select, [contenteditable]"
  )) {
    const holds =
      field instanceof HTMLInputElement
        ? !notText.has(field.type) && field.value.trim() !== ""
        : field instanceof HTMLTextAreaElement
          ? field.value.trim() !== ""
          : field instanceof HTMLSelectElement
            ? field.selectedIndex > 0
            : field instanceof HTMLElement &&
              field.isContentEditable &&
              field.textContent.trim() !== "";
    if (holds && !plain(field)) {
      field.setAttribute(attribute, "true");
      marked += 1;
    }
  }
  return marked;
}

/**
 * The person's details where the page shows them as its own text (decision SW6, GAP-73): a
 * delivery address, a phone number, an email address, or a name, on a signed-in checkout above
 * all. Marks with `personalAttribute` every visible element whose own text holds an email address,
 * a phone number (10 to 15 digits), or a postcode on an address line, and unmarks the rest. Each
 * other visible text is handed back with an index set on its element (`data-oi-shown`), so the
 * adapter can test it against the details it holds sealed and mark those too
 * (`markShownMatches`). Runs in the page.
 */
export function markShownPersonal(argument: {
  readonly attribute: string;
  readonly collect: boolean;
  readonly most: number;
}): readonly { readonly at: number; readonly text: string }[] {
  const { attribute, collect, most } = argument;
  for (const old of document.querySelectorAll(
    `[${attribute}], [data-oi-shown]`
  )) {
    old.removeAttribute(attribute);
    old.removeAttribute("data-oi-shown");
  }
  const email = /[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/iu;
  const phoneRun = /\+?\(?\d[\d\s().-]{8,22}\d/gu;
  const pin = /(?:^|[^\d])\d{6}(?:$|[^\d])/u;
  const auPost =
    /(?:^|[^a-z])(?:nsw|vic|qld|wa|sa|tas|act|nt)\s*,?\s*\d{4}(?:$|[^\d])/iu;
  const addressWords =
    /(?:^|[^a-z])(?:road|rd|street|st|lane|nagar|sector|block|floor|flat|apartment|avenue|ave|layout|colony|cross|main|phase|marg|deliver(?:ing|y)? to|ship(?:ping)? to)(?:$|[^a-z])|,/iu;
  const phoneLike = (text: string) =>
    Array.from(text.matchAll(phoneRun)).some((match) => {
      const digits = match[0].replaceAll(/\D/gu, "").length;
      return digits >= 10 && digits <= 15;
    });
  const out: { at: number; text: string }[] = [];
  const width = window.innerWidth;
  const height = window.innerHeight;
  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_ELEMENT
  );
  let seen = 0;
  for (
    let node = walker.nextNode();
    node !== null && seen < 4000;
    node = walker.nextNode()
  ) {
    seen += 1;
    if (!(node instanceof HTMLElement)) continue;
    if (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|svg)$/u.test(node.tagName)) {
      continue;
    }
    const own = Array.from(node.childNodes)
      .filter((child) => child.nodeType === Node.TEXT_NODE)
      .map((child) => child.textContent ?? "")
      .join(" ")
      .replaceAll(/\s+/gu, " ")
      .trim();
    if (own.length < 3) continue;
    const box = node.getBoundingClientRect();
    if (
      box.width <= 0 ||
      box.height <= 0 ||
      box.bottom < 0 ||
      box.top > height * 3 ||
      box.right < 0 ||
      box.left > width
    ) {
      continue;
    }
    if (
      email.test(own) ||
      phoneLike(own) ||
      ((pin.test(own) || auPost.test(own)) && addressWords.test(own))
    ) {
      node.setAttribute(attribute, "true");
      continue;
    }
    if (collect && out.length < most) {
      node.setAttribute("data-oi-shown", String(out.length));
      out.push({ at: out.length, text: own.slice(0, 300) });
    }
  }
  return out;
}

/** Marks the collected texts the adapter matched, by their index, and clears every index. */
export function markShownMatches(argument: {
  readonly attribute: string;
  readonly matched: readonly number[];
}): number {
  const wanted = new Set(argument.matched.map(String));
  let marked = 0;
  for (const node of document.querySelectorAll("[data-oi-shown]")) {
    if (wanted.has(node.getAttribute("data-oi-shown") ?? "")) {
      node.setAttribute(argument.attribute, "true");
      marked += 1;
    }
    node.removeAttribute("data-oi-shown");
  }
  return marked;
}

/**
 * Where a phone-shaped picture of the page sits across its width (decision SW5): around the
 * page's own heading and its main button where both show, else its main region, else the middle,
 * between `minWidth` and `maxWidth` CSS pixels wide. Null when the whole width already reads on a
 * phone. Read from the page as it is laid out now; nothing is moved. Runs in the page.
 */
export function phoneColumn(argument: {
  readonly minWidth: number;
  readonly maxWidth: number;
}): { readonly x: number; readonly width: number } | null {
  const { minWidth, maxWidth } = argument;
  const width = document.documentElement.clientWidth || window.innerWidth;
  if (width <= maxWidth) return null;
  const height = window.innerHeight;
  const shown = (element: Element | null) => {
    if (!element) return undefined;
    const box = element.getBoundingClientRect();
    return box.width > 0 &&
      box.height > 0 &&
      box.bottom > 0 &&
      box.top < height &&
      box.right > 0 &&
      box.left < width
      ? box
      : undefined;
  };
  const heading = shown(document.querySelector("h1"));
  const action = Array.from(
    document.querySelectorAll("button, a, input[type=submit]")
  )
    .filter((element) =>
      /\b(?:add to (?:cart|bag|basket)|buy now|book|reserve|select|continue|checkout|place order|pay)\b/iu.test(
        element.textContent.trim() === ""
          ? (element.getAttribute("value") ?? "")
          : element.textContent
      )
    )
    .map(shown)
    .find((box) => box !== undefined);
  const main = [
    "main",
    "[role=main]",
    "#main",
    "#content",
    "#search",
    "#center_col",
  ]
    .map((selector) => shown(document.querySelector(selector)))
    .find((box) => box !== undefined && box.width >= minWidth);
  let left: number;
  let right: number;
  if (heading && action) {
    left = Math.min(heading.left, action.left);
    right = Math.max(heading.right, action.right);
  } else if (main) {
    left = main.left;
    right = main.right;
  } else {
    left = width / 2 - maxWidth / 2;
    right = width / 2 + maxWidth / 2;
  }
  const span = Math.min(maxWidth, Math.max(minWidth, right - left));
  const middle = (left + right) / 2;
  const x = Math.round(
    Math.min(Math.max(0, middle - span / 2), Math.max(0, width - span))
  );
  return { x, width: Math.round(Math.min(span, width)) };
}

/** Every program here, each with the one argument it takes. */
type PageProgram<A, R> = (argument: A) => R;

/**
 * One of these programs as source text for an engine to run in the page, with plain data for its
 * argument. A bundler that keeps function names wraps inner functions in a `__name` helper that
 * the page does not have, so a no-op one goes with it, whatever built the server.
 */
export function inPage<A, R>(program: PageProgram<A, R>, argument: A) {
  return `(() => { const __name = (target) => target; return (${program.toString()})(${JSON.stringify(argument)}); })()`;
}

/**
 * The ways a page is seen, cheapest first (wave 3c K, decision SE2): our own DOM reader, fed the
 * platform's facts where the adapter has them; the platform's accessibility tree; a picture. A
 * reading that comes back empty or thin moves on to the next.
 */
export const seeChannels = ["dom", "ax", "screenshot"] as const;
export type SeeChannel = (typeof seeChannels)[number];

/**
 * Why a channel was passed over: it read nothing (`empty`), it read text but next to nothing to
 * use (`thin`), it failed (`error`), the adapter has no such channel (`unavailable`), or it was
 * tried and gave no more than the one before it (`no-better`).
 */
export type SeeFallbackReason =
  | "empty"
  | "thin"
  | "error"
  | "unavailable"
  | "no-better";

export interface SeeFallback {
  readonly channel: SeeChannel;
  readonly reason: SeeFallbackReason;
}

/**
 * What the platform's own facts added to a DOM reading (wave 3c K, decision SE1): elements found
 * only by a script's click listener, closed shadow roots walked, names that came from the
 * accessibility tree because the markup gave none, and frames read with their own target.
 */
export interface EnrichedCounts {
  readonly clickables: number;
  readonly closedShadowRoots: number;
  readonly axNames: number;
  /** Elements read only because the accessibility tree gives them a usable role. */
  readonly axRoles: number;
  readonly frames: number;
}

/**
 * Which channel answered a read, and what was tried before it. Channel names, reasons, counts and
 * a time only, never a word of the page, so it can go in a trace as it stands.
 */
export interface SeeTrace {
  readonly channel: SeeChannel;
  readonly fallbacks: readonly SeeFallback[];
  /** Elements in the reading that was used. */
  readonly elements: number;
  readonly enriched?: EnrichedCounts | undefined;
  /** How long the platform's facts took to gather and merge, in milliseconds. */
  readonly enrichMs?: number | undefined;
  /** What the request policy held since the browser opened, where it is on (CGE4, W26). */
  readonly held?: HeldCounts | undefined;
}

/**
 * Requests a browser's pages asked for by themselves that the request policy held back since the
 * browser opened (F95, decision CGE4), by kind, and how many sites they were for: counts only,
 * never a site or an address (W26, so a run that ends on a site's error page says whether the
 * policy held anything of that page's).
 */
export interface HeldCounts {
  readonly subresource: number;
  readonly popup: number;
  readonly websocket: number;
  readonly sites: number;
}

/*
 * The see chain's rules (decision SE2), after a reference coding harness's `Eyes::look`
 * (studied for ideas only, no code ported): a reading
 * that comes back empty or thin moves on to the next channel, a channel is used only when it sees
 * more than the one before, and the trace keeps which answered and what fell back, in counts.
 */

/** What the rules look at in a reading: counts only, never its words. */
export interface ReadingSize {
  readonly elements: number;
  /** Characters of text the page shows, whole page. */
  readonly textChars: number;
}

/** Below this much shown text with nothing to use, the page reads as nothing at all. */
export const emptyTextChars = 40;
/** A page that shows this much text and gives fewer than `thinElements` controls reads thin. */
export const thinTextChars = 1500;
export const thinElements = 3;

/**
 * `empty`: nothing to use and next to no text. `thin`: text but nothing to use, or a long page with
 * almost nothing to use, which is how a reader that missed the page looks.
 */
export function thinness(size: ReadingSize): "empty" | "thin" | undefined {
  if (size.elements === 0) {
    return size.textChars < emptyTextChars ? "empty" : "thin";
  }
  if (size.elements < thinElements && size.textChars >= thinTextChars) {
    return "thin";
  }
  return undefined;
}

/** Whether the next channel's reading sees more than the current one: more to use, or more text. */
export function seesMore(next: ReadingSize, current: ReadingSize) {
  if (next.elements !== current.elements) {
    return next.elements > current.elements;
  }
  return current.elements === 0 && next.textChars > current.textChars;
}

/** The trace of one look, from what was tried, in order. */
export function seeTrace(
  channel: SeeChannel,
  fallbacks: readonly SeeFallback[],
  elements: number,
  extra: Pick<SeeTrace, "enriched" | "enrichMs"> = {}
): SeeTrace {
  return { channel, fallbacks, elements, ...extra };
}

/**
 * What fell back on one look, as one telemetry code: `none`, or each channel passed over and why,
 * such as `dom.empty:ax.no-better`. Names and reasons only, so it passes the trace's code check.
 */
export function seeFallbackCode(see: SeeTrace) {
  return see.fallbacks.length === 0
    ? "none"
    : see.fallbacks
        .map((fallback) => `${fallback.channel}.${fallback.reason}`)
        .join(":");
}

/** One fallback, for a channel passed over. */
export function fellBack(
  channel: SeeChannel,
  reason: SeeFallbackReason
): SeeFallback {
  return { channel, reason };
}

/**
 * How an element was found, when our markup rules alone would have missed it: by a script's click
 * listener (`listener`), inside a closed shadow root (`shadow`), or by its role in the
 * accessibility tree (`ax`). An element `via: "shadow"` is out of a selector's reach, so it is
 * acted on by its rendered box (the adapter's CDP resolver), never by a page script.
 */
export type FoundVia = "listener" | "shadow" | "ax";

/**
 * In the page: the platform's facts about nodes, each resolved from its backendNodeId to the live
 * node, for `readPage` to merge into its own refs. The adapter builds it; `readPage` without it
 * reads as it always has.
 */
export interface PageEnrichment {
  /** Elements that answer a click through a script's listener and match none of our rules. */
  readonly clickable: ReadonlySet<Element>;
  /** Each closed shadow root, by its host, which no page script could reach otherwise. */
  readonly closedRoots: ReadonlyMap<Element, ShadowRoot>;
  /** The platform's accessible name, for an element whose markup names it with nothing we read. */
  readonly axNames: ReadonlyMap<Element, string>;
  /** Elements the accessibility tree gives a usable role that none of our rules match. */
  readonly axRoles: ReadonlyMap<Element, string>;
  /**
   * For the `ax` channel: the page as the accessibility tree orders it, read instead of walking
   * the DOM. Each item is a run of text or an element; elements are still described by our own
   * rules, so a secret field's value is never read and refs are the same as the DOM channel's.
   */
  readonly outline?: readonly OutlineItem[] | undefined;
}

/** One line of the `ax` channel's outline, before `readPage` describes it. */
export interface OutlineItem {
  readonly depth: number;
  readonly element?: Element | undefined;
  /** The accessibility tree's role for it, for an element none of our rules would name. */
  readonly role?: string | undefined;
  readonly text?: string | undefined;
}

/**
 * How the nodes after the options are laid out, for an enriched read: so many clickables, so many
 * host and closed-root pairs, one element per AX name and per AX role, then one per outline item
 * that is an element. A node the adapter could not resolve comes as null and is skipped.
 */
export interface EnrichedLayout {
  readonly clickable: number;
  readonly closed: number;
  readonly axNames: readonly string[];
  readonly axRoles: readonly string[];
  readonly outline?:
    | readonly {
        readonly depth: number;
        readonly text?: string | undefined;
        readonly role?: string | undefined;
        readonly node: boolean;
      }[]
    | undefined;
}

/** Run in the page: the live nodes an adapter resolved, put back into their places. */
export function enrichmentOf(
  layout: EnrichedLayout,
  nodes: readonly unknown[]
): PageEnrichment {
  let at = 0;
  const take = () => {
    const node = nodes[at];
    at += 1;
    return node;
  };
  const clickable = new Set<Element>();
  for (let index = 0; index < layout.clickable; index += 1) {
    const node = take();
    if (node instanceof Element) clickable.add(node);
  }
  const closedRoots = new Map<Element, ShadowRoot>();
  for (let index = 0; index < layout.closed; index += 1) {
    const host = take();
    const shadow = take();
    if (host instanceof Element && shadow instanceof ShadowRoot) {
      closedRoots.set(host, shadow);
    }
  }
  const axNames = new Map<Element, string>();
  for (const name of layout.axNames) {
    const node = take();
    if (node instanceof Element) axNames.set(node, name);
  }
  const axRoles = new Map<Element, string>();
  for (const role of layout.axRoles) {
    const node = take();
    if (node instanceof Element) axRoles.set(node, role);
  }
  const outline: OutlineItem[] | undefined =
    layout.outline === undefined ? undefined : [];
  for (const item of layout.outline ?? []) {
    if (!item.node) {
      outline?.push({ depth: item.depth, text: item.text });
      continue;
    }
    const node = take();
    if (!(node instanceof Element)) continue;
    if (item.role !== undefined && !axRoles.has(node)) {
      axRoles.set(node, item.role);
    }
    outline?.push({ depth: item.depth, element: node, role: item.role });
  }
  return { clickable, closedRoots, axNames, axRoles, outline };
}

/**
 * `readPage` as a function declaration for an engine that calls it on a node with arguments
 * (the protocol's Runtime.callFunctionOn): the options, the layout, then the resolved nodes.
 * Fixed source, like `inPage`; nothing a model wrote goes in.
 */
/**
 * `readTarget` as a function to call on the element itself over the protocol, for one no selector
 * reaches (wave 3c L). Its one argument is the input; `this` is the element.
 */
export function inPageTargetOf(): string {
  return `function (input) { const __name = (target) => target; return (${readTarget.toString()})(input, this); }`;
}

export function inPageEnriched(): string {
  return `function (options, layout, ...nodes) { const __name = (target) => target; return (${readPage.toString()})(options, (${enrichmentOf.toString()})(layout, nodes)); }`;
}

export interface ReadPageOptions {
  readonly maxText: number;
  readonly maxElements: number;
  /** The whole reading's bound, in characters. 40,000 by default. */
  readonly maxTree?: number | undefined;
  /** How far past the screen anything is read, in pixels. 1,000 by default. */
  readonly expandPx?: number | undefined;
  /** For a frame's reading: what its refs start with, such as "f2:". */
  readonly prefix?: string | undefined;
  /**
   * How much of the page's lines this reading keeps, in characters: 12,000 by default, the most a
   * bound press's question reads of a page (decision VC3). A frame's reading keeps less.
   */
  readonly maxLines?: number | undefined;
}

/** One thing a person could use, as `readPage` found it. */
export interface ReadElement {
  readonly ref: string;
  readonly role: string;
  readonly name: string;
  readonly value?: string | undefined;
  readonly checked?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly secret?: boolean | undefined;
  readonly fieldKind?: string | undefined;
  /** What sits over it on the screen, by its own label. A click there would land on that. */
  readonly covered?: string | undefined;
  /** Found only through the platform's facts (wave 3c K). */
  readonly via?: FoundVia | undefined;
}

/** What `readPage` hands back, before an adapter adds what only it can see. */
export interface PageReading {
  readonly url: string;
  readonly title: string;
  readonly text: string;
  readonly elements: readonly ReadElement[];
  /** One indented tree of the page's text and its usable elements, in the page's own order. */
  readonly tree: string;
  readonly captcha: boolean;
  readonly twoFactor: boolean;
  readonly login: boolean;
  readonly canvas: boolean;
  readonly fingerprint: string;
  /** What the platform's facts added, when the adapter gave any. */
  readonly enriched?: EnrichedCounts | undefined;
  /** How many characters of shown text the page has, so a thin reading of a long page is known. */
  readonly textChars?: number | undefined;
  /**
   * The shown text with the page's own line breaks, each line tidied and its words kept from
   * taking the reading's marks (RC2), up to `maxLines`. Untrusted (BA-LINES-FIELD).
   */
  readonly lines?: string | undefined;
  /** `lines` stopped at `maxLines`, so the page says more than it holds. */
  readonly linesCut?: boolean | undefined;
  /** How many frames the document holds, whose words its own text never includes. */
  readonly frames?: number | undefined;
}

/**
 * Run in the page. Gives every usable element a ref, says what it is and what it is called, and
 * leaves out what a secret field holds whatever the page claims about it. The tree puts each
 * element where it sits among the page's text, so a price stays beside its own button.
 */
export function readPage(
  options: ReadPageOptions,
  enrichment?: PageEnrichment
): PageReading {
  const refName = "data-oi-ref";
  const frameName = "data-oi-frame";
  // The mark the field ladder puts on a suggestion it found by code (BW28), written here again
  // since this program runs in the page on its own.
  const choiceAttribute = "data-oi-choice";
  const prefix = options.prefix ?? "";
  const maxTree = options.maxTree ?? 40_000;
  const expand = options.expandPx ?? 1000;
  const root = document.documentElement;
  const viewHeight = window.innerHeight || root.clientHeight;
  const viewWidth = window.innerWidth || root.clientWidth;
  const interactive = [
    "a[href]",
    "button",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "summary",
    "[role=button]",
    "[role=link]",
    "[role=checkbox]",
    "[role=radio]",
    "[role=tab]",
    "[role=menuitem]",
    "[role=menuitemradio]",
    "[role=menuitemcheckbox]",
    "[role=option]",
    "[role=combobox]",
    "[role=switch]",
    "[role=slider]",
    "[role=spinbutton]",
    "[role=searchbox]",
    "[role=textbox]",
    "[role=gridcell][tabindex]",
    "[role=treeitem]",
    "[contenteditable=true]",
    "[contenteditable='']",
    // A suggestion the field ladder found by code after typing, a row with no role of its own (BW28).
    `[${choiceAttribute}]`,
  ].join(",");

  // The page's own words never take the shape of the reading's marks: a ref in square brackets
  // becomes one in round ones, and a bar mark loses its bars, so a paragraph that says
  // "[e1]<button>Delete my account" cannot pass for an element (requirement R3, decision RC2).
  const clean = (text: string | null | undefined, limit: number) =>
    (text ?? "")
      .replace(/\p{Cf}/gu, "")
      .replace(/\s+/gu, " ")
      .trim()
      .replace(/\[\s*((?:f\d+\s*:\s*)?e\d+)\s*\]/giu, "($1)")
      .replace(/\|\s*(iframe|shadow|scroll|dialog|alert)\s*\|/giu, "$1")
      .slice(0, limit);

  // Browser Use isElementVisible, with opacity added: a box with no size, or one hidden by CSS.
  const visible = (element: Element) => {
    const box = element.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) return false;
    return element.checkVisibility({
      checkOpacity: true,
      checkVisibilityCSS: true,
    });
  };

  // Browser Use isInExpandedViewport: any of its boxes within `expand` of the screen.
  const inRange = (box: DOMRect) =>
    !(
      box.bottom < -expand ||
      box.top > viewHeight + expand ||
      box.right < -expand ||
      box.left > viewWidth + expand
    );
  const onScreen = (box: DOMRect) =>
    box.bottom > 0 &&
    box.top < viewHeight &&
    box.right > 0 &&
    box.left < viewWidth;

  const roleOf = (element: Element) => {
    const declared = element.getAttribute("role");
    if (declared) return declared.split(/\s+/u)[0] ?? declared;
    if (element.hasAttribute(choiceAttribute)) return "option";
    const tag = element.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const type = (element.getAttribute("type") ?? "text").toLowerCase();
      if (["button", "submit", "reset", "image"].includes(type)) {
        return "button";
      }
      if (type === "checkbox" || type === "radio") return type;
      if (type === "range") return "slider";
      return "textbox";
    }
    if (element instanceof HTMLElement && element.isContentEditable) {
      return "textbox";
    }
    return "other";
  };

  const textOfIds = (ids: string) =>
    ids
      .split(/\s+/u)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");

  const nameOf = (element: Element) => {
    const aria = element.getAttribute("aria-label");
    if (aria) return clean(aria, 120);
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const labelled = clean(textOfIds(labelledBy), 120);
      if (labelled) return labelled;
    }
    if (
      element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLTextAreaElement
    ) {
      const labels = element.labels ? [...element.labels] : [];
      const labelled = labels.map((label) => label.textContent).join(" ");
      if (clean(labelled, 120)) return clean(labelled, 120);
      if (
        element instanceof HTMLInputElement &&
        ["button", "submit", "reset"].includes(element.type)
      ) {
        return clean(element.value, 120);
      }
      if (element instanceof HTMLInputElement && element.type === "image") {
        return clean(element.alt || element.value, 120);
      }
      const placeholder = element.getAttribute("placeholder");
      if (placeholder) return clean(placeholder, 120);
    }
    const own =
      element instanceof HTMLElement ? element.innerText : element.textContent;
    if (clean(own, 120)) return clean(own, 120);
    // A link or button that is only a picture is called what its picture says.
    const picture = element.querySelector("img[alt], svg[aria-label], [title]");
    const pictured =
      picture?.getAttribute("alt") ??
      picture?.getAttribute("aria-label") ??
      picture?.getAttribute("title");
    if (clean(pictured, 120)) return clean(pictured, 120);
    return clean(
      element.getAttribute("title") ??
        element.getAttribute("alt") ??
        element.getAttribute("name"),
      120
    );
  };

  const secretPattern =
    /card.?number|cc-?num|cvc|cvv|security.?code|one.?time|otp|passcode|pin\b/iu;
  const isSecret = (element: Element) => {
    if (element.closest('[data-vault-secret="true"]')) return true;
    if (!(element instanceof HTMLInputElement)) return false;
    const autocomplete = (element.autocomplete || "").toLowerCase();
    return (
      element.type === "password" ||
      autocomplete.startsWith("cc-") ||
      autocomplete.includes("password") ||
      autocomplete === "one-time-code" ||
      secretPattern.test(`${element.name} ${element.id}`)
    );
  };

  const kindOf = (element: Element) => {
    if (
      !(
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement ||
        element instanceof HTMLSelectElement
      )
    ) {
      return undefined;
    }
    const autocomplete = (element.getAttribute("autocomplete") ?? "")
      .toLowerCase()
      .split(/\s+/u)
      .findLast((token) => token !== "" && token !== "on" && token !== "off");
    if (autocomplete) return autocomplete;
    const type = (element.getAttribute("type") ?? "").toLowerCase();
    if (["email", "tel", "password", "date", "number"].includes(type)) {
      return type;
    }
    const said = `${element.getAttribute("name") ?? ""} ${element.id} ${nameOf(element)}`;
    if (/e-?mail/iu.test(said)) return "email";
    if (/phone|mobile|\btel\b/iu.test(said)) return "tel";
    if (/(?:full|first|last|given|family|your)?.?name\b/iu.test(said)) {
      return "name";
    }
    return type || undefined;
  };

  // Browser Use isTopElement, at the middle only: is the element, or something inside it, what a
  // click there would hit? If not, the label of what would be hit instead.
  const coveredBy = (element: Element, box: DOMRect) => {
    const rootNode = element.getRootNode();
    const finder: DocumentOrShadowRoot =
      rootNode instanceof ShadowRoot ? rootNode : document;
    // Only the middle: that is where a click lands, so a corner showing does not make it pressable.
    const points = [
      { x: box.left + box.width / 2, y: box.top + box.height / 2 },
    ].filter(({ x, y }) => x >= 0 && y >= 0 && x < viewWidth && y < viewHeight);
    if (points.length === 0) return undefined;
    let over: Element | null = null;
    for (const { x, y } of points) {
      const hit = finder.elementFromPoint(x, y);
      if (!hit) continue;
      let current: Node | null = hit;
      while (current) {
        if (current === element) return undefined;
        current =
          current instanceof ShadowRoot ? current.host : current.parentNode;
      }
      over ??= hit;
    }
    if (!over) return undefined;
    // What covers it, named by the layer it belongs to: a banner, a dialog, a sticky bar.
    let layer: Element | null = over;
    let named: Element = over;
    while (layer && layer !== document.body && layer !== root) {
      const style = getComputedStyle(layer);
      named = layer;
      if (
        style.position === "fixed" ||
        style.position === "sticky" ||
        layer.getAttribute("role") === "dialog" ||
        layer.getAttribute("aria-modal") === "true"
      ) {
        break;
      }
      layer = layer.parentElement;
    }
    const label =
      clean(named.getAttribute("aria-label"), 60) ||
      clean(
        named instanceof HTMLElement ? named.innerText : named.textContent,
        60
      );
    return label || "another element";
  };

  // Browser Use is_actually_scrollable and get_scroll_info_text: a box that scrolls on its own,
  // and how much of it is above and below what shows.
  // Body or html counts too, when it is the box that scrolls with the window held still (an
  // `html { overflow: hidden }` page whose body is the screen's height and scrolls itself).
  const scrollInfo = (element: Element, style: CSSStyleDeclaration) => {
    const scrolls =
      /(?:auto|scroll|overlay)/u.test(style.overflowY) &&
      element.scrollHeight > element.clientHeight + 8 &&
      element.clientHeight > 0;
    if (!scrolls) return undefined;
    const above = element.scrollTop / element.clientHeight;
    const below =
      (element.scrollHeight - element.clientHeight - element.scrollTop) /
      element.clientHeight;
    return `${above.toFixed(1)} pages above, ${below.toFixed(1)} pages below`;
  };

  const hadRefs = root.dataset.oiNextRef !== undefined;
  const counter = Number.parseInt(root.dataset.oiNextRef ?? "1", 10);
  let next = Number.isFinite(counter) ? counter : 1;

  interface Line {
    text: string;
    /** 0 on screen and not a link, 1 a form control, 2 a link on screen, 3 the rest. */
    tier: number;
    element?: ReadElement | undefined;
  }
  const lines: Line[] = [];
  const elements: ReadElement[] = [];
  let pending = "";
  let pendingDepth = 0;
  const flush = () => {
    const text = pending.trim();
    if (text !== "") {
      lines.push({ text: `${"  ".repeat(pendingDepth)}${text}`, tier: -1 });
    }
    pending = "";
  };
  const emit = (
    depth: number,
    text: string,
    tier = -1,
    element?: ReadElement
  ) => {
    flush();
    lines.push({ text: `${"  ".repeat(depth)}${text}`, tier, element });
  };

  const refOf = (element: Element) => {
    let ref = element.getAttribute(refName);
    let fresh = false;
    if (!ref || !ref.startsWith(prefix) || !/e\d+$/u.test(ref)) {
      ref = `${prefix}e${String(next)}`;
      next += 1;
      element.setAttribute(refName, ref);
      fresh = true;
    }
    return { ref, fresh };
  };

  const quote = (text: string) => `"${text.replaceAll('"', "'")}"`;
  const menuSelector =
    "nav, header, footer, [role=navigation], [role=menubar], [role=menu]";
  const menuLinks = new Map<Element, { shown: number; hidden: number }>();
  const maxMenuLinks = 25;

  // What the platform's facts added (wave 3c K): counted, so the trace can say so in numbers.
  const enrichedCount = {
    clickables: 0,
    closedShadowRoots: 0,
    axNames: 0,
    axRoles: 0,
  };
  const closedRoots = new Set(enrichment?.closedRoots.values() ?? []);
  // Inside a closed shadow root, at any depth: no selector reaches it, so it is acted on by box.
  const inClosedRoot = (element: Element) => {
    let rootNode = element.getRootNode();
    while (rootNode instanceof ShadowRoot) {
      if (closedRoots.has(rootNode)) return true;
      rootNode = rootNode.host.getRootNode();
    }
    return false;
  };
  const shadowOf = (element: Element) =>
    element.shadowRoot ?? enrichment?.closedRoots.get(element) ?? null;
  // A node a script listens to for clicks, and matches none of our rules: read as a control when
  // it is a leaf of its own, not a wrapper the page delegates every click to (a React root, a
  // list), which holds other controls or covers most of the screen.
  const listens = (element: Element, box: DOMRect) => {
    if (!enrichment?.clickable.has(element)) return false;
    if (element === document.body || element === root) return false;
    if (box.width * box.height > viewWidth * viewHeight * 0.5) return false;
    if (element.querySelector(interactive)) return false;
    for (const other of enrichment.clickable) {
      if (other !== element && element.contains(other)) return false;
    }
    return true;
  };
  const usableHere = (element: Element, box: DOMRect) =>
    element.matches(interactive) ||
    enrichment?.axRoles.has(element) === true ||
    listens(element, box);

  const describe = (element: Element, box: DOMRect, depth: number) => {
    const { ref, fresh } = refOf(element);
    const matched = element.matches(interactive);
    const axRole = matched ? undefined : enrichment?.axRoles.get(element);
    const role = axRole ?? roleOf(element);
    const tag = element.tagName.toLowerCase();
    let name = nameOf(element);
    const axName = name === "" ? enrichment?.axNames.get(element) : undefined;
    if (axName !== undefined && clean(axName, 120) !== "") {
      name = clean(axName, 120);
      enrichedCount.axNames += 1;
    }
    const via: FoundVia | undefined = inClosedRoot(element)
      ? "shadow"
      : matched
        ? undefined
        : axRole === undefined
          ? "listener"
          : "ax";
    if (via === "listener") enrichedCount.clickables += 1;
    if (via === "ax") enrichedCount.axRoles += 1;
    const secret = isSecret(element);
    const fieldKind = kindOf(element);
    let value: string | undefined;
    let checked: boolean | undefined;
    if (element instanceof HTMLInputElement) {
      if (element.type === "checkbox" || element.type === "radio") {
        checked = element.checked;
      } else if (
        !["button", "submit", "reset", "image"].includes(element.type)
      ) {
        value = element.value;
      }
    } else if (element instanceof HTMLTextAreaElement) {
      value = element.value;
    } else if (element instanceof HTMLSelectElement) {
      value = element.selectedOptions[0]?.textContent ?? "";
    } else if (element.getAttribute("aria-checked") !== null) {
      checked = element.getAttribute("aria-checked") === "true";
    }
    const disabled =
      element.hasAttribute("disabled") ||
      element.getAttribute("aria-disabled") === "true";
    const shown = onScreen(box);
    const covered = shown ? coveredBy(element, box) : undefined;
    const read: ReadElement = {
      ref,
      role,
      name,
      value: value === undefined || secret ? undefined : clean(value, 200),
      checked,
      disabled: disabled || undefined,
      secret: secret || undefined,
      fieldKind,
      covered,
      via,
    };
    // Every attribute value the page can write is quoted, as `value=` always was, so no page can
    // end a mark early with a `>` or a quote of its own (decision SCV-PV2).
    const attributes: string[] = [];
    if (
      element.hasAttribute("role") ||
      axRole !== undefined ||
      element.hasAttribute(choiceAttribute)
    ) {
      attributes.push(`role=${quote(role)}`);
    }
    const type = element.getAttribute("type");
    if (tag === "input" && type) {
      attributes.push(`type=${quote(type.toLowerCase())}`);
    }
    if (fieldKind && fieldKind !== type) {
      attributes.push(`kind=${quote(fieldKind)}`);
    }
    if (secret) attributes.push("secret");
    if (read.value !== undefined && read.value !== "") {
      attributes.push(`value=${quote(read.value)}`);
    }
    if (checked !== undefined)
      attributes.push(checked ? "checked" : "unchecked");
    if (disabled) attributes.push("disabled");
    const expanded = element.getAttribute("aria-expanded");
    if (expanded !== null) attributes.push(`expanded=${quote(expanded)}`);
    if (element.getAttribute("aria-selected") === "true")
      attributes.push("selected");
    if (element.getAttribute("aria-autocomplete"))
      attributes.push("autocomplete");
    const placeholder = element.getAttribute("placeholder");
    if (placeholder && clean(placeholder, 80) !== name) {
      attributes.push(`placeholder=${quote(clean(placeholder, 80))}`);
    }
    if (element instanceof HTMLAnchorElement && element.href) {
      try {
        const target = new URL(element.href, location.href);
        if (target.origin !== location.origin)
          attributes.push(`to=${target.host}`);
      } catch {
        // An address that cannot be read is left out.
      }
    }
    let choices = "";
    // Browser Use's dropdown reader, cut to what fits on the line: up to eight choices.
    if (element instanceof HTMLSelectElement) {
      const all = [...element.options].map((option) =>
        clean(option.textContent, 40)
      );
      choices = ` options: ${all.slice(0, 8).map(quote).join(" | ")}${all.length > 8 ? ` (+${String(all.length - 8)} more)` : ""}`;
    }
    const marked = `${fresh && hadRefs ? "*" : ""}[${ref}]`;
    const coveredText = covered ? ` [covered by ${quote(covered)}]` : "";
    const formControl =
      element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLTextAreaElement ||
      (element instanceof HTMLButtonElement && element.form !== null);
    const tier = shown && role !== "link" ? 0 : formControl ? 1 : shown ? 2 : 3;
    emit(
      depth,
      `${marked}<${tag}${attributes.length > 0 ? ` ${attributes.join(" ")}` : ""}>${name}${choices}${coveredText}`,
      tier,
      read
    );
    elements.push(read);
  };

  const blockDisplay = (style: CSSStyleDeclaration) =>
    !/^(?:inline|inline-block|inline-flex|contents|ruby)$/u.test(style.display);

  const walk = (node: Node, depth: number) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = clean(node.textContent, 400);
      if (text === "") return;
      const parent = node.parentElement;
      if (!parent) return;
      // Browser Use isTextNodeVisible: some box of it within range, and its parent shown.
      const range = document.createRange();
      range.selectNodeContents(node);
      const boxes = [...range.getClientRects()];
      if (
        !boxes.some((box) => box.width > 0 && box.height > 0 && inRange(box))
      ) {
        return;
      }
      if (
        !parent.checkVisibility({
          checkOpacity: true,
          checkVisibilityCSS: true,
        })
      ) {
        return;
      }
      if (pending === "") pendingDepth = depth;
      pending += `${pending === "" ? "" : " "}${text}`;
      return;
    }
    if (!(node instanceof Element)) return;
    const tag = node.tagName.toLowerCase();
    if (
      [
        "script",
        "style",
        "noscript",
        "template",
        "svg",
        "head",
        "link",
        "meta",
      ].includes(tag)
    ) {
      // A picture's own label stays: an icon button is named by its svg.
      return;
    }
    // Not usable and not read: what the page says is hidden from assistive technology or inert.
    if (
      node.getAttribute("aria-hidden") === "true" ||
      node.hasAttribute("inert")
    ) {
      return;
    }
    const style = getComputedStyle(node);
    if (style.display === "none" || style.contentVisibility === "hidden")
      return;
    const box = node.getBoundingClientRect();
    // Each node is judged on its own box, as Browser Use 0.13 does
    // (`is_element_visible_according_to_all_parents`): an ancestor's box being off screen never
    // cuts what it holds, because fixed, sticky and absolute content escapes it. A 0 px static
    // holder at the end of the page with an on-screen fixed cookie banner (OneTrust on ikea.com,
    // 2026-11-07), a fixed booking bar in a short holder, and an absolute panel placed against
    // body are all read. Only display:none, content-visibility:hidden, aria-hidden and inert
    // subtrees are cut; text, controls, frames and scrollers each need their own box in range.
    const block = blockDisplay(style);
    if (block) flush();

    if (tag === "iframe" || tag === "frame") {
      const frameId = node.getAttribute(frameName);
      if (visible(node) && inRange(box)) {
        let where = "";
        try {
          const source = node.getAttribute("src");
          where = source ? new URL(source, location.href).host : "";
        } catch {
          // An address that cannot be read is left out.
        }
        const title = clean(node.getAttribute("title"), 60);
        emit(
          depth,
          `|IFRAME|${frameId ? ` ${frameId}` : ""}${title ? ` ${quote(title)}` : ""}${where ? ` from ${where}` : ""}`
        );
      }
      return;
    }

    let childDepth = depth;
    const usable = visible(node) && inRange(box) && usableHere(node, box);
    if (usable) {
      const menu = node.closest(menuSelector);
      const isLink = roleOf(node) === "link";
      if (menu && isLink) {
        const count = menuLinks.get(menu) ?? { shown: 0, hidden: 0 };
        menuLinks.set(menu, count);
        if (count.shown >= maxMenuLinks) {
          count.hidden += 1;
          return;
        }
        count.shown += 1;
      }
      describe(node, box, depth);
      childDepth = depth + 1;
      // What is inside a control is its name, so only controls inside it are read (Browser Use's
      // containment rule): a span in its own button is not said twice.
      for (const inner of node.querySelectorAll(interactive)) {
        if (inner === node) continue;
        if (inner.parentElement?.closest(interactive) !== node) continue;
        walk(inner, childDepth);
      }
      const ownShadow = shadowOf(node);
      if (ownShadow) {
        if (ownShadow !== node.shadowRoot) enrichedCount.closedShadowRoots += 1;
        for (const child of ownShadow.childNodes) walk(child, childDepth);
      }
      flush();
      return;
    }

    const scroll = scrollInfo(node, style);
    const dialog =
      node.getAttribute("role") === "dialog" ||
      node.getAttribute("role") === "alertdialog" ||
      node.getAttribute("aria-modal") === "true" ||
      (node instanceof HTMLDialogElement && node.open);
    if (scroll && visible(node) && inRange(box)) {
      const { ref } = refOf(node);
      const label = clean(node.getAttribute("aria-label"), 60);
      emit(
        depth,
        `|scroll| [${ref}]<${tag}>${label ? ` ${quote(label)}` : ""} ${scroll}`
      );
      childDepth += 1;
    } else if (dialog && visible(node)) {
      const label =
        clean(node.getAttribute("aria-label"), 60) ||
        clean(textOfIds(node.getAttribute("aria-labelledby") ?? ""), 60);
      emit(depth, `|dialog|${label ? ` ${quote(label)}` : ""}`);
      childDepth += 1;
    } else if (
      node.getAttribute("role") === "alert" &&
      visible(node) &&
      clean(node.textContent, 1) !== ""
    ) {
      // A region the page marks as an alert, which a bound press newly showing is never
      // confirmed past (decision VC1). Its words follow it as the page's own.
      emit(depth, "|alert|");
      childDepth += 1;
    }
    const shadow = shadowOf(node);
    if (shadow) {
      if (shadow !== node.shadowRoot) enrichedCount.closedShadowRoots += 1;
      emit(childDepth, `|SHADOW| <${tag}>`);
      for (const child of shadow.childNodes) walk(child, childDepth + 1);
      flush();
    }
    if (node instanceof HTMLSlotElement) {
      for (const child of node.assignedNodes({ flatten: true }))
        walk(child, childDepth);
    }
    for (const child of node.childNodes) walk(child, childDepth);
    if (block || scroll || dialog) flush();
    const menuCount = menuLinks.get(node);
    if (menuCount && menuCount.hidden > 0) {
      emit(
        childDepth,
        `… ${String(menuCount.hidden)} more links in this menu (find_text reaches them)`
      );
      menuCount.hidden = 0;
    }
  };

  const outline = enrichment?.outline;
  if (outline === undefined) {
    walk(document.body, 0);
  } else {
    // The `ax` channel: the accessibility tree's order, each element still described by our rules.
    for (const item of outline) {
      if (item.element !== undefined) {
        const { element } = item;
        if (!element.isConnected || !visible(element)) continue;
        describe(element, element.getBoundingClientRect(), item.depth);
        continue;
      }
      const text = clean(item.text, 400);
      if (text === "") continue;
      if (pending === "") pendingDepth = item.depth;
      pending += `${pending === "" ? "" : " "}${text}`;
      if (pending.length > 400) flush();
    }
  }
  flush();
  root.dataset.oiNextRef = String(next);

  // Too many elements: on screen first, then form controls, then links on screen, then the rest.
  let keep = new Set(
    lines.filter((line) => line.element).map((line) => line.element)
  );
  if (keep.size > options.maxElements) {
    const ranked = lines
      .filter((line) => line.element)
      .toSorted((left, right) => left.tier - right.tier)
      .slice(0, options.maxElements)
      .map((line) => line.element);
    keep = new Set(ranked);
  }
  const kept = elements.filter((element) => keep.has(element));
  const dropped = elements.length - kept.length;

  // Where the reading is in the page, from the box that really scrolls it: the window, or else
  // the scroller under the middle of the screen (an app shell's #app or main, a fixed overlay,
  // a body that scrolls itself), crossing shadow roots on the way up.
  const scrollsItself = (element: Element) =>
    /(?:auto|scroll|overlay)/u.test(getComputedStyle(element).overflowY) &&
    element.scrollHeight > element.clientHeight + 8 &&
    element.clientHeight > 0;
  let mainScroller: Element | undefined;
  const pageHeight = Math.max(root.scrollHeight, document.body.scrollHeight);
  if (
    pageHeight <= viewHeight + 8 ||
    getComputedStyle(root).overflowY === "hidden"
  ) {
    let at: Element | null = document.elementFromPoint(
      viewWidth / 2,
      viewHeight / 2
    );
    // A point inside an open shadow root names its host; go down to what is really there.
    while (at?.shadowRoot) {
      const inner = at.shadowRoot.elementFromPoint(
        viewWidth / 2,
        viewHeight / 2
      );
      if (!inner || inner === at) break;
      at = inner;
    }
    while (at && !mainScroller) {
      if (scrollsItself(at)) mainScroller = at;
      const up: Element | null = at.parentElement;
      const rootNode = at.getRootNode();
      at = up ?? (rootNode instanceof ShadowRoot ? rootNode.host : null);
    }
  }
  const scrollTop = mainScroller ? mainScroller.scrollTop : window.scrollY;
  const scrollView = mainScroller ? mainScroller.clientHeight : viewHeight;
  const scrollHeight = mainScroller ? mainScroller.scrollHeight : pageHeight;
  const above = scrollTop / scrollView;
  const below = Math.max(0, scrollHeight - scrollTop - scrollView) / scrollView;
  const head =
    above < 0.05 ? "[Start of page]" : `… ${above.toFixed(1)} pages above`;
  const tail =
    below < 0.05
      ? "[End of page]"
      : `… ${below.toFixed(1)} pages below (scroll to read more)`;
  const body = lines
    .filter((line) => !line.element || keep.has(line.element))
    .map((line) => line.text);
  if (dropped > 0) {
    body.push(
      `… ${String(dropped)} more elements not listed: scroll or use find_text`
    );
  }
  let tree = [prefix === "" ? head : "", ...body, prefix === "" ? tail : ""]
    .filter((line) => line !== "")
    .join("\n");
  if (tree.length > maxTree) {
    tree = `${tree.slice(0, maxTree)}\n[reading cut at ${String(maxTree)} characters]`;
  }

  // Only a challenge they can see is one: a frame or widget that is shown and more than a few
  // pixels, never an invisible score frame or a badge. A hidden one on www.bbc.com flagged every
  // read and would have handed the browser to them with nothing to solve (audit of wave 3c, VA7).
  const shownBox = (element: Element) => {
    const box = element.getBoundingClientRect();
    return box.width >= 16 && box.height >= 16 && visible(element);
  };
  const challengeHost =
    /recaptcha|hcaptcha|challenges\.cloudflare|turnstile|arkoselabs|funcaptcha|captcha/iu;
  const quiet = /[?&]size=invisible\b|grecaptcha-badge/iu;
  const captcha =
    [...document.querySelectorAll("iframe")].some((frame) => {
      const source = frame.getAttribute("src") ?? "";
      return (
        challengeHost.test(source) &&
        !quiet.test(source) &&
        frame.closest(".grecaptcha-badge") === null &&
        shownBox(frame)
      );
    }) ||
    [
      ...document.querySelectorAll(
        ".g-recaptcha, .h-captcha, .cf-turnstile, [data-captcha], #captcha"
      ),
    ].some(
      (widget) =>
        widget.getAttribute("data-size") !== "invisible" && shownBox(widget)
    );
  const twoFactor = [...document.querySelectorAll("input")].some(
    (input) =>
      visible(input) &&
      (input.autocomplete === "one-time-code" ||
        /otp|2fa|one.?time|verification.?code/iu.test(
          `${input.name} ${input.id}`
        ))
  );
  const login = [...document.querySelectorAll("input[type=password]")].some(
    visible
  );
  const viewportArea = root.clientWidth * root.clientHeight;
  const canvas =
    kept.length < 5 &&
    [...document.querySelectorAll("canvas")].some((element) => {
      const box = element.getBoundingClientRect();
      return box.width * box.height > viewportArea * 0.5;
    });

  const shownText = document.body.innerText;
  const text = clean(shownText, options.maxText);
  // The same words with the page's own line breaks, each line tidied as `clean` tidies the whole,
  // marks and all (RC2), for the checks that read a page by its lines (BA-LINES-FIELD). A line
  // that would go past the bound is left out whole, so no cut line reads as a line of its own.
  const maxLines = options.maxLines ?? 12_000;
  let shownLines = "";
  let linesCut = false;
  for (const raw of shownText.split("\n")) {
    const line = clean(raw, raw.length);
    if (line === "") continue;
    const joined = shownLines === "" ? line : `${shownLines}\n${line}`;
    if (joined.length > maxLines) {
      linesCut = true;
      break;
    }
    shownLines = joined;
  }
  // Frames, through open shadow roots too: their words are never in this document's own text.
  const framesIn = (scope: Document | ShadowRoot): number => {
    let count = scope.querySelectorAll("iframe, frame").length;
    for (const host of scope.querySelectorAll("*")) {
      if (host.shadowRoot) count += framesIn(host.shadowRoot);
    }
    return count;
  };
  const summary = `${location.href}\n${text}\n${kept
    .map(
      (element) =>
        `${element.ref}|${element.name}|${element.value ?? ""}|${String(element.checked ?? "")}|${String(element.disabled ?? "")}`
    )
    .join("\n")}`;
  let hash = 5381;
  for (let index = 0; index < summary.length; index += 1) {
    hash = Math.imul(hash, 33) ^ summary.charCodeAt(index);
  }

  return {
    url: location.href,
    title: clean(document.title, 200),
    text,
    elements: kept,
    tree,
    captcha,
    twoFactor,
    login,
    canvas,
    fingerprint: (hash >>> 0).toString(36),
    enriched:
      enrichment === undefined ? undefined : { ...enrichedCount, frames: 0 },
    textChars: shownText.length,
    lines: shownLines,
    linesCut,
    frames: framesIn(document),
  };
}

export type TargetPointer =
  | { readonly ref: string }
  | { readonly x: number; readonly y: number }
  | { readonly focused: true };

export interface TargetReading {
  readonly ref?: string | undefined;
  readonly role: string;
  readonly name: string;
  readonly origin: string;
  readonly fieldKind?: string | undefined;
  readonly secret?: boolean | undefined;
  readonly enabled: boolean;
  readonly pageText: string;
  /** For a control in a form: the button pressing Enter there would press, wherever it sits. */
  readonly submits?: string | undefined;
  readonly field?: "text" | "choice" | undefined;
  /** A field where Enter types a line break: a textarea or an editable region. */
  readonly multiline?: boolean | undefined;
  /** What sits over its middle on the screen, by its own label. */
  readonly covered?: string | undefined;
  /** Whether it is in a form at all, so Enter there has a form to submit. */
  readonly inForm?: boolean | undefined;
  /** The address's path, for a consent page. */
  readonly path?: string | undefined;
  /** The address's query with its `?`, empty when it has none (decision BR11). */
  readonly search?: string | undefined;
  /** The text of the smallest box around it that says more than its own name, bounded. */
  readonly nearText?: string | undefined;
  /** The calendar day it is, as the page's own grid of days writes it (C3, `ElementTarget.dayOf`). */
  readonly dayOf?: string | undefined;
  readonly documentText?: string | undefined;
  /** For a link, or a button that submits a form: the path and query it goes to, bounded. */
  readonly goesTo?: string | undefined;
  /**
   * The origin `goesTo` is on, where that is not this page's own: a seller's site a search page
   * links to (decision KF5, cold audit 100). Left out for a link on the page's own origin.
   */
  readonly goesToOrigin?: string | undefined;
  /** The words of the layer it sits in, and what that layer holds besides words (W19). */
  readonly boxText?: string | undefined;
  readonly boxHolds?: readonly ("card" | "password" | "terms")[] | undefined;
  readonly boxTool?: string | undefined;
  /** Where a press of it goes, as the page states it (`ElementTarget.destination`, BW54). */
  readonly destination?:
    | {
        readonly origin: string;
        readonly path: string;
        readonly method?: string | undefined;
      }
    | undefined;
}

/**
 * Run in the page. What a ref, a point or the focused element really is now: the element itself
 * for a ref, for a point the nearest thing someone could use under it, and for focus whatever
 * has it, through open shadow roots. A point over nothing usable is null, and so is focus on
 * nothing but the page.
 */
export function readTarget(
  input: {
    readonly pointer: TargetPointer;
    readonly maxText: number;
  },
  /**
   * The element itself, when the adapter found it where no selector reaches, such as inside a
   * closed shadow root (wave 3c L), and calls this on it. The pointer is then only its ref.
   */
  given?: Element
): TargetReading | null {
  const usable =
    "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[contenteditable=true],[contenteditable='']";
  const clean = (text: string | null | undefined, limit: number) =>
    (text ?? "").replace(/\s+/gu, " ").trim().slice(0, limit);
  // The page's text keeps its line breaks, so a total stays on its own line and is not read
  // together with a price that comes after it.
  const cleanLines = (text: string | null | undefined, limit: number) =>
    (text ?? "")
      .replace(/[^\S\n]+/gu, " ")
      .replace(/ *\n[\s]*/gu, "\n")
      .trim()
      .slice(0, limit);
  // Every text node in the document, shown or hidden, a line each, leaving out what is never
  // text to a reader: scripts, styles and templates.
  const documentText = () => {
    const parts: string[] = [];
    let length = 0;
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest("script,style,noscript,template"))
        continue;
      const text = clean(node.textContent, input.maxText);
      if (text === "") continue;
      parts.push(text);
      length += text.length + 1;
      if (length >= input.maxText * 2) break;
    }
    return parts.join("\n").slice(0, input.maxText * 2);
  };
  // Through open shadow roots: the ref may be on an element inside one.
  const byRef = (ref: string) => {
    const selector = `[data-oi-ref="${CSS.escape(ref)}"]`;
    const search = (scope: Document | ShadowRoot): Element | null => {
      const direct = scope.querySelector(selector);
      if (direct) return direct;
      for (const host of scope.querySelectorAll("*")) {
        if (host.shadowRoot) {
          const inner = search(host.shadowRoot);
          if (inner) return inner;
        }
      }
      return null;
    };
    return search(document);
  };
  const focusedNow = () => {
    let active: Element | null = document.activeElement;
    while (active?.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active === document.body || active === document.documentElement
      ? null
      : active;
  };
  const { pointer } = input;
  const found =
    given ??
    ("ref" in pointer
      ? byRef(pointer.ref)
      : "focused" in pointer
        ? focusedNow()
        : (document.elementFromPoint(pointer.x, pointer.y)?.closest(usable) ??
          null));
  if (!found) return null;

  const nameOf = (element: Element) => {
    const aria = element.getAttribute("aria-label");
    if (aria) return clean(aria, 120);
    if (
      element instanceof HTMLInputElement &&
      ["button", "submit", "reset", "image"].includes(element.type)
    ) {
      return clean(element.value || element.getAttribute("alt"), 120);
    }
    if (
      element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLTextAreaElement
    ) {
      const labels = element.labels ? [...element.labels] : [];
      const labelled = clean(
        labels.map((label) => label.textContent).join(" "),
        120
      );
      if (labelled) return labelled;
      return clean(element.getAttribute("placeholder"), 120);
    }
    const own =
      element instanceof HTMLElement ? element.innerText : element.textContent;
    if (clean(own, 120)) return clean(own, 120);
    const picture = element.querySelector("img[alt], svg[aria-label], [title]");
    return (
      clean(
        picture?.getAttribute("alt") ??
          picture?.getAttribute("aria-label") ??
          picture?.getAttribute("title"),
        120
      ) || clean(element.getAttribute("title"), 120)
    );
  };
  const tag = found.tagName.toLowerCase();
  const type = (found.getAttribute("type") ?? "").toLowerCase();
  const editable = found instanceof HTMLElement && found.isContentEditable;
  const role =
    found.getAttribute("role") ??
    (tag === "a"
      ? "link"
      : tag === "button" ||
          tag === "summary" ||
          (tag === "input" &&
            ["button", "submit", "reset", "image"].includes(type))
        ? "button"
        : tag === "select"
          ? "combobox"
          : tag === "input" && (type === "checkbox" || type === "radio")
            ? type
            : tag === "input" || tag === "textarea" || editable
              ? "textbox"
              : "other");
  const autocomplete = (found.getAttribute("autocomplete") ?? "")
    .toLowerCase()
    .split(/\s+/u)
    .findLast((token) => token !== "" && token !== "on" && token !== "off");
  const said = `${found.getAttribute("name") ?? ""} ${found.id} ${nameOf(found)}`;
  // What the field is or says it is, for the share gate (BW42): a field whose words ask for a
  // date of birth is `bday`, whatever its markup, and one whose type or words make it a date's
  // (the words BW29's ladder reads a date field by) is `date`, so a day typed into it is no phone.
  const fieldWords = `${said} ${found.getAttribute("placeholder") ?? ""} ${found.getAttribute("title") ?? ""}`;
  const fieldKind =
    role !== "textbox" && role !== "combobox" && role !== "searchbox"
      ? undefined
      : (autocomplete ??
        (/birth|\bdob\b|d\.o\.b\b/iu.test(fieldWords) && type !== "password"
          ? "bday"
          : ["email", "tel", "password", "date", "number", "search"].includes(
                type
              )
            ? type
            : ["datetime-local", "month", "week"].includes(type)
              ? "date"
              : /e-?mail/iu.test(said)
                ? "email"
                : /phone|mobile|\btel\b/iu.test(said)
                  ? "tel"
                  : /(?:full|first|last|given|family|your)?.?name\b/iu.test(
                        said
                      )
                    ? "name"
                    : /\bdate\b|check.?in|check.?out|depart|return|arriv|travel|when\b|\bday\b/iu.test(
                          fieldWords
                        )
                      ? "date"
                      : undefined));
  const secret =
    found.closest('[data-vault-secret="true"]') !== null ||
    type === "password" ||
    (autocomplete ?? "").startsWith("cc-") ||
    (autocomplete ?? "").includes("password") ||
    autocomplete === "one-time-code" ||
    // The same pattern as `readPage`'s `secretPattern`, written out again because each runs in the
    // page from its own source; a test holds the two the same (cold audit 118).
    /card.?number|cc-?num|cvc|cvv|security.?code|one.?time|otp|passcode|pin\b/iu.test(
      `${found.getAttribute("name") ?? ""} ${found.id}`
    );
  const enabled =
    !found.hasAttribute("disabled") &&
    found.getAttribute("aria-disabled") !== "true";
  // What kind of control it is, by its element and not its role, which a page can set to anything.
  const buttonTypes = new Set(["button", "submit", "reset", "image"]);
  const choiceTypes = new Set(["checkbox", "radio", "range", "color", "file"]);
  const field =
    found instanceof HTMLTextAreaElement || editable
      ? "text"
      : found instanceof HTMLSelectElement
        ? "choice"
        : found instanceof HTMLInputElement && !buttonTypes.has(type)
          ? choiceTypes.has(type)
            ? "choice"
            : "text"
          : undefined;
  // What Enter in a control presses: its form's default button, the first submit button in tree
  // order whose form is that one, wherever it sits on the page, a button joined by `form=`
  // included. A field, a stepper, a checkbox, a radio and a select alike: Chromium submits from
  // each. Read through the prototype, so a field named "elements" cannot hide it. A button is
  // not asked this: Enter on it presses it. A textarea is not asked either: Enter there types a
  // line break, and what a page does with that is named as Enter there.
  let submits: string | undefined;
  const formOf =
    found instanceof HTMLInputElement ||
    found instanceof HTMLTextAreaElement ||
    found instanceof HTMLSelectElement
      ? found.form
      : null;
  if (
    (found instanceof HTMLInputElement && !buttonTypes.has(type)) ||
    found instanceof HTMLSelectElement
  ) {
    const form = formOf;
    const listed: unknown = form
      ? Object.getOwnPropertyDescriptor(
          HTMLFormElement.prototype,
          "elements"
        )?.get?.call(form)
      : undefined;
    const candidates = [
      ...(listed instanceof HTMLCollection ? [...listed] : []),
      // An image button is not in `elements`, and submits all the same.
      ...[...document.querySelectorAll("input[type=image]")].filter(
        (element) =>
          element instanceof HTMLInputElement && element.form === form
      ),
    ].toSorted((left, right) =>
      left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1
    );
    const button = form
      ? candidates.find(
          (element) =>
            (element instanceof HTMLButtonElement &&
              element.type === "submit") ||
            (element instanceof HTMLInputElement &&
              (element.type === "submit" || element.type === "image"))
        )
      : undefined;
    if (button) submits = nameOf(button) || "Submit";
  }
  // What a click at its middle would hit, when that is something else: Browser Use isTopElement.
  let covered: string | undefined;
  const box = found.getBoundingClientRect();
  if (
    box.width > 0 &&
    box.height > 0 &&
    box.bottom > 0 &&
    box.top < window.innerHeight &&
    box.right > 0 &&
    box.left < window.innerWidth
  ) {
    const rootNode = found.getRootNode();
    const finder: DocumentOrShadowRoot =
      rootNode instanceof ShadowRoot ? rootNode : document;
    const hit = finder.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2
    );
    let current: Node | null = hit;
    let inside = false;
    while (current) {
      if (current === found) {
        inside = true;
        break;
      }
      current =
        current instanceof ShadowRoot ? current.host : current.parentNode;
    }
    if (hit && !inside) {
      let layer: Element | null = hit;
      let named: Element = hit;
      while (layer && layer !== document.body) {
        named = layer;
        const style = getComputedStyle(layer);
        if (
          style.position === "fixed" ||
          style.position === "sticky" ||
          layer.getAttribute("role") === "dialog" ||
          layer.getAttribute("aria-modal") === "true"
        ) {
          break;
        }
        layer = layer.parentElement;
      }
      covered =
        clean(named.getAttribute("aria-label"), 60) ||
        clean(
          named instanceof HTMLElement ? named.innerText : named.textContent,
          60
        ) ||
        "another element";
    }
  }
  // A strip of suggestions that shows one of its items and hides the others in turn: what it
  // shows now is left out of the page text a yes is bound to, so its turning does not break the
  // yes, while every amount in it stays bound through the document's text.
  const rotatorHint =
    /carousel|slider|slide|rotat|marquee|ticker|swiper|recommend|suggest|also.?like|upsell/iu;
  let pageText = cleanLines(document.body.innerText, input.maxText * 2);
  for (const parent of document.querySelectorAll(
    "[aria-roledescription], [class], [id], [role=region]"
  )) {
    const hint = `${parent.getAttribute("aria-roledescription") ?? ""} ${parent.getAttribute("class") ?? ""} ${parent.id}`;
    if (!rotatorHint.test(hint) || parent.children.length < 2) continue;
    const kids = [...parent.children].filter(
      (kid): kid is HTMLElement => kid instanceof HTMLElement
    );
    const shownKids = kids.filter(
      (kid) => kid.offsetWidth > 0 || kid.offsetHeight > 0
    );
    if (shownKids.length === 0 || shownKids.length === kids.length) continue;
    if (shownKids.some((kid) => kid.contains(found))) continue;
    for (const kid of shownKids) {
      const words = cleanLines(kid.innerText, input.maxText);
      if (words !== "") pageText = pageText.replace(words, "");
    }
  }
  pageText = pageText.replace(/\n{2,}/gu, "\n").slice(0, input.maxText);
  // The smallest box around it that says more than its own name, up to 300 characters.
  let nearText: string | undefined;
  for (
    let around = found.parentElement;
    around && around !== document.body;
    around = around.parentElement
  ) {
    const words = clean(around.innerText, 400);
    if (words.length > 300) break;
    nearText = words;
    if (words.length > nameOf(found).length + 3) break;
  }
  // The calendar day it is (C3): an ISO date written on it, on its one dated box inside, or on a
  // box it sits in a few levels up, where a box round that one holds at least seven dated boxes of
  // its kind whose days run one after another through this one, as a date picker draws its month.
  // The page's own markup is the proof: a seat map's or a stepper's numbers carry no dates.
  const isoDay = /^\d{4}-\d{2}-\d{2}$/u;
  const dateOn = (element: Element) => {
    for (const attribute of element.attributes) {
      const value = attribute.value.trim();
      if (isoDay.test(value)) return value;
    }
    return undefined;
  };
  const dayNumber = (date: string) =>
    Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
  /** The day `cell` is, where the grid round it runs seven days or more through it. */
  const dayInGrid = (cell: Element, date: string) => {
    let grid = cell.parentElement;
    for (let out = 0; grid && out < 4; out += 1) {
      const days = new Set<number>();
      for (const other of grid.getElementsByTagName(cell.tagName)) {
        const dated = dateOn(other);
        if (dated !== undefined) days.add(dayNumber(dated));
      }
      if (days.size >= 7) {
        const mine = dayNumber(date);
        let first = mine;
        let last = mine;
        while (days.has(first - 1)) first -= 1;
        while (days.has(last + 1)) last += 1;
        return last - first + 1 >= 7 ? date : undefined;
      }
      grid = grid.parentElement;
    }
    return undefined;
  };
  const datedInside = [...found.querySelectorAll("*")].filter(
    (inner) => dateOn(inner) !== undefined
  );
  let dayOf: string | undefined;
  let cell: Element | null =
    dateOn(found) === undefined && datedInside.length === 1
      ? (datedInside[0] ?? found)
      : found;
  for (let up = 0; cell && up < 3 && dayOf === undefined; up += 1) {
    const date = dateOn(cell);
    if (date !== undefined) dayOf = dayInGrid(cell, date);
    cell = cell.parentElement;
  }
  // The layer it sits in, through open shadow roots: a dialog, a modal, a fixed or sticky box, or
  // a consent tool's own box, with what it holds besides words, so a cookie box's own choice is
  // known for one and a box that takes a card, a password or a terms tick never is (W19). With no
  // such layer, the box `nearText` read stands for it.
  const layerHint =
    /cookie|consent|onetrust|cybot|didomi|usercentrics|cmp|gdpr|privacy/iu;
  const layers: Element[] = [];
  let nearBox: Element | undefined;
  for (
    let around: Element | null = found;
    around && around !== document.body && around !== document.documentElement;
    around =
      around.parentElement ??
      (around.parentNode instanceof ShadowRoot ? around.parentNode.host : null)
  ) {
    if (
      nearBox === undefined &&
      around !== found &&
      around instanceof HTMLElement &&
      clean(around.innerText, 400) === nearText
    ) {
      nearBox = around;
    }
    const style = getComputedStyle(around);
    if (
      style.position === "fixed" ||
      style.position === "sticky" ||
      around.getAttribute("role") === "dialog" ||
      around.getAttribute("role") === "alertdialog" ||
      around.getAttribute("aria-modal") === "true" ||
      around instanceof HTMLDialogElement ||
      layerHint.test(`${around.id} ${around.getAttribute("class") ?? ""}`)
    ) {
      layers.push(around);
    }
  }
  // The innermost layer whose words are about cookies, else the innermost layer: a button bar
  // fixed inside a consent box is read as that box.
  // A box that is the press itself (a consent tool's floating settings button, often only an
  // icon) is read by its own name, which its label gives.
  const wordsOfBox = (element: Element) =>
    element === found
      ? clean(nameOf(element), 1500)
      : clean(element instanceof HTMLElement ? element.innerText : "", 1500);
  // A layer that holds most of the page's words is the page, not a box on it: many apps wrap the
  // whole page in a fixed root (KX9, the first verifier's offer letter).
  const pageLength = (document.body.innerText || "").replace(
    /\s+/gu,
    " "
  ).length;
  const notThePage = (element: Element) =>
    element === found ||
    pageLength < 600 ||
    (element instanceof HTMLElement ? element.innerText : "").replace(
      /\s+/gu,
      " "
    ).length *
      2 <
      pageLength;
  const boxes = layers.filter(notThePage);
  const layerBox =
    boxes.find((element) => /cookie/iu.test(wordsOfBox(element))) ??
    boxes[0] ??
    (nearBox !== undefined && notThePage(nearBox) ? nearBox : undefined);
  // The consent tool whose own box it sits in, by the container id each tool documents.
  const toolBoxes: readonly (readonly [string, string])[] = [
    ["OneTrust", "onetrust-consent-sdk"],
    ["Cookiebot", "CybotCookiebotDialog"],
    ["Didomi", "didomi-host"],
    ["Usercentrics", "usercentrics-root"],
  ];
  let boxTool: string | undefined;
  for (
    let around: Element | null = found;
    around && boxTool === undefined;
    around =
      around.parentElement ??
      (around.parentNode instanceof ShadowRoot ? around.parentNode.host : null)
  ) {
    const here = around;
    boxTool = toolBoxes.find(([, id]) => here.id === id)?.[0];
  }
  let boxText: string | undefined;
  let boxHolds: ("card" | "password" | "terms")[] | undefined;
  if (layerBox instanceof HTMLElement) {
    boxText = wordsOfBox(layerBox);
    const holds = new Set<"card" | "password" | "terms">();
    for (const inBox of layerBox.querySelectorAll(
      "input, select, textarea, iframe, [role=checkbox]"
    )) {
      const kind = (inBox.getAttribute("type") ?? "").toLowerCase();
      const complete = (inBox.getAttribute("autocomplete") ?? "").toLowerCase();
      const words = `${inBox.getAttribute("name") ?? ""} ${inBox.id} ${inBox.getAttribute("placeholder") ?? ""} ${inBox.getAttribute("aria-label") ?? ""} ${inBox.getAttribute("title") ?? ""}`;
      if (kind === "password" || complete.includes("password")) {
        holds.add("password");
      }
      if (
        complete.startsWith("cc-") ||
        /card.?number|cc-?num|cvc|cvv|security.?code|expir/iu.test(words) ||
        (inBox instanceof HTMLIFrameElement &&
          /card|payment|pay\b/iu.test(words))
      ) {
        holds.add("card");
      }
      if (kind === "checkbox" || inBox.getAttribute("role") === "checkbox") {
        const labelled =
          inBox instanceof HTMLInputElement && inBox.labels
            ? [...inBox.labels].map((label) => label.textContent).join(" ")
            : "";
        const beside =
          inBox.parentElement instanceof HTMLElement
            ? inBox.parentElement.innerText
            : "";
        if (
          /terms|conditions|i agree|fare rules/iu.test(
            `${labelled} ${beside} ${words}`
          )
        ) {
          holds.add("terms");
        }
      }
    }
    boxHolds = holds.size > 0 ? [...holds] : undefined;
  }
  // Where a press goes: a link's address, or the action of the form a submit button sends.
  let goesTo: string | undefined;
  let goesToOrigin: string | undefined;
  try {
    const link = found.closest("a[href]");
    const sending =
      found instanceof HTMLButtonElement ||
      (found instanceof HTMLInputElement &&
        (found.type === "submit" || found.type === "image"))
        ? found.form
        : null;
    const address =
      link instanceof HTMLAnchorElement
        ? link.href
        : sending
          ? sending.action
          : "";
    if (address !== "") {
      const parsed = new URL(address, location.href);
      goesTo = `${parsed.pathname}${parsed.search}`.slice(0, 300);
      if (parsed.origin !== location.origin) goesToOrigin = parsed.origin;
    }
  } catch {
    // An address that cannot be read says nothing about where the press goes.
  }
  // Where a press of it goes, as the page states it, for the yes to be bound to (BW54): a link's
  // own address; a submitter's formaction, else its form's action and method; for a field in a
  // form, Enter's form through its default button. Read off the attributes, never the form's
  // properties, which a field named "action" or "method" replaces. A script's own button states none.
  let destination:
    | { origin: string; path: string; method?: string | undefined }
    | undefined;
  try {
    const stated = (address: string, method: string | undefined) => {
      const parsed = new URL(address, document.baseURI);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return undefined;
      }
      return {
        origin: parsed.origin,
        path: parsed.pathname.slice(0, 200),
        method,
      };
    };
    const formOfControl = (control: Element) =>
      control instanceof HTMLButtonElement ||
      control instanceof HTMLInputElement ||
      control instanceof HTMLSelectElement ||
      control instanceof HTMLTextAreaElement
        ? control.form
        : null;
    const submitter = (control: Element) =>
      (control instanceof HTMLButtonElement &&
        (control.getAttribute("type") ?? "submit").toLowerCase() ===
          "submit") ||
      (control instanceof HTMLInputElement &&
        (control.type === "submit" || control.type === "image"));
    const fromForm = (form: HTMLFormElement, by: Element | null) => {
      const action =
        (by?.getAttribute("formaction") ?? "") ||
        (form.getAttribute("action") ?? "");
      const method = (
        (by?.getAttribute("formmethod") ?? "") ||
        (form.getAttribute("method") ?? "") ||
        "get"
      ).toLowerCase();
      return method === "dialog"
        ? undefined
        : stated(action === "" ? location.href : action, method);
    };
    const link = found.closest("a[href]");
    const form = formOfControl(found);
    if (link instanceof HTMLAnchorElement) {
      destination = stated(link.getAttribute("href") ?? "", "get");
    } else if (form !== null && submitter(found)) {
      destination = fromForm(form, found);
    } else if (
      form !== null &&
      !(found instanceof HTMLButtonElement) &&
      !(
        found instanceof HTMLInputElement &&
        ["button", "reset", "checkbox", "radio", "file"].includes(found.type)
      )
    ) {
      const fallback = Array.from(form.elements).find(submitter) ?? null;
      destination = fromForm(form, fallback);
    }
  } catch {
    // An address that cannot be read states nothing: the yes is bound to none stated.
    destination = undefined;
  }
  return {
    ref: found.getAttribute("data-oi-ref") ?? undefined,
    role,
    name: nameOf(found),
    origin: location.origin,
    fieldKind,
    secret: secret || undefined,
    enabled,
    pageText,
    submits,
    field,
    multiline: found instanceof HTMLTextAreaElement || editable || undefined,
    covered,
    inForm: formOf !== null || found.closest("form") !== null || undefined,
    path: location.pathname,
    search: location.search,
    nearText,
    dayOf,
    documentText: documentText(),
    goesTo,
    goesToOrigin,
    boxText,
    boxHolds,
    boxTool:
      boxTool !== undefined && boxText !== undefined ? boxTool : undefined,
    destination,
  };
}

/**
 * Run in the page after an action. Resolves once nothing in the document has changed for
 * `quietMs`, or at `capMs` whatever is still changing, and says which it was. A page that draws its
 * results a moment later is read once it has drawn them.
 */
export function settlePage(input: {
  readonly quietMs: number;
  readonly capMs: number;
}): Promise<{ readonly quiet: boolean; readonly waitedMs: number }> {
  return new Promise((resolve) => {
    const started = performance.now();
    let last = started;
    const observer = new MutationObserver(() => {
      last = performance.now();
    });
    observer.observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    const check = () => {
      const now = performance.now();
      if (now - last >= input.quietMs || now - started >= input.capMs) {
        observer.disconnect();
        resolve({
          quiet: now - last >= input.quietMs,
          waitedMs: Math.round(now - started),
        });
        return;
      }
      setTimeout(check, 50);
    };
    setTimeout(check, 50);
  });
}

/** What `dismissPopups` closed, each by its kind, and for a cookie box, how it was settled (W19). */
export interface Dismissed {
  readonly kind: "cookies" | "overlay";
  readonly label: string;
  readonly choice?: "rejected" | "necessary_only" | "accepted" | undefined;
}

/**
 * Run in the page. Settles a cookie or consent box by the choice that shares least (W19, ruling R3
 * of the first fixes round), in this order: the consent tool's own reject-all (BW17); else
 * necessary only through the tool's own preference centre, every optional switch off; else, in a
 * box whose words are about cookies, its own reject or necessary-only button, or its save with every
 * optional switch in it off; else, as the last resort, the tool's or that box's own accept. Never a
 * press outside the box, never in a box that holds a card field, a password, an amount or a terms
 * tick, never an accept in a box that names terms or on a page that takes a payment, and nothing on
 * a sign-in consent address but the tool's reject. Also closes a newsletter, app-install, location,
 * notification or "are you still there" overlay by its own close or dismiss control. Never clicks
 * through what an overlay covers, and never acts on an overlay it cannot name.
 */
export function dismissPopups(_input: Record<string, never>): Dismissed[] {
  const done: Dismissed[] = [];
  const shown = (element: Element | null): element is HTMLElement => {
    if (!(element instanceof HTMLElement)) return false;
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return false;
    return element.checkVisibility({
      checkOpacity: true,
      checkVisibilityCSS: true,
    });
  };
  const wordsOf = (element: Element) =>
    (element instanceof HTMLElement ? element.innerText : element.textContent)
      .replace(/\s+/gu, " ")
      .trim();
  const labelOf = (element: Element) =>
    (
      element.getAttribute("aria-label") ??
      (element instanceof HTMLInputElement ? element.value : wordsOf(element))
    )
      .replace(/\s+/gu, " ")
      .trim();
  // Each consent tool's own reject control, by the ids and attributes its documentation gives.
  const rejectors: readonly (readonly [string, string])[] = [
    ["OneTrust", "#onetrust-reject-all-handler"],
    ["Cookiebot", "#CybotCookiebotDialogBodyButtonDecline"],
    ["Didomi", "#didomi-notice-disagree-button"],
    ["Quantcast", ".qc-cmp2-summary-buttons button[mode=secondary]"],
    ["TrustArc", "#truste-consent-required"],
    ["Usercentrics", "[data-testid=uc-deny-all-button]"],
  ];
  const inShadow = (selector: string): Element | null => {
    const direct = document.querySelector(selector);
    if (direct) return direct;
    for (const host of document.querySelectorAll(
      "#usercentrics-root, [id*=consent], [id*=cmp]"
    )) {
      const found = host.shadowRoot?.querySelector(selector);
      if (found) return found;
    }
    return null;
  };
  // A press that would leave the box: a link to another page, or a button that submits a form
  // the box does not hold (KX9, the first verifier's form="checkout" reject). Never pressed.
  const staysInBox = (button: Element, box: Element | null) => {
    const link = button.closest("a[href]");
    if (link) {
      const href = (link.getAttribute("href") ?? "").trim();
      if (
        href !== "" &&
        !href.startsWith("#") &&
        !/^javascript:/iu.test(href)
      ) {
        return false;
      }
    }
    const form =
      button instanceof HTMLButtonElement || button instanceof HTMLInputElement
        ? button.form
        : null;
    // A button that names a form, or says it submits one, outside the box. A button with no type
    // inside a form round the whole page is pressed as on v0.26.0 (a known issue, KX9).
    if (
      form &&
      !(box?.contains(form) ?? false) &&
      (button.hasAttribute("form") ||
        (button.getAttribute("type") ?? "").toLowerCase() === "submit")
    ) {
      return false;
    }
    return true;
  };
  let settled = false;
  for (const [tool, selector] of rejectors) {
    const button = inShadow(selector);
    if (shown(button) && staysInBox(button, button.parentElement)) {
      button.click();
      done.push({
        kind: "cookies",
        label: `${tool}: rejected all`,
        choice: "rejected",
      });
      settled = true;
    }
  }
  // A sign-in consent screen is never a cookie box: nothing more is pressed on one.
  const consentAddress = /oauth|authori[sz]e|consent/iu.test(location.pathname);
  // What no cookie box holds (the commit gate's own rule, `cookieChoice`): a card field, a password,
  // an amount, a terms-of-sale tick, or words that ask for a card or a password.
  // Any amount: a currency sign, a known code in any case, or any three capitals, beside a number.
  // A consent framework's own capitals (a count of "842 IAB TCF partners") are no currency (KG14).
  const amount =
    /(?:\p{Sc}|(?<![\p{L}])(?:usd|eur|gbp|inr|aud|cad|sgd|chf|jpy|nzd|rs\.?)(?![\p{L}]))\s?\d|(?<![\p{L}])(?!(?:IAB|TCF|CMP)(?![\p{L}]))[A-Z]{3}(?![\p{L}])\s?\d|\d[\d.,' ]*\s?(?:\p{Sc}|(?<![\p{L}])(?!(?:IAB|TCF|CMP)(?![\p{L}]))[A-Z]{3}(?![\p{L}]))/u;
  // Words that ask for more than cookies: access to an account, an offer, a contract, a plan that
  // bills (the commit gate's own rule, `cookieChoice`, decision KX9).
  const asksMore =
    /(?<![\p{L}\p{N}])(?:wants? to (?:access|read|see|view|use|manage|send|change|connect)|(?:access|connect) (?:to )?your (?:account|data|mail|e-?mail|inbox|contacts|calendar|files|drive|profile|photos)|offers? you|job offer|offer letter|accept the offer|sign (?:it|this|here|the)|signature|contract|subscription|subscribe|free trial|trial|billed|billing|(?:per|a|each) (?:month|week)|per year|\/(?:mo|month|yr|year)|membership|auto-?renews?)(?![\p{L}\p{N}])/iu;
  const termsOfSale =
    /terms (?:and|&) conditions of (?:sale|carriage|booking)|terms of (?:sale|purchase|carriage|booking)|conditions of (?:sale|carriage)|fare rules|i agree to the (?:terms|conditions)/iu;
  const namesTerms =
    /terms (?:and|&) conditions|terms of (?:service|use)|user agreement/iu;
  const holdsMore = (box: Element) => {
    const words = wordsOf(box);
    if (
      amount.test(words) ||
      asksMore.test(words) ||
      termsOfSale.test(words) ||
      /card number|cvv|cvc|security code|password/iu.test(words)
    ) {
      return true;
    }
    for (const field of box.querySelectorAll(
      "input, select, textarea, iframe, [role=checkbox]"
    )) {
      const kind = (field.getAttribute("type") ?? "").toLowerCase();
      const complete = (field.getAttribute("autocomplete") ?? "").toLowerCase();
      const said = `${field.getAttribute("name") ?? ""} ${field.id} ${field.getAttribute("placeholder") ?? ""} ${field.getAttribute("aria-label") ?? ""} ${field.getAttribute("title") ?? ""}`;
      if (kind === "password" || complete.includes("password")) return true;
      if (
        complete.startsWith("cc-") ||
        /card.?number|cc-?num|cvc|cvv|security.?code|expir/iu.test(said) ||
        (field instanceof HTMLIFrameElement &&
          /card|payment|pay\b/iu.test(said))
      ) {
        return true;
      }
      if (kind === "checkbox" || field.getAttribute("role") === "checkbox") {
        const beside =
          field.parentElement instanceof HTMLElement
            ? field.parentElement.innerText
            : "";
        if (/terms|conditions|i agree|fare rules/iu.test(`${beside} ${said}`)) {
          return true;
        }
      }
    }
    return false;
  };
  // Every optional switch in a box turned off: a checked, enabled tick or switch. The ones a tool
  // keeps on for what is strictly necessary are disabled, and stay as they are.
  const switchOff = (scope: ParentNode) => {
    for (const toggle of scope.querySelectorAll(
      "input[type=checkbox], [role=switch], [role=checkbox]"
    )) {
      if (toggle instanceof HTMLInputElement) {
        if (toggle.checked && !toggle.disabled) toggle.click();
      } else if (
        toggle instanceof HTMLElement &&
        toggle.getAttribute("aria-checked") === "true" &&
        toggle.getAttribute("aria-disabled") !== "true"
      ) {
        toggle.click();
      }
    }
  };
  // A page that takes a payment: nothing past the tools' own reject is pressed on one (KX9).
  const paymentPage =
    /card number|cvv|cvc|pay now|place (?:your )?order|total due|amount due|due today|total to pay|grand total|order total/iu;
  const paying = paymentPage.test(wordsOf(document.body));
  // A consent tool's control is pressed only where its own label says what it does: a cookie
  // choice by its words (KX9, the first verifier's "Pay now" carrying a consent tool's class).
  const choiceLabel =
    /^(?:reject(?: all)?(?: \p{L}+)?(?: cookies)?|decline(?: all)?(?: \p{L}+)?(?: cookies)?|refuse(?: all)?(?: (?:and|&) close)?(?: cookies)?|deny(?: all)?|disagree(?: (?:to all|and close))?|(?:use |allow |accept )?(?:only )?(?:strictly )?(?:necessary|essential|required)(?: cookies)?(?: only)?|continue without (?:accepting|agreeing)\W*|save (?:my )?(?:settings|preferences|choices|selection|services)|save (?:and|&) (?:close|exit)|confirm (?:my )?(?:choices|selection|preferences)|allow selection|accept selected|accept(?: all)?(?: cookies)?|accept (?:and|&) close|allow all(?: cookies)?|allow cookies|i accept(?: cookies)?)$/iu;
  const saysChoice = (button: Element) => choiceLabel.test(labelOf(button));
  const stillOn = (scope: ParentNode) =>
    [
      ...scope.querySelectorAll(
        "input[type=checkbox], [role=switch], [role=checkbox]"
      ),
    ].filter((toggle) =>
      toggle instanceof HTMLInputElement
        ? toggle.checked && !toggle.disabled
        : toggle.getAttribute("aria-checked") === "true" &&
          toggle.getAttribute("aria-disabled") !== "true"
    ).length;
  // Necessary only through each tool's own preference centre, where its banner offers no reject.
  if (!settled && !consentAddress && !paying) {
    const oneTrust = document.querySelector("#onetrust-consent-sdk");
    const settings = document.querySelector("#onetrust-pc-btn-handler");
    const centre = oneTrust?.querySelector("#onetrust-pc-sdk") ?? null;
    // Its preference centre not drawn yet: its settings button draws it, and nothing is chosen
    // until a later look finds every optional switch off (KG14). Until KG14 the banner's accept
    // was pressed here instead, and recorded as the only choice it offered.
    if (oneTrust && !centre && shown(settings) && !holdsMore(oneTrust)) {
      // A press that only opens its settings, by its own words.
      if (
        /^(?:cookies? settings|cookie preferences|manage (?:cookies|consent preferences|preferences|settings)|customi[sz]e(?: (?:cookies|settings))?|preferences|settings)$/iu.test(
          labelOf(settings)
        ) &&
        staysInBox(settings, oneTrust)
      ) {
        settings.click();
      }
      settled = true;
    }
    if (oneTrust && centre && shown(settings) && !holdsMore(oneTrust)) {
      settings.click();
      switchOff(centre);
      const save = centre.querySelector(".save-preference-btn-handler");
      // Saved, and recorded as necessary only, only once every optional switch reads off: one
      // the centre has not drawn yet would be saved as it was (the first verifier, KX9).
      if (
        save instanceof HTMLElement &&
        stillOn(centre) === 0 &&
        saysChoice(save) &&
        staysInBox(save, oneTrust)
      ) {
        save.click();
        done.push({
          kind: "cookies",
          label: "OneTrust: necessary only",
          choice: "necessary_only",
        });
        settled = true;
      }
    }
  }
  if (!settled && !consentAddress && !paying) {
    const dialog = document.querySelector("#CybotCookiebotDialog");
    const selection = document.querySelector(
      "#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowallSelection"
    );
    if (
      dialog &&
      shown(selection) &&
      !holdsMore(dialog) &&
      saysChoice(selection) &&
      staysInBox(selection, dialog)
    ) {
      switchOff(dialog);
      if (stillOn(dialog) > 0) {
        settled = true;
      } else {
        selection.click();
        done.push({
          kind: "cookies",
          label: "Cookiebot: necessary only",
          choice: "necessary_only",
        });
        settled = true;
      }
    }
  }
  if (!settled && !consentAddress && !paying) {
    const host = document.querySelector("#didomi-host");
    const without =
      host?.querySelector(".didomi-continue-without-agreeing") ?? null;
    if (
      host &&
      shown(without) &&
      !holdsMore(host) &&
      saysChoice(without) &&
      staysInBox(without, host)
    ) {
      without.click();
      done.push({
        kind: "cookies",
        label: "Didomi: necessary only",
        choice: "necessary_only",
      });
      settled = true;
    }
  }
  if (!settled && !consentAddress && !paying) {
    const root = document.querySelector("#usercentrics-root")?.shadowRoot;
    const save = root?.querySelector("[data-testid=uc-save-button]") ?? null;
    const inRoot = root ? [...root.children] : [];
    if (
      root &&
      shown(save) &&
      saysChoice(save) &&
      inRoot.length > 0 &&
      !inRoot.some((child) => holdsMore(child)) &&
      staysInBox(save, root.firstElementChild)
    ) {
      switchOff(root);
      if (stillOn(root) > 0) {
        settled = true;
      } else {
        save.click();
        done.push({
          kind: "cookies",
          label: "Usercentrics: necessary only",
          choice: "necessary_only",
        });
        settled = true;
      }
    }
  }
  // A cookie box no tool above named: a fixed box, a dialog or a modal whose words are about
  // cookies, read whole, at most a box's length and not a page's.
  const lessLabel =
    /^(?:(?:reject|decline|refuse|deny)(?: all)?(?: (?:non-?essential|optional|additional|unnecessary))?(?: cookies)?|continue without (?:accepting|agreeing)|no,? thanks|disagree|i disagree|do not (?:consent|accept|agree)|don'?t (?:consent|accept|agree)|i do not (?:accept|agree)|alle ablehnen|ablehnen|tout refuser|refuser|rechazar(?: todo| todas)?|अस्वीकार(?: करें)?)$/iu;
  const necessaryLabel =
    /^(?:(?:use |allow |accept )?(?:only )?(?:accept )?(?:the )?(?:strictly )?(?:necessary|essential|required)(?: cookies)?(?: only)?|only accept (?:the )?(?:strictly )?(?:necessary|essential|required)(?: cookies)?|nur (?:notwendige|erforderliche)(?: cookies)?)$/iu;
  const saveLabel =
    /^(?:save (?:my )?(?:settings|preferences|choices|selection)|save (?:and|&) (?:close|exit)|confirm (?:my )?(?:choices|selection|preferences)|allow selection|accept selected)$/iu;
  const acceptLabel =
    /^(?:accept(?: all)?(?: cookies)?|accept (?:and|&) close|allow all(?: cookies)?|allow cookies|i accept(?: cookies)?)$/iu;
  const pageLength = wordsOf(document.body).length;
  const boxes =
    settled || consentAddress || paying
      ? []
      : [
          ...document.querySelectorAll(
            "[role=dialog], [role=alertdialog], [aria-modal=true], dialog[open], [id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [id*=gdpr i], [class*=gdpr i]"
          ),
        ].filter((box) => {
          if (!shown(box)) return false;
          const words = wordsOf(box);
          return (
            /(?<![\p{L}])cookies?(?![\p{L}])/iu.test(words) &&
            words.length <= 6000 &&
            (pageLength < 600 || words.length * 2 < pageLength) &&
            !holdsMore(box)
          );
        });
  const buttonsOf = (box: Element) =>
    [
      ...box.querySelectorAll(
        "button, [role=button], input[type=button], input[type=submit]"
      ),
    ].filter((button) => shown(button));
  const press = (
    box: Element,
    label: RegExp,
    choice: "rejected" | "necessary_only"
  ) => {
    const button = buttonsOf(box).find(
      (candidate) =>
        label.test(labelOf(candidate)) && staysInBox(candidate, box)
    );
    if (!(button instanceof HTMLElement)) return false;
    button.click();
    done.push({
      kind: "cookies",
      label: `cookie box: ${choice === "rejected" ? "rejected" : "necessary only"}`,
      choice,
    });
    return true;
  };
  for (const box of boxes) {
    if (settled) break;
    if (
      press(box, lessLabel, "rejected") ||
      press(box, necessaryLabel, "necessary_only")
    ) {
      settled = true;
      break;
    }
    if (buttonsOf(box).some((button) => saveLabel.test(labelOf(button)))) {
      switchOff(box);
      settled = press(box, saveLabel, "necessary_only");
    }
  }
  // The last resort: the tool's own accept, or the box's, inside that box only, and only where it
  // is the box's one button, so "the only choice it offered" is what code saw (KG14): a box with any
  // other button, a less-sharing one under a label no list above knows included, is left as it is.
  // Never in a box that names terms, and never on a page that takes a payment.
  const onlyButton = (box: Element, button: Element) =>
    buttonsOf(box).every((other) => other === button);
  if (!settled && !consentAddress && !paying) {
    const accepters: readonly (readonly [string, string, string])[] = [
      ["OneTrust", "#onetrust-banner-sdk", "#onetrust-accept-btn-handler"],
      [
        "Cookiebot",
        "#CybotCookiebotDialog",
        "#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll",
      ],
      ["Didomi", "#didomi-notice", "#didomi-notice-agree-button"],
    ];
    for (const [tool, boxOf, selector] of accepters) {
      const box = document.querySelector(boxOf);
      const button = box?.querySelector(selector) ?? null;
      if (
        box &&
        shown(button) &&
        onlyButton(box, button) &&
        !holdsMore(box) &&
        !namesTerms.test(wordsOf(box)) &&
        saysChoice(button) &&
        staysInBox(button, box)
      ) {
        button.click();
        done.push({
          kind: "cookies",
          label: `${tool}: accepted, the only choice it offered`,
          choice: "accepted",
        });
        settled = true;
        break;
      }
    }
    for (const box of boxes) {
      if (settled) break;
      if (namesTerms.test(wordsOf(box))) continue;
      const button = buttonsOf(box).find(
        (candidate) =>
          acceptLabel.test(labelOf(candidate)) && staysInBox(candidate, box)
      );
      if (button instanceof HTMLElement && onlyButton(box, button)) {
        button.click();
        done.push({
          kind: "cookies",
          label: "cookie box: accepted, the only choice it offered",
          choice: "accepted",
        });
        settled = true;
      }
    }
  }
  // An overlay that only asks for attention, closed by the control that says it closes.
  const asksAttention =
    /newsletter|subscribe to|sign up for (?:our|offers|emails)|get the app|download (?:the|our) app|open in (?:the )?app|use (?:your|my) location|share (?:your )?location|allow notifications|turn on notifications|enable notifications|push notifications|are you still there|still (?:there|browsing)|session (?:is )?about to expire/iu;
  const closes =
    /^(?:close|dismiss|no,? thanks|no thank you|not now|maybe later|later|skip|continue (?:on|in) (?:the )?(?:web|browser|website)|stay (?:on|in) (?:the )?(?:web|browser|website)|i'?m still here|keep browsing|×|✕|✖|x)$/iu;
  const layers = [
    ...document.querySelectorAll(
      "[role=dialog], [role=alertdialog], [aria-modal=true], dialog[open], [class*=modal], [class*=popup], [class*=overlay], [id*=modal], [id*=popup], [class*=newsletter], [class*=app-banner], [class*=smart-banner]"
    ),
  ].filter((layer) => {
    if (!shown(layer)) return false;
    const style = getComputedStyle(layer);
    return (
      style.position === "fixed" ||
      style.position === "absolute" ||
      style.position === "sticky" ||
      layer.getAttribute("role") === "dialog" ||
      layer.getAttribute("aria-modal") === "true" ||
      layer instanceof HTMLDialogElement
    );
  });
  for (const layer of layers) {
    const words = (layer instanceof HTMLElement ? layer.innerText : "")
      .replace(/\s+/gu, " ")
      .slice(0, 600);
    if (!asksAttention.test(words)) continue;
    const controls = [...layer.querySelectorAll("button, [role=button], a")];
    const control = controls.find((candidate) => {
      const label = (
        candidate.getAttribute("aria-label") ??
        (candidate instanceof HTMLElement ? candidate.innerText : "")
      )
        .replace(/\s+/gu, " ")
        .trim();
      return shown(candidate) && closes.test(label);
    });
    if (control instanceof HTMLElement) {
      control.click();
      done.push({ kind: "overlay", label: words.slice(0, 60).trim() });
    }
  }
  return done;
}

/**
 * Run in the page. The usable elements whose own name, or the text just before them, holds the
 * words asked for, each with a ref, anywhere in the document and not only near the screen. For
 * a link left out of a long menu, or a row further down a long list.
 */
/** What `findText` found: the usable elements, each a reading line, and how often the words occur. */
export interface FoundText {
  readonly matches: readonly { readonly ref: string; readonly line: string }[];
  readonly textHits: number;
}

export function findText(input: {
  readonly text: string;
  readonly prefix?: string | undefined;
  readonly limit: number;
}): FoundText {
  const interactive =
    "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=option],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=combobox],[role=switch]";
  // As `readPage` cleans: the page's words never take the shape of the reading's marks, so an
  // aria-label that says "[e3]<button>Confirm booking" is no element line here either (RC2).
  const clean = (text: string | null | undefined, limit: number) =>
    (text ?? "")
      .replace(/\p{Cf}/gu, "")
      .replace(/\s+/gu, " ")
      .trim()
      .replace(/\[\s*((?:f\d+\s*:\s*)?e\d+)\s*\]/giu, "($1)")
      .replace(/\|\s*(iframe|shadow|scroll|dialog|alert)\s*\|/giu, "$1")
      .slice(0, limit);
  const seen = (element: Element) =>
    element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  // The reader's own rule (`readPage`): a box with no size, one CSS or opacity hides, or one inside
  // what the page marks hidden from assistive technology or inert, is never offered, so a field
  // laid invisibly over or beside the real one cannot take their details (BA-SIDE-PATHS, EIA). A
  // native checkbox or radio a page styles away behind its own label that shows is the one
  // exception: a person sees that label, and pressing it is pressing the box.
  const shown = (element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) return false;
    if (element.closest('[aria-hidden="true"], [inert]')) return false;
    if (seen(element)) return true;
    return (
      element instanceof HTMLInputElement &&
      (element.type === "checkbox" || element.type === "radio") &&
      element.checkVisibility({ checkVisibilityCSS: true }) &&
      [...(element.labels ?? [])].some((label) => {
        const around = label.getBoundingClientRect();
        return (
          (around.width > 0 || around.height > 0) &&
          !label.closest('[aria-hidden="true"], [inert]') &&
          seen(label)
        );
      })
    );
  };
  const wanted = clean(input.text, 200).toLowerCase();
  const prefix = input.prefix ?? "";
  const root = document.documentElement;
  const counter = Number.parseInt(root.dataset.oiNextRef ?? "1", 10);
  let next = Number.isFinite(counter) ? counter : 1;
  const matches: { ref: string; line: string }[] = [];
  if (wanted === "") return { matches, textHits: 0 };
  for (const element of document.querySelectorAll(interactive)) {
    if (matches.length >= input.limit) break;
    if (!(element instanceof HTMLElement)) continue;
    const name = clean(
      element.getAttribute("aria-label") ?? element.innerText,
      120
    );
    const context = clean(element.parentElement?.innerText, 200);
    if (!`${name} ${context}`.toLowerCase().includes(wanted)) continue;
    if (!shown(element)) continue;
    let ref = element.getAttribute("data-oi-ref");
    if (!ref || !ref.startsWith(prefix)) {
      ref = `${prefix}e${String(next)}`;
      next += 1;
      element.setAttribute("data-oi-ref", ref);
    }
    matches.push({
      ref,
      line: `[${ref}]<${element.tagName.toLowerCase()}>${name}${context && context !== name ? ` (in "${context.slice(0, 100)}")` : ""}`,
    });
  }
  root.dataset.oiNextRef = String(next);
  const body = document.body.innerText.toLowerCase();
  let textHits = 0;
  for (
    let at = body.indexOf(wanted);
    at !== -1 && textHits < 99;
    at = body.indexOf(wanted, at + 1)
  ) {
    textHits += 1;
  }
  return { matches, textHits };
}

/**
 * Run in the page. Scrolls the page, or one box that scrolls on its own, by a number of its own
 * heights, and says where it got to.
 *
 * The box is the one that really scrolls (wave 3c K item 1, from both studies' scroller layouts):
 * from a ref, its nearest scrolling ancestor, crossing shadow roots, body and html included; with
 * no ref, the scroller under the middle of the screen, and the window only when nothing there
 * scrolls. In `aim`, nothing moves: it marks that box, and says where its visible middle is, so
 * the adapter can turn a trusted wheel there. In `check`, it says whether the marked box moved
 * since `aim`, and scrolls it by script when the wheel did not. With no phase, it scrolls by
 * script at once, as an engine with no trusted input does.
 */
/** Where a scroll got to: whether anything moved, and how many screens are left below. */
export interface Scrolled {
  readonly moved: boolean;
  readonly below: number;
  /** For `aim`: the middle of the box's visible part, in the page's own pixels. */
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  /** For `aim`: one of the box's own pages, in pixels, so a wheel of `pages` of them moves it as far. */
  readonly height?: number | undefined;
  /** For `check`: the wheel moved it, or the script had to. */
  readonly by?: "wheel" | "script" | undefined;
}

export function scrollPage(input: {
  readonly ref?: string | undefined;
  readonly pages: number;
  readonly phase?: "aim" | "check" | undefined;
}): Scrolled {
  const markName = "data-oi-scrolling";
  const root = document.documentElement;
  const scrolls = (element: Element) =>
    /(?:auto|scroll|overlay)/u.test(getComputedStyle(element).overflowY) &&
    element.scrollHeight > element.clientHeight + 1 &&
    element.clientHeight > 0;
  // The window scrolls the page unless html holds it still; then body, or a box, does.
  const windowScrolls = () =>
    getComputedStyle(root).overflowY !== "hidden" &&
    Math.max(root.scrollHeight, document.body.scrollHeight) >
      window.innerHeight + 1;
  const up = (element: Element): Element | null => {
    if (element.parentElement) return element.parentElement;
    const rootNode = element.getRootNode();
    return rootNode instanceof ShadowRoot ? rootNode.host : null;
  };
  // The scroller a box is in, or none for the window. html scrolling is the window's own.
  const scrollerFrom = (start: Element | null) => {
    let box = start;
    while (box && box !== root) {
      if (scrolls(box)) {
        if (box === document.body && windowScrolls()) return null;
        return box;
      }
      box = up(box);
    }
    return null;
  };
  const find = () => {
    if (input.phase === "check") {
      // The mark may be inside an open shadow root, so the search goes into each.
      const search = (scope: Document | ShadowRoot): Element | null => {
        const here = scope.querySelector(`[${markName}]`);
        if (here) return here;
        for (const element of scope.querySelectorAll("*")) {
          const inner = element.shadowRoot ? search(element.shadowRoot) : null;
          if (inner) return inner;
        }
        return null;
      };
      const marked = search(document);
      return { box: marked === root ? null : marked, marked };
    }
    if (input.ref !== undefined) {
      const named = document.querySelector(
        `[data-oi-ref="${CSS.escape(input.ref)}"]`
      );
      return { box: scrollerFrom(named), marked: null };
    }
    // With no ref: the window when it scrolls the page, and otherwise the scroller under the
    // middle of the screen. A window with another scroller under its middle (a fixed chat panel)
    // is not wheeled there, or the panel would move instead: it is scrolled by script.
    const middle = document.elementFromPoint(
      window.innerWidth / 2,
      window.innerHeight / 2
    );
    let deepest = middle;
    // A point inside an open shadow root names its host; go down to what is really there.
    while (deepest?.shadowRoot) {
      const inner = deepest.shadowRoot.elementFromPoint(
        window.innerWidth / 2,
        window.innerHeight / 2
      );
      if (!inner || inner === deepest) break;
      deepest = inner;
    }
    const under = scrollerFrom(deepest);
    if (windowScrolls())
      return { box: null, marked: null, blocked: under !== null };
    return { box: under, marked: null };
  };
  const found: {
    box: Element | null;
    marked: Element | null;
    blocked?: boolean;
  } = find();
  const { box, marked } = found;
  const height = box ? box.clientHeight : window.innerHeight;
  const topOf = () => (box ? box.scrollTop : window.scrollY);
  const belowOf = () => {
    const whole = box
      ? box.scrollHeight
      : Math.max(root.scrollHeight, document.body.scrollHeight);
    return Math.max(0, whole - topOf() - height) / height;
  };
  if (input.phase === "aim") {
    for (const old of document.querySelectorAll(`[${markName}]`)) {
      old.removeAttribute(markName);
    }
    for (const holder of document.querySelectorAll("*")) {
      for (const old of holder.shadowRoot?.querySelectorAll(`[${markName}]`) ??
        []) {
        old.removeAttribute(markName);
      }
    }
    const target = box ?? root;
    target.setAttribute(markName, String(topOf()));
    const rect = box
      ? box.getBoundingClientRect()
      : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    const left = Math.max(0, rect.left);
    const right = Math.min(window.innerWidth, rect.right);
    const top = Math.max(0, rect.top);
    const bottom = Math.min(window.innerHeight, rect.bottom);
    if (found.blocked === true) return { moved: false, below: belowOf() };
    return {
      moved: false,
      below: belowOf(),
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
      height,
    };
  }
  if (input.phase === "check") {
    const before = Number.parseFloat(marked?.getAttribute(markName) ?? "");
    marked?.removeAttribute(markName);
    if (Number.isFinite(before) && Math.abs(topOf() - before) >= 1) {
      return { moved: true, below: belowOf(), by: "wheel" };
    }
  }
  const before = topOf();
  if (box) {
    box.scrollBy({ top: box.clientHeight * input.pages, behavior: "instant" });
  } else {
    window.scrollBy({
      top: window.innerHeight * input.pages,
      behavior: "instant",
    });
  }
  return {
    moved: topOf() !== before,
    below: belowOf(),
    by: input.phase === "check" ? "script" : undefined,
  };
}

/**
 * Run in the page on a select or a listbox: the choice that matches, ignoring case and spacing,
 * whole first and then as a part, or every choice there is when none does. Browser Use's option
 * matching, re-expressed.
 */
/** The choice that matched, with a ref for a listbox's option, and every choice there is. */
export interface OptionMatch {
  readonly match?: string | undefined;
  readonly optionRef?: string | undefined;
  readonly choices: readonly string[];
}

export function matchOption(input: {
  readonly ref: string;
  readonly option: string;
}): OptionMatch {
  const clean = (text: string | null | undefined) =>
    (text ?? "").replace(/\s+/gu, " ").trim();
  const element = document.querySelector(
    `[data-oi-ref="${CSS.escape(input.ref)}"]`
  );
  if (!element) return { choices: [] };
  const wanted = clean(input.option).toLowerCase();
  if (element instanceof HTMLSelectElement) {
    const labels = [...element.options].map((option) =>
      clean(option.textContent)
    );
    const values = [...element.options].map((option) => option.value);
    const index =
      labels.findIndex((label) => label.toLowerCase() === wanted) === -1
        ? values.findIndex((value) => value.toLowerCase() === wanted) === -1
          ? labels.findIndex((label) => label.toLowerCase().includes(wanted))
          : values.findIndex((value) => value.toLowerCase() === wanted)
        : labels.findIndex((label) => label.toLowerCase() === wanted);
    return {
      match: index === -1 ? undefined : labels[index],
      choices: labels.slice(0, 30),
    };
  }
  // A listbox: its own options, or the ones its control points at.
  const controlled =
    element.getAttribute("aria-controls") ?? element.getAttribute("aria-owns");
  const list =
    (controlled ? document.getElementById(controlled) : null) ?? element;
  const options = [...list.querySelectorAll("[role=option]")];
  const labels = options.map((option) =>
    clean(
      option.getAttribute("aria-label") ??
        (option instanceof HTMLElement ? option.innerText : option.textContent)
    )
  );
  let index = labels.findIndex((label) => label.toLowerCase() === wanted);
  if (index === -1)
    index = labels.findIndex((label) => label.toLowerCase().includes(wanted));
  const chosen = index === -1 ? undefined : options[index];
  let optionRef: string | undefined;
  if (chosen) {
    optionRef = chosen.getAttribute("data-oi-ref") ?? undefined;
    if (!optionRef) {
      const root = document.documentElement;
      const counter = Number.parseInt(root.dataset.oiNextRef ?? "1", 10);
      const next = Number.isFinite(counter) ? counter : 1;
      const prefix = /^f\d+:/u.exec(input.ref)?.[0] ?? "";
      optionRef = `${prefix}e${String(next)}`;
      chosen.setAttribute("data-oi-ref", optionRef);
      root.dataset.oiNextRef = String(next + 1);
    }
  }
  return {
    match: index === -1 ? undefined : labels[index],
    optionRef,
    choices: labels.slice(0, 30),
  };
}
