/**
 * A made-up replica of one store's account pages, for the follow-up recipes: an orders list, one
 * order's page, its tracking, cancel and return pages, and the pages a store shows once it is
 * done. Labels are the store's own as `stores.ts` records them. Faults can be injected: a redesign
 * that renames a button, a sign-in wall, a CAPTCHA, a fee the yes did not show, a window that has
 * closed, a failure page, a done page that names no order, and a press whose answer is lost.
 * Every value on it is made up.
 */
import type {
  ActOutcome,
  ElementTarget,
  PageAction,
  PageElement,
  PageSnapshot,
} from "../../../ports/browser";
import type { ReplayPort } from "../../../browser/recipes/replay";
import { originOfSite, siteAddress } from "../stores";
import type { AfterSaleCountry, StoreProfile } from "../stores";

export type ReplicaFault =
  | "redesign"
  | "sign_in"
  | "captcha"
  | "fee_appears"
  | "window_closed"
  | "failure_page"
  | "done_names_no_order"
  | "lost";

export interface ReplicaOptions {
  readonly store: StoreProfile;
  readonly country: AfterSaleCountry;
  readonly orderId: string;
  readonly returnBy: string;
  /** What the return page states as the fee. Undefined states "Free returns". */
  readonly returnFeeText?: string | undefined;
  readonly cancelFeeText?: string | undefined;
  readonly trackingText: string;
  readonly faults?: readonly ReplicaFault[];
  /** A Shopify store's own origin. */
  readonly origin?: string | undefined;
}

export interface Replica {
  readonly port: ReplayPort;
  readonly origin: string;
  readonly acted: PageAction[];
  /** Commit presses that reached the replica. */
  readonly commitsPressed: string[];
}

interface ReplicaPage {
  readonly text: string;
  readonly elements: readonly Omit<PageElement, "ref">[];
  readonly signals?:
    | Partial<Record<keyof typeof noSignals, boolean>>
    | undefined;
}

const noSignals = Object.freeze({
  captcha: false,
  twoFactor: false,
  login: false,
  blocked: false,
  legalNotice: false,
  canvas: false,
});

export function replicaOf(options: ReplicaOptions): Replica {
  const { store, orderId } = options;
  const faults = new Set(options.faults ?? []);
  const origin =
    options.origin ??
    siteAddress(store, options.country) ??
    originOfSite("shop.example");
  const labels = store.labels;
  const state = {
    acted: new Array<PageAction>(),
    commitsPressed: new Array<string>(),
    path: store.ordersPath,
  };
  const cancelLabel = faults.has("redesign")
    ? `${labels.cancelButton} now`
    : labels.cancelButton;
  const ordersSignals: ReplicaPage["signals"] = faults.has("sign_in")
    ? { login: true }
    : faults.has("captcha")
      ? { captcha: true }
      : undefined;
  const pages = new Map<string, ReplicaPage>(
    Object.entries({
      [store.ordersPath]: {
        text: "Your orders",
        elements: [
          { role: "link", name: store.orderLabel("OTHER-0000000") },
          { role: "link", name: store.orderLabel(orderId) },
        ],
        signals: ordersSignals,
      },
      "/r/order": {
        text: `Order ${orderId}`,
        elements: [
          { role: "button", name: labels.trackButton },
          { role: "button", name: cancelLabel },
          { role: "button", name: labels.returnButton },
        ],
      },
      "/r/track": { text: options.trackingText, elements: [] },
      "/r/cancel": {
        text: [
          `Cancel order ${orderId}`,
          faults.has("fee_appears")
            ? (options.cancelFeeText ?? "Cancellation fee: $9.00")
            : "",
        ].join("\n"),
        elements: [
          { role: "combobox", name: labels.reasonField },
          { role: "button", name: labels.cancelConfirm },
        ],
      },
      "/r/return": {
        text: [
          `Return items from order ${orderId}`,
          `Eligible for return until ${faults.has("window_closed") ? "2026-01-02" : options.returnBy}.`,
          faults.has("fee_appears")
            ? (options.returnFeeText ?? "Restocking fee: $45.00")
            : "Free returns.",
        ].join("\n"),
        elements: [
          { role: "combobox", name: labels.reasonField },
          { role: "button", name: labels.returnConfirm },
        ],
      },
      "/r/cancel-done": {
        text: faults.has("failure_page")
          ? `Something went wrong. Please try again. Order ${orderId}`
          : faults.has("done_names_no_order")
            ? "Your order has been cancelled."
            : `Your order ${orderId} has been cancelled.`,
        elements: [],
      },
      "/r/return-done": {
        text: faults.has("failure_page")
          ? `Something went wrong. Order ${orderId}`
          : faults.has("done_names_no_order")
            ? "Return request created. Return ID: R-55501. Drop-off code ready."
            : `Return request created for order ${orderId}. Return ID: R-55501. Drop-off code ready.`,
        elements: [],
      },
    })
  );
  const page = (): ReplicaPage =>
    pages.get(state.path) ?? { text: "Not found", elements: [] };
  const elements = (): PageElement[] =>
    page().elements.map((element, index) =>
      Object.assign({ ref: `${state.path}#${String(index)}` }, element)
    );
  const snapshot = (): PageSnapshot => ({
    url: `${origin}${state.path}`,
    title: store.name,
    text: page().text,
    elements: elements(),
    signals: { ...noSignals, ...page().signals },
    fingerprint: `${state.path}|${String(state.acted.length)}`,
  });
  const targetOf = (ref: string): ElementTarget | null => {
    const found = elements().find((element) => element.ref === ref);
    if (!found) return null;
    return {
      ref,
      role: found.role,
      name: found.name,
      origin,
      enabled: true,
      pageText: page().text,
    };
  };
  const moves = new Map([
    [store.orderLabel(orderId), "/r/order"],
    [labels.trackButton, "/r/track"],
    [cancelLabel, "/r/cancel"],
    [labels.returnButton, "/r/return"],
  ]);
  const port: ReplayPort = {
    observe: () => Promise.resolve(snapshot()),
    target: (_id, pointer) =>
      Promise.resolve("ref" in pointer ? targetOf(pointer.ref) : null),
    act: (_id, action): Promise<ActOutcome> => {
      state.acted.push(action);
      let navigated = false;
      if (action.type === "navigate") {
        state.path = new URL(action.url).pathname;
        navigated = true;
      } else if (action.type === "click") {
        const name = targetOf(action.ref)?.name ?? "";
        if (state.path === "/r/cancel" && name === labels.cancelConfirm) {
          state.commitsPressed.push(name);
          state.path = "/r/cancel-done";
          navigated = true;
        } else if (
          state.path === "/r/return" &&
          name === labels.returnConfirm
        ) {
          state.commitsPressed.push(name);
          state.path = "/r/return-done";
          navigated = true;
        } else if (moves.has(name)) {
          state.path = moves.get(name) ?? state.path;
          navigated = true;
        }
      }
      return Promise.resolve({ url: snapshot().url, navigated });
    },
  };
  return {
    port,
    origin,
    acted: state.acted,
    commitsPressed: state.commitsPressed,
  };
}
