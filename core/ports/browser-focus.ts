/* An engine sends the function's own source text into the page, so its helpers have to live inside it. */
/**
 * Which field the person is in, while they hold the live view, so the phone opens the right
 * keyboard over it. A fixed page program, run by an adapter in an isolated world in each frame
 * (the page cannot see it or change what it reads), and polled. It reports the kind of field and
 * where it is, and never what it holds.
 *
 * Ported from kernel-images (Apache-2.0), commit dc64016a:
 *   server/lib/livefocus/watcher.js lines 13-15 (TEXT_TYPES, CODE_HINT, NOT_CODE_HINT),
 *   34-56 (deepActive, editable, isCode), 58-88 (describe), 92-115 (frameOffset, contentBox),
 *   161-188 (collect).
 * What changed: rewritten in TypeScript as one function an adapter polls, in place of a watcher
 * that keeps listeners and timers in the page; the field scan, heartbeat and idle timer are cut;
 * a `card` kind is added (cc-* autocomplete, card words, and payment frames from config), and the
 * reading is mapped to our closed `FocusKind`. The focus `seq` is kept by the adapter, not the page.
 * Copyright the kernel-images authors. Modified. See THIRD_PARTY_NOTICES.md.
 */
import type { FocusKind, LiveSignals } from "./browser-live";

export interface FocusProgramInput {
  /** Hosts whose frames take card numbers: every field in one is a card field. */
  readonly paymentHosts: readonly string[];
}

export interface FocusReading {
  readonly kind: FocusKind;
  readonly inputMode: string;
  readonly autocomplete: string;
  readonly enterKeyHint: string;
  /** In this frame's viewport, plus the offset of same-origin frames above it. */
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  /** False when a cross-origin frame stands between this one and the top: the adapter adds it. */
  readonly offsetKnown: boolean;
}

/** Run in the page, in an isolated world. Null when nothing that takes text has focus here. */
export function readFocus(input: FocusProgramInput): FocusReading | null {
  const textTypes = new Set([
    "text",
    "search",
    "email",
    "url",
    "tel",
    "password",
    "number",
  ]);
  const codeHint =
    /one.?time|otp|2fa|mfa|totp|verif|passcode|security.?code|auth\w*.?code|sms.?code|\bcode\b|\bpin\b/iu;
  const notCodeHint =
    /zip|postal|post.?code|promo|coupon|gift|discount|voucher|country|area|referral/iu;
  // A card's own words. Its check digits are caught by their cc-* autocomplete or their frame.
  const cardHint =
    /card.?num|cc.?num|credit.?card|debit.?card|card.?holder|expir|exp.?date/iu;

  const deepActive = (doc: Document): Element | null => {
    let element: Element | null = doc.activeElement;
    while (element?.shadowRoot?.activeElement) {
      element = element.shadowRoot.activeElement;
    }
    return element;
  };
  const editable = (element: Element | null): element is HTMLElement => {
    if (element?.nodeType !== 1) return false;
    if (element instanceof HTMLInputElement) {
      return (
        textTypes.has(element.type) && !element.disabled && !element.readOnly
      );
    }
    if (element instanceof HTMLTextAreaElement) {
      return !element.disabled && !element.readOnly;
    }
    return element instanceof HTMLElement && element.isContentEditable;
  };
  const hintOf = (element: HTMLElement) => {
    const labels =
      element instanceof HTMLInputElement && element.labels
        ? (element.labels[0]?.textContent ?? "").slice(0, 100)
        : "";
    return [
      element.getAttribute("name"),
      element.id,
      element.getAttribute("placeholder"),
      element.getAttribute("aria-label"),
      labels,
    ].join(" ");
  };
  const isCode = (element: HTMLElement, autocomplete: string) => {
    if (autocomplete.split(/\s+/u).includes("one-time-code")) return true;
    if (!(element instanceof HTMLInputElement)) return false;
    if (!["text", "number", "tel"].includes(element.type)) return false;
    const hint = hintOf(element);
    if (notCodeHint.test(hint)) return false;
    if (element.maxLength === 1) return true;
    if (!codeHint.test(hint)) return false;
    const numeric =
      element.type !== "text" ||
      /numeric|decimal/u.test(element.inputMode) ||
      /\\d|\[0-9\]/u.test(element.pattern);
    return numeric || (element.maxLength > 0 && element.maxLength <= 10);
  };
  const contentBox = (frame: Element) => {
    const box = frame.getBoundingClientRect();
    const view = frame.ownerDocument.defaultView;
    const style = view?.getComputedStyle(frame);
    return {
      x:
        box.left +
        frame.clientLeft +
        Number.parseFloat(style?.paddingLeft ?? "0"),
      y:
        box.top + frame.clientTop + Number.parseFloat(style?.paddingTop ?? "0"),
    };
  };
  const frameOffset = () => {
    let x = 0;
    let y = 0;
    let view: Window = window;
    try {
      while (view !== view.top) {
        const owner = view.frameElement;
        if (!owner) return null;
        const content = contentBox(owner);
        x += content.x;
        y += content.y;
        view = view.parent;
      }
    } catch {
      return null;
    }
    return { x, y };
  };

  if (!document.hasFocus()) return null;
  const active = deepActive(document);
  if (!editable(active)) return null;
  const attribute = (name: string) =>
    (active.getAttribute(name) ?? "").trim().toLowerCase();
  const autocomplete = attribute("autocomplete");
  const type =
    active instanceof HTMLInputElement
      ? active.type
      : active instanceof HTMLTextAreaElement
        ? "textarea"
        : "contenteditable";
  const host = location.hostname.toLowerCase().replace(/^www\./u, "");
  const inPaymentFrame = input.paymentHosts.some(
    (paymentHost) => host === paymentHost || host.endsWith(`.${paymentHost}`)
  );
  const kind: FocusKind =
    inPaymentFrame ||
    autocomplete.split(/\s+/u).some((token) => token.startsWith("cc-")) ||
    cardHint.test(hintOf(active))
      ? "card"
      : type === "password"
        ? "password"
        : isCode(active, autocomplete)
          ? "code"
          : type === "email"
            ? "email"
            : type === "tel"
              ? "tel"
              : type === "number"
                ? "number"
                : [
                      "text",
                      "search",
                      "url",
                      "textarea",
                      "contenteditable",
                    ].includes(type)
                  ? "text"
                  : "other";
  const offset = frameOffset();
  const box = active.getBoundingClientRect();
  return {
    kind,
    inputMode: attribute("inputmode"),
    autocomplete,
    enterKeyHint: attribute("enterkeyhint"),
    rect: {
      x: Math.round(box.left + (offset?.x ?? 0)),
      y: Math.round(box.top + (offset?.y ?? 0)),
      width: Math.round(box.width),
      height: Math.round(box.height),
    },
    offsetKnown: offset !== null,
  };
}

