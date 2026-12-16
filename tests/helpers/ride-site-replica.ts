/**
 * A made-up replica of a ride site, in memory, for a ride recipe (round 2b, builder RD): the
 * booking form with its address suggestions, Uber's ride types after a search, the confirmation
 * with the booking's reference, a status page by stage, and the cancel with its fee shown before
 * the last press. It opens nothing on any network. Faults stand in for what real sites do: a
 * login, a one-time code, a bot check, a busy-time price, no cabs, a cancel fee, a renamed button.
 */
import { PortError } from "@core/ports/common";
import type {
  ActOutcome,
  ElementTarget,
  PageElement,
  PageSnapshot,
} from "@core/ports/browser";
import type { ReplayPort } from "@core/browser/recipes/replay";
import type { RideSite } from "@core/rides/sites";

export type RideSiteFault =
  | "login"
  | "otp"
  | "captcha"
  | "surge"
  | "no_cabs"
  | "cancel_fee"
  | "form_changed";

type Screen =
  | "home"
  | "products"
  | "confirmed"
  | "cancel_confirm"
  | "cancelled";

export interface RideSiteReplica {
  readonly port: ReplayPort;
  readonly page: () => PageSnapshot;
  faults: Set<RideSiteFault>;
  /** Every committing press that reached the replica, by its label. */
  readonly presses: string[];
  readonly bookings: Map<string, { stage: string; cancelled: boolean }>;
  /** Moves the open booking on, as the driver would; the confirmation page shows it. */
  advance(words: string): void;
}

const suggestion = (typed: string) => `${typed}, Sample City`;

/** Which of the form's values a field holds, by its ref. */
function fieldKey(ref: string) {
  if (ref === "a1") return "pickup";
  if (ref === "a2") return "dropoff";
  if (ref === "d1") return "name";
  if (ref === "d2") return "phone";
  return undefined;
}

