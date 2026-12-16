/* An engine sends each function's own source text into the page, so its helpers have to live inside it, and each program is one function. */
/**
 * The page programs the field ladder runs (BW27, BW28, BW29): our own code, run in the page through
 * `inPage`, never anything a model wrote. Each finds its element by the ref the reading stamped on
 * it, through open shadow roots, and reads or does one small thing: says what a field is and why it
 * cannot take a value, finds the suggestions a field drew, chooses a hidden native select's option,
 * finds the visible stand-in for a styled checkbox, or finds a calendar's day and its month
 * buttons. A program returns plain data; nothing here reads a secret field's value.
 *
 * Each program is self-contained, since it travels as its own source text: what two share is
 * written in each.
 */

/** Why a field cannot take a value now, by code (the port's `FieldBlock`, less `not_set`). */
type Block =
  | "hidden"
  | "disabled"
  | "read_only"
  | "covered"
  | "unstable"
  | "not_a_field";

/**
 * What a field is: `input` (a native text field or a textarea), `select` (a native select),
 * `editable` (a contenteditable region), `opener` (a box that becomes a field or opens a list when
 * pressed: a combobox, a textbox or searchbox role on no native field, a button with a popup), a
 * `checkable` (a checkbox, a radio, a switch), or `other`.
 */
export interface FieldState {
  readonly found: boolean;
  readonly kind?:
    | "input"
    | "select"
    | "editable"
    | "opener"
    | "checkable"
    | "other"
    | undefined;
  /** The first reason it cannot take a value as it is, where one holds. */
  readonly block?: Block | undefined;
  /** It suggests as it is typed into: a combobox, `aria-autocomplete`, a `list`, or a listbox it names. */
  readonly suggests?: boolean | undefined;
  /** A native `type=date` field. */
  readonly nativeDate?: boolean | undefined;
  /** The date format the field's own placeholder, label or hint writes, such as `DD/MM/YYYY`. */
  readonly dateFormat?: string | undefined;
  /** It names a date by its own words (a date, a check-in, a departure), so a calendar may be its. */
  readonly dateWords?: boolean | undefined;
  /** It is a secret field (a password, a card, a code): nothing is typed into it by keys. */
  readonly secret?: boolean | undefined;
}

