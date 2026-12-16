/**
 * A made-up ticket seller, built from one seller's own recipe labels (round 2b, builder TX): an
 * event page with showtimes, a quantity, a seat map with prices by row and sold seats, a checkout
 * that names every fee and the total, a confirmation page with an order code, and an order page
 * whose cancel asks twice. Nothing here is the real site and nothing leaves the process.
 *
 * Faults are switched on per run, so each pass line is proved against what real sites do: the
 * showtime gone, a label changed by a redesign, seats taken between the map and the checkout, a fee
 * that appears at checkout, a total that does not add up, a bot check, and a press whose answer is
 * lost.
 */
import type {
  ActOutcome,
  ElementTarget,
  PageAction,
  PageElement,
  PageSnapshot,
} from "@core/ports/browser";
import type { ReplayPort } from "@core/browser/recipes/replay";
import type { RecipeStep } from "@core/browser/recipes/recipe";
import { commits as floorCommits } from "@core/browser/commit";
import type { TicketSiteProfile } from "@core/tickets/sites/profile";

export type ReplicaFault =
  | "showtime_gone"
  | "label_changed"
  | "seats_taken_at_checkout"
  | "surprise_fee"
  | "total_off"
  | "captcha"
  | "press_lost";

export interface ReplicaShow {
  readonly title: string;
  readonly venue: string;
  /** Local, YYYY-MM-DDTHH:MM: the asked showtime. Others are offered beside it. */
  readonly at: string;
  /** Seat price by row, front first, in minor units; the last applies to rows beyond. */
  readonly rowPrices: readonly number[];
  readonly rows: number;
  readonly seatsPerRow: number;
  /** Labels of seats already sold, "F7". */
  readonly sold: readonly string[];
  /** The booking fee per ticket, in minor units. */
  readonly feeEach: number;
  /** No seat map: general admission. */
  readonly general?: boolean | undefined;
}

const rowLetter = (index: number) => String.fromCharCode(65 + index);

const labelOf = (step: RecipeStep | undefined) =>
  step !== undefined && "at" in step ? step.at.name : undefined;

export interface Replica {
  readonly port: ReplayPort;
  readonly origin: string;
  readonly eventPage: string;
  readonly orderPage: string;
  readonly acted: PageAction[];
  /** Presses that would have paid or cancelled on a real site. */
  readonly commits: string[];
  path: string;
  faults: Set<ReplicaFault>;
}

const sign = (currency: string) =>
  currency === "INR" ? "₹" : currency === "AUD" ? "A$" : "$";
const money = (minor: number, currency: string) =>
  `${sign(currency)}${(minor / 100).toLocaleString(
    currency === "INR" ? "en-IN" : "en-US",
    {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }
  )}`;

function dayText(local: string) {
  const at = Date.UTC(
    Number(local.slice(0, 4)),
    Number(local.slice(5, 7)) - 1,
    Number(local.slice(8, 10))
  );
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  })
    .format(at)
    .replace(",", "");
}

