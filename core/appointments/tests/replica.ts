/**
 * A made-up appointment site, one per recipe, with faults on demand (decision APT10). It speaks a
 * site profile's own labels and nothing else of the real site: a place page with a day and a
 * button for its times, the times, the person's details, a review that states the cancellation
 * policy (and a deposit, when asked to), a confirmation with a code, and a manage page to move or
 * cancel it. Nothing here reaches a network.
 */
import type {
  ActOutcome,
  ElementTarget,
  PageElement,
  PageSnapshot,
} from "@core/ports/browser";
import type { ReplayPort } from "@core/browser/recipes/replay";
import type { RecipeStep } from "@core/browser/recipes/recipe";
import type { FlowSiteProfile as SiteProfile } from "@core/bookings/sites/profile";

export type Fault =
  /** The asked time is not offered any more. */
  | "slot_gone"
  /** The site renamed the button that opens its times. */
  | "relabelled"
  /** The review asks for a deposit. */
  | "deposit"
  /** The final press is sent and its answer lost. */
  | "press_lost"
  /** A bot check on the times page. */
  | "captcha"
  /** The confirmation names another time. */
  | "wrong_time";

interface Labels {
  readonly day: string;
  readonly find: string;
  readonly fills: readonly string[];
  readonly next?: string | undefined;
  readonly book: string;
  readonly modify: string;
  readonly save: string;
  readonly cancel: string;
  readonly confirmCancel?: string | undefined;
}

function nameOf(step: RecipeStep | undefined) {
  return step !== undefined && "at" in step ? (step.at.name ?? "") : "";
}

function button(ref: string, name: string): PageElement {
  return { ref, role: "button", name };
}

type Mode = "book" | "change";

/** Where the made-up site is, and what has been typed into it. */
interface ReplicaState {
  path: string;
  mode: Mode;
  day: string;
  chosen: string;
  filled: Map<string, string>;
  serial: number;
}

/** The labels, read off the profile's own recipes. */
function labelsOf(profile: SiteProfile): Labels {
  const book = profile.flows.book.steps;
  const fills = book
    .slice(3)
    .filter((step) => step.kind === "fill")
    .map(nameOf);
  const afterFills = book.slice(3 + fills.length, -1);
  const change = profile.flows.change.steps;
  const cancel = profile.flows.cancel.steps;
  return {
    day: nameOf(book[0]),
    find: nameOf(book[1]),
    fills,
    next: afterFills.length > 0 ? nameOf(afterFills[0]) : undefined,
    book: nameOf(book.at(-1)),
    modify: nameOf(change[0]),
    save: nameOf(change.at(-1)),
    cancel: nameOf(cancel[0]),
    confirmCancel: cancel.length > 1 ? nameOf(cancel[1]) : undefined,
  };
}

const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const dayWords = (local: string) =>
  `${String(Number(local.slice(8, 10)))} ${months[Number(local.slice(5, 7)) - 1] ?? ""} ${local.slice(0, 4)}`;

export interface Replica {
  readonly port: ReplayPort;
  readonly origin: string;
  readonly code: string;
  /** Every action the browser took, in order. */
  readonly acted: string[];
  /** Local times that are booked now, by code. */
  readonly booked: Map<string, string>;
  readonly cancelled: Set<string>;
}