/** Run in the page: what the field the ref names is, and why it cannot take a value now. */
export async function fieldState(input: {
  readonly ref: string;
}): Promise<FieldState> {
  const selector = `[data-oi-ref="${CSS.escape(input.ref)}"]`;
  const deep = (scope: Document | ShadowRoot): Element | null => {
    const here = scope.querySelector(selector);
    if (here) return here;
    for (const host of scope.querySelectorAll("*")) {
      if (host.shadowRoot) {
        const inner = deep(host.shadowRoot);
        if (inner) return inner;
      }
    }
    return null;
  };
  const element = deep(document);
  if (!element) return { found: false };
  const role = (element.getAttribute("role") ?? "").toLowerCase();
  const textTypes = [
    "",
    "text",
    "search",
    "email",
    "tel",
    "url",
    "number",
    "password",
    "date",
    "datetime-local",
    "month",
    "week",
    "time",
  ];
  const isEditable =
    element instanceof HTMLElement && element.isContentEditable;
  let kind: FieldState["kind"] = "other";
  if (element instanceof HTMLTextAreaElement) kind = "input";
  else if (element instanceof HTMLInputElement) {
    const type = element.type.toLowerCase();
    if (type === "checkbox" || type === "radio") kind = "checkable";
    else if (textTypes.includes(type)) kind = "input";
  } else if (element instanceof HTMLSelectElement) kind = "select";
  else if (isEditable) kind = "editable";
  else if (["checkbox", "radio", "switch", "menuitemcheckbox"].includes(role))
    kind = "checkable";
  else if (
    ["combobox", "textbox", "searchbox", "spinbutton", "listbox"].includes(
      role
    ) ||
    (element.getAttribute("aria-haspopup") ?? "false") !== "false" ||
    element.hasAttribute("aria-expanded")
  ) {
    kind = "opener";
  }
  const secret =
    element instanceof HTMLInputElement &&
    (element.type === "password" ||
      element.autocomplete.startsWith("cc-") ||
      element.autocomplete === "one-time-code");
  const controlled =
    element.getAttribute("aria-controls") ?? element.getAttribute("aria-owns");
  // The list it names, in its own open shadow root first, as the page itself resolves the id.
  const ownRoot = element.getRootNode();
  const named =
    controlled === null
      ? null
      : ((ownRoot instanceof ShadowRoot
          ? ownRoot.getElementById(controlled)
          : null) ?? document.getElementById(controlled));
  const suggests =
    role === "combobox" ||
    element.hasAttribute("aria-autocomplete") ||
    element.hasAttribute("list") ||
    named?.getAttribute("role") === "listbox";

  // What the field says about itself: its placeholder, its label, its hint.
  const describedBy = (element.getAttribute("aria-describedby") ?? "")
    .split(/\s+/u)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
  const labels =
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
      ? [...(element.labels ?? [])].map((label) => label.textContent).join(" ")
      : "";
  const said = [
    element.getAttribute("placeholder"),
    element.getAttribute("aria-label"),
    element.getAttribute("title"),
    element.getAttribute("data-format"),
    describedBy,
    labels,
  ]
    .filter((text): text is string => text !== null && text !== "")
    .join(" ");
  const format =
    /\b(dd?|mm?|yy(?:yy)?)([/.\- ])(dd?|mm?|mmm|yy(?:yy)?)\2(dd?|mm?|yy(?:yy)?)\b/iu.exec(
      said
    );
  const dateFormat = format?.[0];
  const dateWords =
    /\bdate\b|check.?in|check.?out|depart|return|arriv|travel|when\b|\bday\b/iu.test(
      `${said} ${element.getAttribute("name") ?? ""} ${element.id}`
    );
  const nativeDate =
    element instanceof HTMLInputElement && element.type === "date";

  const base: FieldState = {
    found: true,
    kind,
    suggests,
    nativeDate,
    dateFormat,
    dateWords,
    secret,
  };

  // Shown at all: a box with size, and not hidden by CSS or opacity.
  let box = element.getBoundingClientRect();
  const shown =
    box.width > 0 &&
    box.height > 0 &&
    element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  if (!shown) return { ...base, block: "hidden" };
  if (
    (element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLButtonElement) &&
    element.matches(":disabled")
  ) {
    return { ...base, block: "disabled" };
  }
  if (element.closest('[aria-disabled="true"]')) {
    return { ...base, block: "disabled" };
  }
  if (
    ((element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement) &&
      element.readOnly) ||
    element.getAttribute("aria-readonly") === "true"
  ) {
    return { ...base, block: "read_only" };
  }
  // On screen, then still across two frames: a box that keeps moving is never acted on.
  const onScreen =
    box.bottom > 0 &&
    box.right > 0 &&
    box.top < innerHeight &&
    box.left < innerWidth;
  if (!onScreen) {
    element.scrollIntoView({ block: "center", inline: "center" });
  }
  const frame = () =>
    new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      requestAnimationFrame(finish);
      setTimeout(finish, 60);
    });
  await frame();
  box = element.getBoundingClientRect();
  await frame();
  const later = element.getBoundingClientRect();
  if (
    Math.abs(later.left - box.left) > 1 ||
    Math.abs(later.top - box.top) > 1 ||
    Math.abs(later.width - box.width) > 1 ||
    Math.abs(later.height - box.height) > 1
  ) {
    return { ...base, block: "unstable" };
  }
  // What a press at its middle would hit, through open shadow roots, as the click's own check reads.
  const x = later.left + later.width / 2;
  const y = later.top + later.height / 2;
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  const controlOf = (from: Element) => {
    const label = from.closest("label");
    return label && !from.closest("input,select,textarea,button")
      ? (label.control ?? from)
      : from;
  };
  const rootNode = element.getRootNode();
  const host = rootNode instanceof ShadowRoot ? rootNode.host : undefined;
  if (
    hit &&
    hit !== element &&
    !element.contains(hit) &&
    hit !== host &&
    controlOf(hit) !== element &&
    !hit.contains(element)
  ) {
    return { ...base, block: "covered" };
  }
  if (kind === "other") return { ...base, block: "not_a_field" };
  return base;
}

/** The field that has focus now, by the ref stamped on it, or that it is a secret one. */
export interface FocusedField {
  readonly ref?: string | undefined;
  readonly secret?: boolean | undefined;
}

/**
 * Run in the page: whatever has focus now, as a field keys may go to, with a ref stamped on it so
 * it can be read back. Nothing for a secret field, a frame, or the page itself.
 */