export function ticketReplica(
  profile: TicketSiteProfile,
  show: ReplicaShow,
  faults: readonly ReplicaFault[] = []
): Replica {
  const origin = `https://${profile.id}.tickets.example`;
  const pick = profile.flows.pick.steps;
  const checkout = profile.flows.checkout.steps;
  const cancel = profile.flows.cancel?.steps ?? [];
  const quantityLabel = pick.find((step) => step.kind === "select")
    ? labelOf(pick.find((step) => step.kind === "select"))
    : undefined;
  const toSeats = labelOf(pick.at(-1)) ?? "Select seats";
  const afterSeats = labelOf(checkout[0]) ?? "Continue";
  const emailLabel = labelOf(
    checkout.find((step) => step.kind === "fill" && step.slot === "email")
  );
  const phoneLabel = labelOf(
    checkout.find((step) => step.kind === "fill" && step.slot === "phone")
  );
  const reviewLabel =
    checkout.length > 2
      ? labelOf(
          checkout.find(
            (step, index) =>
              step.kind === "click" && index > 0 && index < checkout.length - 1
          )
        )
      : undefined;
  const payLabel = labelOf(checkout.at(-1)) ?? "Pay now";
  const cancelLabel = labelOf(cancel[0]);
  const confirmCancelLabel = cancel.length > 1 ? labelOf(cancel[1]) : undefined;
  const showtimeRole = pick[0] && "at" in pick[0] ? pick[0].at.role : "button";

  const state = {
    path: "/",
    faults: new Set<ReplicaFault>(faults),
    quantity: 0,
    selected: new Set<string>(),
    filled: new Map<string, string>(),
    acted: new Array<PageAction>(),
    commits: new Array<string>(),
  };
  const currency = profile.currency;
  const time = profile.showtimeLabel(show.at);
  const others = ["T13:00", "T22:15"].map((clock) =>
    profile.showtimeLabel(`${show.at.slice(0, 10)}${clock}`)
  );
  const priceOf = (row: number) =>
    show.rowPrices[Math.min(row, show.rowPrices.length - 1)] ?? 0;
  const count = () =>
    state.quantity > 0 ? state.quantity : state.selected.size;
  const ticketsMinor = () =>
    show.general
      ? (show.rowPrices[0] ?? 0) * count()
      : [...state.selected].reduce(
          (all, label) => all + priceOf(label.charCodeAt(0) - 65),
          0
        );

  let ref = 0;
  const element = (
    role: string,
    name: string,
    more: Partial<PageElement> = {}
  ): PageElement => {
    ref += 1;
    return { ref: `e${String(ref)}`, role, name, ...more };
  };

  function page() {
    ref = 0;
    const header = [show.title, show.venue, `${dayText(show.at)}, ${time}`];
    switch (state.path) {
      case "/event": {
        if (state.faults.has("captcha"))
          return { elements: [], lines: ["Verify you are human"] };
        const times = state.faults.has("showtime_gone")
          ? others
          : [others[0] ?? "", time, others[1] ?? ""];
        return {
          elements: times.map((label) => element(showtimeRole, label)),
          lines: [show.title, show.venue, "Showtimes"],
        };
      }
      case "/show":
        return {
          elements: [
            ...(quantityLabel
              ? [
                  element("combobox", quantityLabel, {
                    value: String(state.quantity || ""),
                  }),
                ]
              : []),
            element(
              "button",
              state.faults.has("label_changed") ? "Choose your seats" : toSeats
            ),
          ],
          lines: header,
        };
      case "/map": {
        const seats: PageElement[] = [];
        if (!show.general) {
          for (let row = 0; row < show.rows; row += 1) {
            for (let seat = 1; seat <= show.seatsPerRow; seat += 1) {
              const label = `${rowLetter(row)}${String(seat)}`;
              const sold = show.sold.includes(label);
              seats.push(
                element(
                  "button",
                  `Seat ${label}, ${money(priceOf(row), currency)}${sold ? " (sold)" : ""}${state.selected.has(label) ? " selected" : ""}`,
                  {
                    disabled: sold,
                  }
                )
              );
            }
          }
        }
        // A general-admission order shows its summary beside the press that goes on, as
        // Eventbrite's ticket panel does: tickets, the fee and the total.
        const summary = show.general
          ? [
              `${String(count())} x General admission`,
              `Tickets (${String(count())}) ${money(ticketsMinor(), currency)}`,
              `Booking fee ${money(show.feeEach * count(), currency)}`,
              `Total ${money(ticketsMinor() + show.feeEach * count(), currency)}`,
            ]
          : ["Screen this way", `${String(state.selected.size)} selected`];
        return {
          elements: [...seats, element("button", afterSeats)],
          lines: [...header, ...summary],
        };
      }
      case "/checkout":
      case "/review": {
        if (state.faults.has("seats_taken_at_checkout")) {
          return {
            elements: [],
            lines: [
              ...header,
              "Sorry, those seats are no longer available. Please select another.",
            ],
          };
        }
        const n = count();
        const fee = show.feeEach * n;
        const surprise = state.faults.has("surprise_fee") ? 299 : 0;
        const total =
          ticketsMinor() +
          fee +
          surprise +
          (state.faults.has("total_off") ? 100 : 0);
        const onReview = state.path === "/review";
        const detailFields = !onReview
          ? [
              ...(emailLabel
                ? [
                    element("textbox", emailLabel, {
                      fieldKind: "email",
                      value: state.filled.get(emailLabel),
                    }),
                  ]
                : []),
              ...(phoneLabel
                ? [
                    element("textbox", phoneLabel, {
                      fieldKind: "tel",
                      value: state.filled.get(phoneLabel),
                    }),
                  ]
                : []),
            ]
          : [];
        const next =
          reviewLabel !== undefined && !onReview
            ? [element("button", reviewLabel)]
            : [element("button", payLabel)];
        return {
          elements: [...detailFields, ...next],
          lines: [
            ...header,
            show.general
              ? `${String(n)} x General admission`
              : `Seats ${[...state.selected].join(", ")}`,
            `Tickets (${String(n)}) ${money(ticketsMinor(), currency)}`,
            `Booking fee ${money(fee, currency)}`,
            ...(surprise > 0
              ? [`Facility charge ${money(surprise, currency)}`]
              : []),
            `Total ${money(total, currency)}`,
          ],
        };
      }
      case "/done":
        return {
          elements: [element("link", "View tickets")],
          lines: [
            "Booking confirmed",
            `Order number TKT${String(4200 + count())}X7`,
            show.title,
            show.venue,
            `${dayText(show.at)}, ${time}`,
            `${String(count())} tickets`,
            ...(show.general
              ? []
              : [`Seats ${[...state.selected].join(", ")}`]),
          ],
        };
      case "/order":
        return {
          elements: cancelLabel ? [element("button", cancelLabel)] : [],
          lines: [
            show.title,
            "Order number TKT4202X7",
            `${dayText(show.at)}, ${time}`,
          ],
        };
      case "/order/confirm":
        return {
          elements: confirmCancelLabel
            ? [element("button", confirmCancelLabel)]
            : [],
          lines: ["Cancel these tickets? The booking fee is not refunded."],
        };
      case "/order/cancelled":
        return {
          elements: [],
          lines: [
            "Your booking has been cancelled.",
            "Order number TKT4202X7",
            "Refund on its way.",
          ],
        };
      default:
        return { elements: [], lines: ["Not found"] };
    }
  }

  const snapshot = (): PageSnapshot => {
    const read = page();
    const lines = read.lines.join("\n");
    return {
      url: `${origin}${state.path}`,
      title: show.title,
      text: lines.replace(/\n/gu, " "),
      lines,
      whole: true,
      elements: read.elements,
      signals: {
        captcha: state.path === "/event" && state.faults.has("captcha"),
        twoFactor: false,
        login: false,
        blocked: false,
        legalNotice: false,
        canvas: false,
      },
      fingerprint: `${state.path}|${String(state.acted.length)}|${String(state.selected.size)}`,
    };
  };

  const targetOf = (pointer: string): ElementTarget | null => {
    const snap = snapshot();
    const found = snap.elements.find((one) => one.ref === pointer);
    if (!found) return null;
    return {
      ref: pointer,
      role: found.role,
      name: found.name,
      origin,
      fieldKind: found.fieldKind,
      enabled: found.disabled !== true,
      pageText: snap.lines ?? snap.text,
    };
  };

  const go = (path: string): ActOutcome => {
    state.path = path;
    return { url: `${origin}${path}`, navigated: true };
  };

  const port: ReplayPort = {
    observe: () => Promise.resolve(snapshot()),
    target: (_id, pointer) =>
      Promise.resolve(
        "ref" in pointer && pointer.ref ? targetOf(pointer.ref) : null
      ),
    act: (_id, action): Promise<ActOutcome> => {
      state.acted.push(action);
      const here = (): ActOutcome => ({
        url: `${origin}${state.path}`,
        navigated: false,
      });
      if (action.type === "navigate")
        return Promise.resolve(go(new URL(action.url).pathname));
      if (action.type === "find_text")
        return Promise.resolve({ ...here(), found: [] });
      if (action.type === "select") {
        state.quantity = Number(action.option);
        return Promise.resolve(here());
      }
      if (action.type === "fill") {
        const target = targetOf(action.ref);
        if (target) state.filled.set(target.name, action.text);
        return Promise.resolve(here());
      }
      if (action.type !== "click") return Promise.resolve(here());
      const target = targetOf(action.ref);
      if (!target) return Promise.resolve(here());
      const name = target.name;
      // Every press the commit floor reads as one, or that pays or cancels: the gate's to make.
      if (
        floorCommits({ role: target.role, name }) ||
        name === payLabel ||
        name === cancelLabel ||
        name === confirmCancelLabel
      ) {
        state.commits.push(name);
      }
      switch (state.path) {
        case "/event":
          return Promise.resolve(go("/show"));
        case "/show":
          return Promise.resolve(go("/map"));
        case "/map": {
          if (name === afterSeats) return Promise.resolve(go("/checkout"));
          const label = /Seat ([A-Z]\d+)/u.exec(name)?.[1];
          if (label) {
            if (state.selected.has(label)) state.selected.delete(label);
            else state.selected.add(label);
          }
          return Promise.resolve(here());
        }
        case "/checkout":
          if (name === reviewLabel) return Promise.resolve(go("/review"));
          if (name === payLabel) {
            if (state.faults.has("press_lost"))
              return Promise.reject(new Error("connection reset"));
            return Promise.resolve(go("/done"));
          }
          return Promise.resolve(here());
        case "/review":
          if (name === payLabel) {
            if (state.faults.has("press_lost"))
              return Promise.reject(new Error("connection reset"));
            return Promise.resolve(go("/done"));
          }
          return Promise.resolve(here());
        case "/order":
          return Promise.resolve(
            go(confirmCancelLabel ? "/order/confirm" : "/order/cancelled")
          );
        case "/order/confirm":
          return Promise.resolve(go("/order/cancelled"));
        default:
          return Promise.resolve(here());
      }
    },
  };

  const replica = {
    port,
    origin,
    eventPage: `${origin}/event`,
    orderPage: `${origin}/order`,
    get acted() {
      return state.acted;
    },
    get commits() {
      return state.commits;
    },
    get path() {
      return state.path;
    },
    set path(value: string) {
      state.path = value;
    },
    get faults() {
      return state.faults;
    },
    set faults(value: Set<ReplicaFault>) {
      state.faults = value;
    },
  };
  return replica;
}