/** The program as source text for an isolated world, with its argument. */
export function focusProgram(input: FocusProgramInput) {
  return `(() => { const __name = (target) => target; return (${readFocus.toString()})(${JSON.stringify(input)}); })()`;
}

/**
 * Run in the page, in an isolated world. What still stands in the way, as booleans: a challenge
 * widget or frame, a password field on screen, a one-time code field. Read off markup only.
 */
export function readLiveSignals(): LiveSignals {
  const challenge =
    /recaptcha|hcaptcha|challenges\.cloudflare|turnstile|arkoselabs|funcaptcha|captcha/iu;
  const shown = (element: Element) => {
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1;
  };
  const frames = [...document.querySelectorAll("iframe")];
  const captcha =
    frames.some((frame) => challenge.test(frame.src) && shown(frame)) ||
    [
      ...document.querySelectorAll(
        ".g-recaptcha, .h-captcha, .cf-turnstile, [data-captcha], #captcha"
      ),
    ].some(shown);
  const login = [...document.querySelectorAll("input[type=password]")].some(
    shown
  );
  const code = [
    ...document.querySelectorAll(
      'input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="code" i][inputmode="numeric"]'
    ),
  ].some(shown);
  return { captcha, login, code };
}

/** Run in the page, in an isolated world: mark the field focus is in as the person's. */
export function markPersonField(): boolean {
  // Only the frame that has focus: another keeps an active element it is not typing into.
  if (!document.hasFocus()) return false;
  let element: Element | null = document.activeElement;
  while (element?.shadowRoot?.activeElement) {
    element = element.shadowRoot.activeElement;
  }
  if (!element || element === document.body) return false;
  element.setAttribute("data-oi-person", "");
  element.setAttribute("data-vault-secret", "true");
  return true;
}

/** One of the programs above as source text for an isolated world. */
export function isolatedProgram(
  program: typeof readLiveSignals | typeof markPersonField
) {
  return `(() => { const __name = (target) => target; return (${program.toString()})(); })()`;
}