export function focusedField(input: { readonly prefix: string }): FocusedField {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  if (
    !active ||
    active === document.body ||
    active === document.documentElement
  )
    return {};
  if (active instanceof HTMLIFrameElement) return {};
  // Focus in another document altogether (a frame, or the page round this one): no field here.
  if (!document.hasFocus()) return {};
  const secret =
    (active instanceof HTMLInputElement &&
      (active.type === "password" ||
        active.autocomplete.startsWith("cc-") ||
        active.autocomplete === "one-time-code")) ||
    active.closest('[data-vault-secret="true"]') !== null;
  if (secret) return { secret: true };
  const editable =
    active instanceof HTMLTextAreaElement ||
    (active instanceof HTMLInputElement &&
      ![
        "checkbox",
        "radio",
        "button",
        "submit",
        "reset",
        "image",
        "file",
      ].includes(active.type) &&
      !active.readOnly &&
      !active.disabled) ||
    (active instanceof HTMLElement && active.isContentEditable);
  if (!editable) return {};
  let ref = active.getAttribute("data-oi-ref");
  if (!ref) {
    const root = document.documentElement;
    const counter = Number.parseInt(root.dataset.oiNextRef ?? "1", 10);
    const next = Number.isFinite(counter) ? counter : 1;
    ref = `${input.prefix}e${String(next)}`;
    active.setAttribute("data-oi-ref", ref);
    root.dataset.oiNextRef = String(next + 1);
  }
  return { ref };
}

/** What a field holds, as a person sees it: never a secret field's value. */
export interface FieldHolds {
  readonly found: boolean;
  readonly value?: string | undefined;
  readonly checked?: boolean | undefined;
  readonly secret?: boolean | undefined;
}

/**
 * Run in the page: what a field holds now, as a person sees it: a text field's value, a select's
 * chosen option's words, a check's state, or a region's text. Never a secret field's value.
 */
export function fieldHolds(input: { readonly ref: string }): FieldHolds {
  const selector = `[data-oi-ref="${CSS.escape(input.ref)}"]`;
  const deep = (scope: Document | ShadowRoot): Element | null => {
    const here = scope.querySelector(selector);
    if (here) return here;
    for (const host of scope.querySelectorAll("*")) {
      if (host.shadowRoot) {
        const inner = deep(host.shadowRoot);
        if (inner) return inner;
      }
    }
    return null;
  };
  const element = deep(document);
  if (!element) return { found: false };
  if (
    (element instanceof HTMLInputElement &&
      (element.type === "password" ||
        element.autocomplete.startsWith("cc-") ||
        element.autocomplete === "one-time-code")) ||
    element.closest('[data-vault-secret="true"]')
  ) {
    return { found: true, secret: true };
  }
  if (
    element instanceof HTMLInputElement &&
    (element.type === "checkbox" || element.type === "radio")
  ) {
    return { found: true, checked: element.checked };
  }
  const ariaChecked = element.getAttribute("aria-checked");
  if (ariaChecked !== null) {
    return { found: true, checked: ariaChecked === "true" };
  }
  if (element instanceof HTMLSelectElement) {
    return {
      found: true,
      value: element.selectedOptions[0]?.textContent ?? "",
    };
  }
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  ) {
    return { found: true, value: element.value };
  }
  // A box round a field (a combobox's wrapper): the field inside it.
  const inner = element.querySelector("input:not([type=hidden]), textarea");
  if (
    inner instanceof HTMLInputElement ||
    inner instanceof HTMLTextAreaElement
  ) {
    return { found: true, value: inner.value };
  }
  return {
    found: true,
    value:
      element instanceof HTMLElement ? element.innerText : element.textContent,
  };
}

/** Whether a hidden select's option was chosen, and the words it shows then. */
export interface HiddenChoice {
  readonly chose: boolean;
  readonly holds?: string | undefined;
}

/**
 * Run in the page on a native select whose own box is not shown, as when a site draws its own
 * face over it: the option whose words or value are `option`, chosen as a person's choice is, with
 * the input and change events the page listens for. Says what it holds afterwards.
 */
export function chooseHiddenOption(input: {
  readonly ref: string;
  readonly option: string;
}): HiddenChoice {
  const element = document.querySelector(
    `[data-oi-ref="${CSS.escape(input.ref)}"]`
  );
  if (!(element instanceof HTMLSelectElement) || element.disabled)
    return { chose: false };
  const clean = (text: string | null | undefined) =>
    (text ?? "").replace(/\s+/gu, " ").trim().toLowerCase();
  const wanted = clean(input.option);
  const options = [...element.options];
  const index = options.findIndex(
    (option) =>
      !option.disabled &&
      (clean(option.textContent) === wanted || clean(option.value) === wanted)
  );
  if (index === -1) return { chose: false };
  element.selectedIndex = index;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return {
    chose: true,
    holds: element.selectedOptions[0]?.textContent ?? "",
  };
}

/** The ref of what a person presses for a hidden checkbox, where one is shown. */
export interface StandIn {
  readonly ref?: string | undefined;
}

/**
 * Run in the page on a checkbox or radio that is not itself shown (a site's styled box drawn over a
 * hidden one): the visible thing a person presses for it, its own label or the box round it that
 * plays its role, with a ref stamped on it. Nothing where none is shown.
 */