export function replicaOf(
  profile: SiteProfile,
  options: {
    readonly placeName: string;
    /** Local YYYY-MM-DDTHH:MM times on offer. */
    readonly offered: readonly string[];
    readonly faults?: readonly Fault[] | undefined;
    readonly policyLine: string;
    /** An existing booking, for the manage page. */
    readonly existing?:
      | { readonly code: string; readonly at: string }
      | undefined;
  }
): Replica {
  const faults = new Set(options.faults ?? []);
  const labels = labelsOf(profile);
  const origin = `https://${profile.id}.replica.test`;
  const code = options.existing?.code ?? "APT7731";
  const booked = new Map<string, string>(
    options.existing ? [[options.existing.code, options.existing.at]] : []
  );
  const cancelled = new Set<string>();
  const acted: string[] = [];
  const state: ReplicaState = {
    path: "/place",
    mode: "book",
    day: "",
    chosen: "",
    filled: new Map<string, string>(),
    serial: 0,
  };

  const offeredOn = () =>
    options.offered.filter(
      (local) =>
        profile.dayValue(local) === state.day &&
        !(faults.has("slot_gone") && local === options.offered[0])
    );

  function elements(): PageElement[] {
    const field = (ref: string, name: string): PageElement => ({
      ref,
      role: "textbox",
      name,
      value: state.filled.get(ref) ?? "",
      fieldKind: /mail/iu.test(name)
        ? "email"
        : /phone|mobile/iu.test(name)
          ? "tel"
          : /name/iu.test(name)
            ? "name"
            : undefined,
    });
    switch (state.path) {
      case "/place":
      case "/change":
        return [
          field("day", labels.day),
          button("find", faults.has("relabelled") ? "See times" : labels.find),
        ];
      case "/times":
        // A bot check covers the page: nothing under it can be pressed.
        if (faults.has("captcha")) return [];
        return offeredOn().map((local, index) =>
          button(`t${String(index)}`, profile.slotLabel(local))
        );
      case "/details":
        return [
          ...labels.fills.map((name, index) =>
            field(`f${String(index)}`, name)
          ),
          button(
            labels.next === undefined ? "book" : "next",
            labels.next ?? labels.book
          ),
        ];
      case "/review":
        return [button("book", labels.book)];
      case "/change-review":
        return [button("save", labels.save)];
      case "/manage":
        return [
          button("modify", labels.modify),
          button("cancel", labels.cancel),
        ];
      case "/cancel-confirm":
        return labels.confirmCancel === undefined
          ? []
          : [button("confirm-cancel", labels.confirmCancel)];
      default:
        return [];
    }
  }

  function text(): string {
    const at = booked.get(code);
    switch (state.path) {
      case "/place":
        return `${options.placeName}. Pick a day.`;
      case "/times":
        return `${options.placeName}. Times on ${state.day}.`;
      case "/details":
      case "/review":
      case "/change-review":
        return [
          `${options.placeName}. Review your appointment.`,
          options.policyLine,
          faults.has("deposit")
            ? "A deposit of $40.00 is required to book."
            : "",
        ].join(" ");
      case "/done": {
        const shown =
          faults.has("wrong_time") && at !== undefined
            ? `${at.slice(0, 11)}${String(Number(at.slice(11, 13)) + 1).padStart(2, "0")}${at.slice(13)}`
            : at;
        return shown === undefined
          ? "Something went wrong"
          : `Appointment confirmed at ${options.placeName} on ${dayWords(shown)} at ${profile.slotLabel(shown)}. Booking reference: ${code}.`;
      }
      case "/manage":
        return at === undefined
          ? "No appointment"
          : `Your appointment ${code} at ${options.placeName} on ${dayWords(at)} at ${profile.slotLabel(at)}.`;
      case "/cancel-confirm":
        return `Cancel appointment ${code}?`;
      case "/cancelled":
        return `Your appointment ${code} has been cancelled.`;
      default:
        return "";
    }
  }

  function snapshot(): PageSnapshot {
    const words = text();
    return {
      url: `${origin}${state.path}`,
      title: profile.name,
      text: words,
      elements: elements(),
      signals: {
        captcha: faults.has("captcha") && state.path === "/times",
        twoFactor: false,
        login: false,
        blocked: false,
        legalNotice: false,
        canvas: false,
      },
      fingerprint: `${state.path}|${words}|${String(state.serial)}`,
    };
  }

  function go(path: string) {
    state.path = path;
    state.serial += 1;
    return { url: `${origin}${path}`, navigated: true };
  }

  const port: ReplayPort = {
    observe: () => Promise.resolve(snapshot()),
    target: (_id, pointer) => {
      if (!("ref" in pointer)) return Promise.resolve(null);
      const found = elements().find((element) => element.ref === pointer.ref);
      if (!found) return Promise.resolve(null);
      const target: ElementTarget = {
        ref: found.ref,
        role: found.role,
        name: found.name,
        origin,
        enabled: true,
        pageText: text(),
        fieldKind: found.fieldKind,
        field: found.role === "textbox" ? "text" : undefined,
      };
      return Promise.resolve(target);
    },
    act: (_id, action): Promise<ActOutcome> => {
      acted.push(
        "ref" in action ? `${action.type}:${String(action.ref)}` : action.type
      );
      if (action.type === "navigate") {
        const path = new URL(action.url).pathname;
        return Promise.resolve(go(path));
      }
      if (action.type === "fill") {
        state.filled.set(action.ref, action.text);
        if (action.ref === "day") state.day = action.text;
        return Promise.resolve({
          url: `${origin}${state.path}`,
          navigated: false,
        });
      }
      if (action.type !== "click") {
        return Promise.resolve({
          url: `${origin}${state.path}`,
          navigated: false,
        });
      }
      const ref = action.ref;
      if (ref === "find") {
        state.mode = state.path === "/change" ? "change" : "book";
        return Promise.resolve(go("/times"));
      }
      if (ref.startsWith("t")) {
        state.chosen = offeredOn()[Number(ref.slice(1))] ?? "";
        return Promise.resolve(
          go(state.mode === "change" ? "/change-review" : "/details")
        );
      }
      if (ref === "next") return Promise.resolve(go("/review"));
      if (ref === "book" || ref === "save") {
        if (faults.has("press_lost")) {
          booked.set(code, state.chosen);
          return Promise.reject(new Error("socket hang up"));
        }
        booked.set(code, state.chosen);
        return Promise.resolve(go("/done"));
      }
      if (ref === "modify") return Promise.resolve(go("/change"));
      if (ref === "cancel") {
        if (labels.confirmCancel === undefined) {
          cancelled.add(code);
          booked.delete(code);
          return Promise.resolve(go("/cancelled"));
        }
        return Promise.resolve(go("/cancel-confirm"));
      }
      if (ref === "confirm-cancel") {
        cancelled.add(code);
        booked.delete(code);
        return Promise.resolve(go("/cancelled"));
      }
      return Promise.resolve({
        url: `${origin}${state.path}`,
        navigated: false,
      });
    },
  };
  return { port, origin, code, acted, booked, cancelled };
}