export function rideSiteReplica(site: RideSite): RideSiteReplica {
  const origin = new URL(site.recipes.request_ride.start).origin;
  const startPath = new URL(site.recipes.request_ride.start).pathname;
  const uber = site.provider === "uber";
  let screen: Screen = "home";
  let path = "/blank";
  let acted = 0;
  let next = 0;
  let open = "";
  let menu: "pickup" | "dropoff" | "payment" | null = null;
  const values = new Map<string, string>();
  let product = "";
  let nowChecked = false;
  const presses: string[] = [];
  const state = {
    faults: new Set<RideSiteFault>(),
    presses,
    bookings: new Map<string, { stage: string; cancelled: boolean }>(),
  };
  const money = site.currency === "AUD" ? "A$" : "$";
  const fare = () =>
    state.faults.has("surge") ? `${money}48.60` : `${money}32.40`;

  const homeElements = (): PageElement[] => {
    if (state.faults.has("login")) {
      return [
        {
          ref: "l1",
          role: "textbox",
          name: "Enter your phone number",
          fieldKind: "tel",
        },
        { ref: "l2", role: "button", name: "Continue" },
      ];
    }
    const list: PageElement[] = uber
      ? [
          {
            ref: "a1",
            role: "combobox",
            name: "Search for a location",
            value: values.get("pickup"),
          },
          {
            ref: "a2",
            role: "combobox",
            name: "Search for a location",
            value: values.get("dropoff"),
          },
          { ref: "a3", role: "button", name: "Search" },
        ]
      : [
          {
            ref: "a1",
            role: "textbox",
            name: "Add pickup (required)",
            value: values.get("pickup"),
          },
          {
            ref: "a2",
            role: "textbox",
            name: "Add destination (required)",
            value: values.get("dropoff"),
          },
          {
            ref: "r1",
            role: "radio",
            name: "Book for now",
            checked: nowChecked,
          },
          {
            ref: "d1",
            role: "textbox",
            name: "Passenger name",
            fieldKind: "name",
            value: values.get("name"),
          },
          {
            ref: "d2",
            role: "textbox",
            name: "Contact number",
            fieldKind: "tel",
            value: values.get("phone"),
          },
          { ref: "p1", role: "button", name: "Please select" },
          {
            ref: "b1",
            role: "button",
            name: state.faults.has("form_changed")
              ? "Book my cab"
              : "Request booking",
          },
        ];
    if (menu === "pickup" && values.get("pickup"))
      list.push({
        ref: "o1",
        role: "option",
        name: suggestion(values.get("pickup") ?? ""),
      });
    if (menu === "dropoff" && values.get("dropoff"))
      list.push({
        ref: "o2",
        role: "option",
        name: suggestion(values.get("dropoff") ?? ""),
      });
    if (menu === "payment")
      list.push(
        { ref: "o3", role: "option", name: "Pay the driver" },
        { ref: "o4", role: "option", name: "Card" }
      );
    return list;
  };

  const elementsOf = (): PageElement[] => {
    if (state.faults.has("captcha")) return [];
    if (screen === "home") return homeElements();
    if (screen === "products") {
      if (state.faults.has("no_cabs")) return [];
      return [
        { ref: "u1", role: "button", name: "UberX" },
        { ref: "u2", role: "button", name: "Comfort" },
        ...(product
          ? [
              {
                ref: "u3",
                role: "button",
                name: state.faults.has("form_changed")
                  ? "Confirm"
                  : `Request ${product}`,
              },
            ]
          : []),
      ];
    }
    if (screen === "confirmed") {
      const booking = state.bookings.get(open);
      return booking && !booking.cancelled
        ? [
            {
              ref: "c1",
              role: "button",
              name: uber ? "Cancel ride" : "Cancel booking",
            },
          ]
        : [];
    }
    if (screen === "cancel_confirm")
      return [
        { ref: "c2", role: "button", name: "Yes, cancel" },
        { ref: "c3", role: "button", name: "No, keep it" },
      ];
    return [];
  };

  const textOf = (): string => {
    if (state.faults.has("captcha")) return "Verify you are human";
    if (screen === "home") {
      if (state.faults.has("login")) return "Log in to continue";
      const estimate =
        values.get("dropoff") && !uber ? ` Fare estimate ${fare()}.` : "";
      const busy =
        state.faults.has("surge") && !uber
          ? " Fares are higher than usual right now."
          : "";
      return `Book a taxi.${estimate}${busy}`;
    }
    if (screen === "products") {
      if (state.faults.has("no_cabs"))
        return "No cars available nearby. Try again later.";
      const busy = state.faults.has("surge")
        ? " Fares are higher due to increased demand."
        : "";
      return `Choose a ride. UberX ${fare()}. Comfort ${money}41.00.${busy}`;
    }
    const booking = state.bookings.get(open);
    if (screen === "cancel_confirm") {
      return state.faults.has("cancel_fee")
        ? `Cancel your ride? A cancellation fee of ${money}10.00 applies because your driver is on the way.`
        : "Cancel your ride? No fee applies.";
    }
    if (screen === "cancelled" || booking?.cancelled) {
      return uber
        ? "Your trip was cancelled."
        : `Your booking has been cancelled. Booking number: ${open}`;
    }
    const words = booking?.stage ?? "";
    return uber
      ? `${words} Trip ID: ${open}`
      : `Booking confirmed. ${words} Booking number: ${open}`;
  };

  const snapshot = (): PageSnapshot => ({
    url: `${origin}${path}`,
    title: site.name,
    text: textOf(),
    elements: elementsOf(),
    signals: {
      captcha: state.faults.has("captcha"),
      twoFactor: state.faults.has("otp"),
      login: state.faults.has("login") && screen === "home",
      blocked: false,
      legalNotice: false,
      canvas: false,
    },
    fingerprint: `${path}|${screen}|${String(acted)}`,
  });

  const targetOf = (ref: string): ElementTarget | null => {
    const found = elementsOf().find((element) => element.ref === ref);
    if (!found) return null;
    return {
      ref,
      role: found.role,
      name: found.name,
      origin,
      enabled: true,
      pageText: textOf(),
      fieldKind: found.fieldKind,
      field:
        found.role === "textbox" || found.role === "combobox"
          ? "text"
          : found.role === "radio"
            ? "choice"
            : undefined,
    };
  };

  const here = (): ActOutcome => ({
    url: `${origin}${path}`,
    navigated: false,
  });
  const go = (to: string, next_: Screen): ActOutcome => {
    path = to;
    screen = next_;
    return { url: `${origin}${path}`, navigated: true };
  };

  const click = (ref: string): ActOutcome => {
    const element = elementsOf().find((one) => one.ref === ref);
    if (!element) return here();
    if (ref === "o1" || ref === "o2" || ref === "o3" || ref === "o4") {
      if (ref === "o3" || ref === "o4") values.set("payment", element.name);
      menu = null;
      return here();
    }
    if (ref === "p1") {
      menu = "payment";
      return here();
    }
    if (ref === "a3") return go("/go/product-selection", "products");
    if (ref === "u1" || ref === "u2") {
      product = element.name;
      return here();
    }
    if (ref === "u3" || ref === "b1") {
      state.presses.push(element.name);
      next += 1;
      open = `${uber ? "TRP" : "BK"}${String(7100 + next)}`;
      state.bookings.set(open, {
        stage: uber ? "Finding your ride." : "Finding you a cab.",
        cancelled: false,
      });
      return go(uber ? `/go/trip/${open}` : `/booking/${open}`, "confirmed");
    }
    if (ref === "c1") {
      screen = "cancel_confirm";
      return here();
    }
    if (ref === "c2") {
      state.presses.push(element.name);
      const booking = state.bookings.get(open);
      if (booking) booking.cancelled = true;
      screen = "cancelled";
      return here();
    }
    if (ref === "c3") {
      screen = "confirmed";
      return here();
    }
    return here();
  };

  const port: ReplayPort = {
    observe: () => Promise.resolve(snapshot()),
    target: (_id, pointer) =>
      Promise.resolve("ref" in pointer ? targetOf(pointer.ref) : null),
    act: (_id, action) => {
      acted += 1;
      switch (action.type) {
        case "navigate": {
          const url = new URL(action.url);
          if (url.origin !== origin)
            return Promise.reject(
              new PortError("browser.off_site", "Not this replica.")
            );
          // The site's home shows an open booking's status, as ride sites do.
          const live = open && !state.bookings.get(open)?.cancelled;
          return Promise.resolve(
            go(
              url.pathname,
              live && url.pathname === startPath ? "confirmed" : "home"
            )
          );
        }
        case "click":
          return Promise.resolve(click(action.ref));
        case "fill": {
          const key = fieldKey(action.ref);
          if (key) values.set(key, action.text);
          if (key === "pickup" || key === "dropoff") menu = key;
          return Promise.resolve(here());
        }
        case "check":
          if (action.ref === "r1") nowChecked = action.checked;
          return Promise.resolve(here());
        case "find_text":
          return Promise.resolve({ ...here(), found: [] });
        default:
          return Promise.resolve(here());
      }
    },
  };

  return {
    port,
    page: snapshot,
    get faults() {
      return state.faults;
    },
    set faults(value: Set<RideSiteFault>) {
      state.faults = value;
    },
    get presses() {
      return state.presses;
    },
    get bookings() {
      return state.bookings;
    },
    advance(words: string) {
      const booking = state.bookings.get(open);
      if (booking) booking.stage = words;
      screen = "confirmed";
      acted += 1;
    },
  };
}