export function checkStandIn(input: {
  readonly ref: string;
  readonly prefix: string;
}): StandIn {
  const element = document.querySelector(
    `[data-oi-ref="${CSS.escape(input.ref)}"]`
  );
  if (!element) return {};
  const shown = (candidate: Element) => {
    const box = candidate.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      candidate.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true,
      })
    );
  };
  const labels =
    element instanceof HTMLInputElement ? [...(element.labels ?? [])] : [];
  const candidates = [
    ...labels,
    element.closest('[role="checkbox"],[role="switch"],[role="radio"]'),
    element.parentElement?.closest("label") ?? null,
  ].filter((candidate): candidate is Element => candidate !== null);
  const found = candidates.find(shown);
  if (!found) return {};
  let ref = found.getAttribute("data-oi-ref");
  if (!ref) {
    const root = document.documentElement;
    const counter = Number.parseInt(root.dataset.oiNextRef ?? "1", 10);
    const next = Number.isFinite(counter) ? counter : 1;
    ref = `${input.prefix}e${String(next)}`;
    found.setAttribute("data-oi-ref", ref);
    root.dataset.oiNextRef = String(next + 1);
  }
  return { ref };
}

/** One suggestion: its ref, its words for code to match, and whether it would leave the page. */
interface Suggestion {
  readonly ref: string;
  readonly label: string;
  readonly leaves: boolean;
}

/** The suggestions found after typing, none before. */
export interface Suggestions {
  readonly found: readonly Suggestion[];
}

/**
 * Run in the page before typing (`phase: "mark"`), and again after (`phase: "find"`): the
 * suggestions a field drew (BW28). Found by code, in this order: the options of the listbox the
 * field names (`aria-controls`, `aria-owns`); options of any listbox newly shown; else a list newly
 * shown after typing, a box of short rows with no field of their own, nearest the field, which is
 * how a list of plain boxes in a portal at the end of the page shows. Each gets a ref and the mark
 * that makes the reading show it as an option. At most `most`, in the page's order.
 */
export function suggestionsOf(input: {
  readonly ref: string;
  readonly phase: "mark" | "find";
  readonly prefix: string;
  readonly most: number;
}): Suggestions {
  const seenKey = Symbol.for("oi.shown-before-typing");
  const shown = (element: Element) => {
    const box = element.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    );
  };
  // Every element of the page, through open shadow roots, as the reading walks it (BW37): a
  // combobox inside a web component, and the list it draws there, are found as in the light DOM.
  const deep = (scope: Document | ShadowRoot | Element): Element[] => {
    const found: Element[] = [];
    for (const element of scope.querySelectorAll("*")) {
      found.push(element);
      if (element.shadowRoot) found.push(...deep(element.shadowRoot));
    }
    return found;
  };
  const all = () => deep(document.body);
  if (input.phase === "mark") {
    const before = new WeakSet<Element>();
    for (const element of all()) if (shown(element)) before.add(element);
    // Kept on this document alone, for the find that follows the typing: a page's own state, gone
    // with the document, never ours.
    Object.defineProperty(document, seenKey, {
      value: before,
      configurable: true,
      writable: true,
    });
    return { found: [] };
  }
  const kept: unknown = Object.getOwnPropertyDescriptor(
    document,
    seenKey
  )?.value;
  const before = kept instanceof WeakSet ? kept : new WeakSet<Element>();
  const selector = `[data-oi-ref="${CSS.escape(input.ref)}"]`;
  const field =
    document.querySelector(selector) ??
    all().find((element) => element.matches(selector)) ??
    null;
  const clean = (text: string | null | undefined) =>
    (text ?? "").replace(/\s+/gu, " ").trim();
  const labelOf = (element: Element) =>
    clean(
      element.getAttribute("aria-label") ??
        (element instanceof HTMLElement
          ? element.innerText
          : element.textContent)
    ).slice(0, 120);
  const nearField = (element: Element) => {
    if (!field) return 0;
    const a = field.getBoundingClientRect();
    const b = element.getBoundingClientRect();
    return Math.abs(b.top - a.bottom) + Math.abs(b.left - a.left) / 4;
  };
  const isNew = (element: Element) => shown(element) && !before.has(element);

  let rows: Element[] = [];
  const controlled =
    field?.getAttribute("aria-controls") ?? field?.getAttribute("aria-owns");
  // The list it names, in its own shadow root first, as the page itself resolves the id.
  const fieldRoot = field?.getRootNode();
  const list = controlled
    ? ((fieldRoot instanceof ShadowRoot
        ? fieldRoot.getElementById(controlled)
        : null) ?? document.getElementById(controlled))
    : null;
  if (list && shown(list)) {
    rows = [...list.querySelectorAll('[role="option"]')].filter(shown);
  }
  if (rows.length === 0) {
    rows = all()
      .filter(
        (option) =>
          option.matches('[role="option"]') &&
          option.closest('[role="listbox"]') !== null
      )
      .filter(isNew)
      .filter((option) => option !== field);
  }
  if (rows.length === 0 && field) {
    // A list newly shown: boxes of short rows, none holding a field, nearest the field.
    const groups = new Map<Element, Element[]>();
    for (const element of all()) {
      if (!isNew(element)) continue;
      if (
        element === field ||
        element.contains(field) ||
        field.contains(element)
      )
        continue;
      const parent = element.parentElement;
      if (!parent || parent === document.body) continue;
      const words = labelOf(element);
      if (words === "" || words.length > 120) continue;
      if (element.querySelector("input,textarea,select")) continue;
      const kin = groups.get(parent) ?? [];
      kin.push(element);
      groups.set(parent, kin);
    }
    let best: Element[] = [];
    let bestNear = Number.POSITIVE_INFINITY;
    for (const [parent, kin] of groups) {
      // Rows are the box's own children, every one shown, and the box itself came with them.
      const children = [...parent.children].filter(shown);
      if (children.length === 0 || kin.length !== children.length) continue;
      if (!isNew(parent) && kin.length < 2) continue;
      const near = nearField(parent);
      if (near < bestNear || (near === bestNear && kin.length > best.length)) {
        best = kin;
        bestNear = near;
      }
    }
    rows = best;
  }
  const root = document.documentElement;
  const found = rows.slice(0, Math.max(0, input.most)).map((row) => {
    let ref = row.getAttribute("data-oi-ref");
    if (!ref) {
      const counter = Number.parseInt(root.dataset.oiNextRef ?? "1", 10);
      const next = Number.isFinite(counter) ? counter : 1;
      ref = `${input.prefix}e${String(next)}`;
      row.setAttribute("data-oi-ref", ref);
      root.dataset.oiNextRef = String(next + 1);
    }
    row.setAttribute("data-oi-choice", "");
    // A row that is or holds a link to another page, or a submit, may take the browser away.
    const link = row.closest("a[href]") ?? row.querySelector("a[href]");
    const submits =
      row.closest('button[type="submit"],input[type="submit"]') !== null ||
      row.querySelector('button[type="submit"],input[type="submit"]') !== null;
    const leaves =
      submits ||
      (link instanceof HTMLAnchorElement &&
        link.href !== "" &&
        !link.href.startsWith("javascript:") &&
        new URL(link.href, location.href).href.split("#")[0] !==
          location.href.split("#")[0]);
    return { ref, label: labelOf(row), leaves };
  });
  return { found };
}

/** The day's cell to press, or the button that moves the calendar toward it, or which way. */
export interface CalendarStep {
  readonly day?: string | undefined;
  readonly dayOff?: boolean | undefined;
  readonly move?: string | undefined;
  readonly direction?: "next" | "back" | undefined;
}

/**
 * Run in the page while a calendar is open (BW29): the day cell for `iso`, by the date its own
 * markup writes (`data-iso`, `data-date`, `datetime`, or an `aria-label` or `title` that names the
 * day), with a ref stamped on it; else the calendar's own button that moves it toward that day, by
 * the months its shown days say, found inside the calendar and never one that submits a form or
 * links to another page; else nothing. A day switched off is never pressed.
 */
export function calendarStep(input: {
  readonly iso: string;
  readonly prefix: string;
}): CalendarStep {
  const months = [
    "jan",
    "feb",
    "mar",
    "apr",
    "may",
    "jun",
    "jul",
    "aug",
    "sep",
    "oct",
    "nov",
    "dec",
  ];
  const shown = (element: Element) => {
    const box = element.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    );
  };
  const pad = (n: number) => String(n).padStart(2, "0");
  const isoOf = (year: number, month: number, day: number) =>
    `${String(year)}-${pad(month)}-${pad(day)}`;
  // A date as words write it: "Friday, January 15, 2027", "15 January 2027", "2027-01-15".
  const dateIn = (words: string): string | undefined => {
    const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/u.exec(words);
    if (iso) return iso[0];
    const lower = words.toLowerCase();
    const monthAt = months.findIndex((month) =>
      new RegExp(`\\b${month}[a-z]*\\b`, "u").test(lower)
    );
    if (monthAt === -1) return undefined;
    const year = /\b(\d{4})\b/u.exec(lower)?.[1];
    const day = /\b(\d{1,2})(?:st|nd|rd|th)?\b/u.exec(
      lower.replace(/\b\d{4}\b/gu, "")
    )?.[1];
    if (year === undefined || day === undefined) return undefined;
    return isoOf(Number(year), monthAt + 1, Number(day));
  };
  const cellDate = (element: Element) => {
    for (const name of ["data-iso", "data-date", "datetime", "data-day"]) {
      const value = element.getAttribute(name);
      if (value && /^\d{4}-\d{2}-\d{2}/u.test(value)) return value.slice(0, 10);
    }
    const said =
      element.getAttribute("aria-label") ?? element.getAttribute("title");
    return said ? dateIn(said) : undefined;
  };
  const stamp = (element: Element) => {
    let ref = element.getAttribute("data-oi-ref");
    if (!ref) {
      const root = document.documentElement;
      const counter = Number.parseInt(root.dataset.oiNextRef ?? "1", 10);
      const next = Number.isFinite(counter) ? counter : 1;
      ref = `${input.prefix}e${String(next)}`;
      element.setAttribute("data-oi-ref", ref);
      root.dataset.oiNextRef = String(next + 1);
    }
    return ref;
  };
  // Days of a month drawn as one: cells inside a grid, a table, a dialog or a picker that holds at
  // least seven dated cells, as the reading's own day mark asks (C3). A button elsewhere whose
  // words name a day is never one.
  const holderOf = (element: Element) =>
    element.closest(
      '[role="grid"],table,[role="dialog"],[class*="calendar" i],[class*="picker" i]'
    );
  const candidates = [
    ...document.querySelectorAll(
      "[data-iso],[data-date],[datetime],[data-day],[aria-label],[title]"
    ),
  ]
    .filter(shown)
    .map((element) => ({
      element,
      date: cellDate(element),
      holder: holderOf(element),
    }))
    .filter(
      (one): one is { element: Element; date: string; holder: Element } =>
        one.date !== undefined && one.holder !== null
    );
  const perHolder = new Map<Element, number>();
  for (const { holder } of candidates) {
    perHolder.set(holder, (perHolder.get(holder) ?? 0) + 1);
  }
  const dated = candidates.filter(
    ({ holder }) => (perHolder.get(holder) ?? 0) >= 7
  );
  const target = dated.find(({ date }) => date === input.iso);
  if (target) {
    // The thing a person presses: the cell itself, or the button inside it.
    const pressable = target.element.matches(
      "button,[role=button],[role=gridcell],a[href],td"
    )
      ? target.element
      : (target.element.querySelector("button,[role=button],a[href]") ??
        target.element);
    const off =
      pressable.matches(":disabled") ||
      pressable.closest('[aria-disabled="true"]') !== null ||
      pressable.getAttribute("aria-disabled") === "true";
    return { day: stamp(pressable), dayOff: off || undefined };
  }
  // Which way: by the shown days alone. A heading elsewhere on the page ("Offers for March 2027")
  // is never a calendar's, so with no dated days shown there is no calendar to walk (cold check
  // of BW29: a month heading and a form's own Next button had a plain field's fill press Next).
  const [firstDated] = dated;
  if (firstDated === undefined) return {};
  const days = dated.map(({ date }) => date).toSorted();
  const first = days[0];
  const last = days.at(-1);
  let direction: "next" | "back" | undefined;
  if (first !== undefined && last !== undefined) {
    if (input.iso < first) direction = "back";
    else if (input.iso > last) direction = "next";
  }
  if (direction === undefined) return {};
  const pattern =
    direction === "next"
      ? /\bnext\b|\bforward\b|\blater\b|^\s*[›»>→]\s*$/iu
      : /\bprev(?:ious)?\b|\bback\b|\bearlier\b|^\s*[‹«<←]\s*$/iu;
  // A calendar's own month button: never one that submits a form, and never a link to another
  // page, since a press here is code's own and no gate reads it.
  const pageNow = location.href.split("#")[0];
  const movesMonth = (element: Element) => {
    if (!shown(element)) return false;
    if (
      (element instanceof HTMLButtonElement && element.type === "submit") ||
      element instanceof HTMLInputElement
    ) {
      return false;
    }
    if (element instanceof HTMLAnchorElement) {
      const href = element.getAttribute("href") ?? "";
      if (
        !href.startsWith("#") &&
        !href.toLowerCase().startsWith("javascript:") &&
        element.href.split("#")[0] !== pageNow
      ) {
        return false;
      }
    }
    const words = `${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("title") ?? ""} ${element.textContent.trim()}`;
    return (
      pattern.test(words) &&
      /month|›|»|>|→|‹|«|<|←|next|prev|back|forward/iu.test(words)
    );
  };
  // Found inside the calendar the dated days are drawn in: their holder, or up to three boxes
  // round it, never the page at large.
  let scope: Element | null = firstDated.holder;
  let button: Element | undefined;
  for (let up = 0; scope && scope !== document.body && up < 4; up += 1) {
    button = [...scope.querySelectorAll("button,[role=button],a[href]")].find(
      movesMonth
    );
    if (button) break;
    scope = scope.parentElement;
  }
  return button ? { move: stamp(button), direction } : { direction };
}

/** What the key guard saw in one document since it was armed (BW38). */
export interface KeyGuardRead {
  /** Focus is on the named field now, in this document, and this document has focus. */
  readonly onField: boolean;
  /** Text input the guard turned away from anything but the named field. */
  readonly turned: number;
  /** For an undo: the fields one key's character was taken out of, and those it could not be. */
  readonly undone?: number | undefined;
  readonly left?: number | undefined;
}

/**
 * One document's press guard, once armed (BW71): its count lives in its own closure,
 * so the page cannot read or clear it; the adapter holds it by its handle.
 */
export interface PressGuard {
  /** Stands down, and says how many key events it turned away from anything but the named element. */
  readonly end: () => number;
}

/**
 * Arms the press guard in one frame while one named key goes to one element (BW71).
 * A page can move focus in the key's own keydown, or on a timer between the adapter's check of
 * focus and the key, and the browser sends each of the key's events to wherever focus is then:
 * its keydown (Enter's activation of a link), its keypress (Enter's activation of a button and a
 * form's implicit submission) and its keyup (a button's Space activation). So Enter in a search
 * box whose keydown focused the pay button pressed the pay button. A capture listener on the
 * window turns away every keydown and keypress, and every Space keyup, whose target is not the
 * named element (in the other frames, any at all): its default is prevented and no listener after
 * it hears it, so the key presses nothing it was not named for.
 */
export function pressGuard(input: {
  readonly ref?: string | undefined;
}): PressGuard {
  const deep = (scope: Document | ShadowRoot): Element[] => {
    const found: Element[] = [];
    for (const element of scope.querySelectorAll("*")) {
      found.push(element);
      if (element.shadowRoot) found.push(...deep(element.shadowRoot));
    }
    return found;
  };
  const selector =
    input.ref === undefined
      ? undefined
      : `[data-oi-ref="${CSS.escape(input.ref)}"]`;
  const named =
    selector === undefined
      ? null
      : (deep(document).find((element) => element.matches(selector)) ?? null);
  let turned = 0;
  const stop = new AbortController();
  const guard = (event: Event) => {
    if (
      event.type === "keyup" &&
      !(
        event instanceof KeyboardEvent &&
        (event.key === " " || event.code === "Space")
      )
    ) {
      return;
    }
    const [target] = event.composedPath();
    if (
      named &&
      target instanceof Node &&
      (target === named || named.contains(target))
    ) {
      return;
    }
    turned += 1;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ["keydown", "keypress", "keyup"]) {
    window.addEventListener(type, guard, {
      capture: true,
      signal: stop.signal,
    });
  }
  return {
    end: () => {
      stop.abort();
      return turned;
    },
  };
}

/**
 * One document's key guard, once armed (BW38, BW44): its state is held in this object's own
 * closure and nowhere on the page, so a page's script can neither read it, stand it down nor clear
 * its notes; only the adapter, which holds the object by its handle, can ask it anything.
 */
export interface KeyGuard {
  /** Whether focus is still on the named field, and whether any input was turned away. */
  readonly read: () => KeyGuardRead;
  /**
   * Takes one key's character out of exactly the field that took it (each field other than the
   * named one whose text is what it was with only that character put in), and puts the named field
   * back to what it held before any key (BW44): a fill refused leaves nothing of theirs behind.
   */
  readonly undo: (char: string) => KeyGuardRead;
  /** Stands down: the listener goes, and nothing is kept. */
  readonly end: () => KeyGuardRead;
}

/**
 * Arms the key guard in one frame while a field is typed into by keys (BW38): notes what every
 * text field of the document holds, the named one too, and stands in front of all text input (a
 * capture listener on the window for `beforeinput`, which a browser lets a page cancel), turning
 * away any that would land anywhere but the named field (in the other frames, anywhere at all), so
 * a key whose own keydown moved focus puts nothing where the page moved it. Returns the guard
 * itself, whose state lives in its closure alone (BW44), for the adapter to hold by its handle.
 * Reads no secret field's value: a secret field is left out of the note, so it is never compared or
 * changed.
 */
export function keyGuard(input: {
  readonly ref?: string | undefined;
}): KeyGuard {
  const deep = (scope: Document | ShadowRoot): Element[] => {
    const found: Element[] = [];
    for (const element of scope.querySelectorAll("*")) {
      found.push(element);
      if (element.shadowRoot) found.push(...deep(element.shadowRoot));
    }
    return found;
  };
  const secret = (element: Element) =>
    (element instanceof HTMLInputElement &&
      (element.type === "password" ||
        element.autocomplete.startsWith("cc-") ||
        element.autocomplete === "one-time-code")) ||
    element.closest('[data-vault-secret="true"]') !== null;
  const textField = (element: Element) =>
    !secret(element) &&
    (element instanceof HTMLTextAreaElement ||
      (element instanceof HTMLInputElement &&
        ![
          "checkbox",
          "radio",
          "button",
          "submit",
          "reset",
          "image",
          "file",
          "hidden",
          "range",
          "color",
        ].includes(element.type)) ||
      (element instanceof HTMLElement &&
        element.isContentEditable &&
        !(element.parentElement?.isContentEditable ?? false)));
  const textOf = (element: Element) =>
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
      ? element.value
      : element.textContent;
  const activeHere = () => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active;
  };
  const selector =
    input.ref === undefined
      ? undefined
      : `[data-oi-ref="${CSS.escape(input.ref)}"]`;
  const named =
    selector === undefined
      ? null
      : (deep(document).find((element) => element.matches(selector)) ?? null);
  // What each field held before the first key, the named one's too, here in this closure alone.
  const before = new Map<Element, string>();
  for (const element of deep(document)) {
    if (textField(element)) before.set(element, textOf(element));
  }
  let turned = 0;
  const stop = new AbortController();
  window.addEventListener(
    "beforeinput",
    (event: Event) => {
      const [target] = event.composedPath();
      if (
        named &&
        target instanceof Node &&
        (target === named || named.contains(target))
      ) {
        return;
      }
      turned += 1;
      event.preventDefault();
    },
    { capture: true, signal: stop.signal }
  );
  const onField = () => {
    if (!named || !document.hasFocus()) return false;
    const active = activeHere();
    return active !== null && (active === named || named.contains(active));
  };
  // A value set as a person's typing would set it: the element's own prototype's setter, so a
  // page's framework sees the value it holds now, then an input event.
  const setValue = (element: Element, value: string) => {
    if (element instanceof HTMLInputElement) {
      // oxlint-disable-next-line typescript/unbound-method -- Called with the element as `this` at once.
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set;
      if (!setter) return false;
      setter.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
      return element.value === value;
    }
    if (element instanceof HTMLTextAreaElement) {
      // oxlint-disable-next-line typescript/unbound-method -- Called with the element as `this` at once.
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )?.set;
      if (!setter) return false;
      setter.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
      return element.value === value;
    }
    return false;
  };
  // The whole field back to what it held: its value, or a region's words.
  const putBack = (element: Element, was: string) => {
    if (
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
    ) {
      return setValue(element, was);
    }
    element.textContent = was;
    return element.textContent === was;
  };
  const putIn = (was: string, now: string, char: string) => {
    if (now.length !== was.length + char.length) return -1;
    let at = 0;
    while (at < was.length && was[at] === now[at]) at += 1;
    return now.slice(at, at + char.length) === char &&
      now.slice(at + char.length) === was.slice(at)
      ? at
      : -1;
  };
  const takeOut = (element: Element, was: string, at: number, char: string) => {
    if (
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement
    ) {
      return setValue(element, was);
    }
    // A region: the one text node the character sits in, that character alone.
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node instanceof Text)) continue;
      if (at < offset + node.data.length) {
        if (node.data.slice(at - offset, at - offset + char.length) !== char) {
          return false;
        }
        node.deleteData(at - offset, char.length);
        return element.textContent === was;
      }
      offset += node.data.length;
    }
    return false;
  };
  return {
    read: () => ({ onField: onField(), turned }),
    undo: (char: string) => {
      let undone = 0;
      let left = 0;
      for (const [element, was] of before) {
        const now = textOf(element);
        if (now === was) continue;
        if (element === named) {
          // The field we typed into, back to what it held before the first key: the keys already
          // typed in it are of a fill that was refused (BW44). A region is put back whole.
          if (putBack(element, was)) undone += 1;
          else left += 1;
          continue;
        }
        if (char === "") continue;
        const at = putIn(was, now, char);
        if (at >= 0 && takeOut(element, was, at, char)) undone += 1;
        else left += 1;
      }
      // A field the page made after the guard armed (a clone swapped in) held nothing then.
      for (const element of deep(document)) {
        if (char === "" || before.has(element) || !textField(element)) continue;
        const now = textOf(element);
        if (now === "") continue;
        const at = putIn("", now, char);
        if (at >= 0 && takeOut(element, "", at, char)) undone += 1;
        else left += 1;
      }
      return { onField: onField(), turned, undone, left };
    },
    end: () => {
      stop.abort();
      before.clear();
      return { onField: onField(), turned };
    },
  };
}
