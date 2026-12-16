/**
 * A made-up replica of one booking site, in memory, for a site profile's recipe (round 2b,
 * builder RS): a venue page with the party, the day and the time, a page of slots, the guest's
 * details, an optional review, a confirmation with the site's own kind of code, and a manage page
 * to change or cancel from. It opens nothing on any network. Faults stand in for what real sites
 * do: the slot is gone, a deposit is asked, the form changed, a one-time code or a login is
 * needed. Labels come from the profile's own words, so a replica proves the recipe and the driver
 * work together, and the first real run proves the words.
 */
import { PortError } from "@core/ports/common";
import type {
  ActOutcome,
  ElementTarget,
  PageElement,
  PageSnapshot,
} from "@core/ports/browser";
import type { ReplayPort } from "@core/browser/recipes/replay";
import type { SiteLabels, SiteProfile } from "@core/bookings/sites/profile";

export type ReplicaFault =
  | "slot_gone"
  | "deposit"
  /** A card guarantee: nothing taken now, a no-show fee named on the page (C3F5). */
  | "no_show_fee"
  | "form_changed"
  | "otp"
  | "login";

export interface Replica {
  readonly port: ReplayPort;
  readonly start: string;
  readonly origin: string;
  /** The page after the last action, for the proof to read. */
  readonly page: () => PageSnapshot;
  readonly presses: string[];
  readonly bookings: Map<
    string,
    { at: string; partySize: number; cancelled: boolean }
  >;
  faults: Set<ReplicaFault>;
  /** The manage page for a booking, where change and cancel start. */
  manage: (code: string) => string;
}

const days = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const monthNames = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function dayWords(local: string) {
  const date = new Date(`${local.slice(0, 10)}T12:00:00Z`);
  return `${days[date.getUTCDay()] ?? ""}, ${String(date.getUTCDate())} ${monthNames[date.getUTCMonth()] ?? ""} ${String(date.getUTCFullYear())}`;
}

const allTimes = [
  "18:00",
  "18:30",
  "19:00",
  "19:30",
  "20:00",
  "20:30",
  "21:00",
];

export function bookingReplica(input: {
  readonly profile: SiteProfile;
  readonly labels: SiteLabels;
  readonly venue: string;
  /** How the site prints its code line: "Confirmation number", "Booking ID". */
  readonly codeWords: string;
  readonly codePrefix: string;
  /** How the site writes money, for the deposit fault: "$", "A$", "₹". */
  readonly money: string;
}): Replica {
  const { profile, labels } = input;
  const host = `www.${profile.sites[0] ?? "replica.example"}`;
  const origin = `https://${host}`;
  const venuePath = "/r/sample-venue";
  let next = 0;
  let path = "/blank";
  let mode: "book" | "change" = "book";
  let managing = "";
  let chosen = "";
  let acted = 0;
  const values = new Map<string, string>();
  const state = {
    faults: new Set<ReplicaFault>(),
    presses: new Array<string>(),
    bookings: new Map<
      string,
      { at: string; partySize: number; cancelled: boolean }
    >(),
  };

  const wanted = () => {
    const day = values.get("day") ?? "";
    const time = allTimes.find(
      (one) => profile.slotLabel(`${day}T${one}`) === values.get("time")
    );
    return time ? `${day}T${time}` : "";
  };
  const party = () => {
    for (let size = 1; size <= 10; size += 1) {
      if (profile.partyLabel(size) === values.get("party")) return size;
    }
    return 0;
  };
  const offered = () => {
    const day = values.get("day") ?? "";
    const asked = wanted();
    return allTimes
      .map((time) => `${day}T${time}`)
      .filter((at) => !(state.faults.has("slot_gone") && at === asked))
      .filter(
        (at) =>
          ![...state.bookings.values()].some(
            (one) => one.at === at && !one.cancelled
          )
      );
  };
  const elementsOf = (): PageElement[] => {
    if (path === venuePath || path.endsWith("/change")) {
      return [
        {
          ref: "e1",
          role: "combobox",
          name: labels.party,
          value: values.get("party"),
        },
        {
          ref: "e2",
          role: "textbox",
          name: labels.day,
          value: values.get("day"),
        },
        {
          ref: "e3",
          role: "combobox",
          name: labels.time,
          value: values.get("time"),
        },
        {
          ref: "e4",
          role: "button",
          name: state.faults.has("form_changed")
            ? `${labels.find} now`
            : labels.find,
        },
      ];
    }
    if (path.endsWith("/slots")) {
      return offered().map((at, index) => ({
        ref: `s${String(index)}`,
        role: "button",
        name: profile.slotLabel(at),
      }));
    }
    if (path.endsWith("/details")) {
      if (state.faults.has("otp")) {
        return [
          {
            ref: "o1",
            role: "textbox",
            name: "Enter the one-time code",
            secret: true,
            fieldKind: "one-time-code",
          },
          { ref: "o2", role: "button", name: "Verify" },
        ];
      }
      if (state.faults.has("login")) {
        return [
          { ref: "l1", role: "textbox", name: "Email", fieldKind: "email" },
          {
            ref: "l2",
            role: "textbox",
            name: "Password",
            secret: true,
            fieldKind: "password",
          },
          { ref: "l3", role: "button", name: "Log in" },
        ];
      }
      return [
        {
          ref: "d1",
          role: "textbox",
          name: labels.firstName,
          fieldKind: "given-name",
          value: values.get("first"),
        },
        {
          ref: "d2",
          role: "textbox",
          name: labels.lastName,
          fieldKind: "family-name",
          value: values.get("last"),
        },
        {
          ref: "d3",
          role: "textbox",
          name: labels.email,
          fieldKind: "email",
          value: values.get("email"),
        },
        {
          ref: "d4",
          role: "textbox",
          name: labels.phone,
          fieldKind: "tel",
          value: values.get("phone"),
        },
        { ref: "d5", role: "button", name: labels.next ?? labels.book },
      ];
    }
    if (path.endsWith("/review")) {
      return [
        {
          ref: "v1",
          role: "button",
          name: mode === "change" ? labels.saveChange : labels.book,
        },
      ];
    }
    if (path.endsWith("/cancel")) {
      return [{ ref: "c2", role: "button", name: labels.confirmCancel ?? "" }];
    }
    if (path.startsWith("/manage/") && !path.endsWith("/cancelled")) {
      return [
        { ref: "m1", role: "button", name: labels.modify },
        { ref: "m2", role: "button", name: labels.cancel },
      ];
    }
    return [];
  };

  const textOf = (): string => {
    const asked = wanted();
    if (path.endsWith("/slots")) {
      return offered().some((at) => at === asked) || mode === "change"
        ? `Choose a time. ${input.venue}.`
        : `No tables at ${profile.slotLabel(asked)}. Other times are below. ${input.venue}.`;
    }
    if (path.endsWith("/details") || path.endsWith("/review")) {
      const deposit = state.faults.has("deposit")
        ? ` A deposit of ${input.money}25.00 per person is required to hold this table.`
        : state.faults.has("no_show_fee")
          ? ` Your card is kept for a ${input.money}25.00 no-show fee.`
          : "";
      if (state.faults.has("otp") && path.endsWith("/details")) {
        return "We sent a one-time code to your phone.";
      }
      if (state.faults.has("login") && path.endsWith("/details")) {
        return "Log in to continue.";
      }
      return `${input.venue}, ${dayWords(chosen)} at ${profile.slotLabel(chosen)}, ${profile.partyLabel(party())}.${deposit}`;
    }
    const code = managing;
    const booking = state.bookings.get(code);
    if (path.endsWith("/cancelled")) {
      return `Your booking ${code} is cancelled. ${input.venue}.`;
    }
    if (path.startsWith("/manage/") && booking) {
      const done = path.endsWith("/done");
      return `${done ? "Your reservation is updated. " : ""}${input.venue}, ${dayWords(booking.at)} at ${profile.slotLabel(booking.at)}, ${profile.partyLabel(booking.partySize)}. ${input.codeWords}: ${code}`;
    }
    if (path === "/confirmed" && booking) {
      return `Your reservation is confirmed. ${input.venue}, ${dayWords(booking.at)} at ${profile.slotLabel(booking.at)}, ${profile.partyLabel(booking.partySize)}. ${input.codeWords}: ${code}`;
    }
    return `${input.venue}. Book a table.`;
  };

  const snapshot = (): PageSnapshot => ({
    url: `${origin}${path}`,
    title: input.venue,
    text: textOf(),
    elements: elementsOf(),
    signals: {
      captcha: false,
      twoFactor: state.faults.has("otp") && path.endsWith("/details"),
      login: state.faults.has("login") && path.endsWith("/details"),
      blocked: false,
      legalNotice: false,
      canvas: false,
    },
    fingerprint: `${path}|${String(acted)}`,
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
      secret: found.secret,
      field:
        found.role === "textbox"
          ? "text"
          : found.role === "combobox"
            ? "choice"
            : undefined,
    };
  };

  const go = (to: string): ActOutcome => {
    path = to;
    return { url: `${origin}${path}`, navigated: true };
  };

  const click = (ref: string): ActOutcome => {
    const element = elementsOf().find((one) => one.ref === ref);
    if (!element) return { url: `${origin}${path}`, navigated: false };
    const name = element.name;
    if (ref === "e4")
      return go(
        mode === "change"
          ? `/manage/${managing}/change/slots`
          : `${venuePath}/slots`
      );
    if (ref.startsWith("s")) {
      const at = offered().find((one) => profile.slotLabel(one) === name) ?? "";
      chosen = at;
      return go(
        mode === "change"
          ? `/manage/${managing}/change/review`
          : `${venuePath}/details`
      );
    }
    if (ref === "d5" && labels.next !== undefined)
      return go(`${venuePath}/review`);
    if (ref === "d5" || (ref === "v1" && mode === "book")) {
      state.presses.push(name);
      next += 1;
      const code = `${input.codePrefix}${String(4100 + next)}`;
      state.bookings.set(code, {
        at: chosen,
        partySize: party(),
        cancelled: false,
      });
      managing = code;
      return go("/confirmed");
    }
    if (ref === "v1" && mode === "change") {
      state.presses.push(name);
      const booking = state.bookings.get(managing);
      if (booking) {
        booking.at = chosen;
        booking.partySize = party();
      }
      mode = "book";
      return go(`/manage/${managing}/done`);
    }
    if (ref === "m1") {
      mode = "change";
      return go(`/manage/${managing}/change`);
    }
    if (ref === "m2") {
      if (labels.confirmCancel !== undefined) {
        state.presses.push(name);
        return go(`/manage/${managing}/cancel`);
      }
    }
    if (ref === "m2" || ref === "c2") {
      state.presses.push(name);
      const booking = state.bookings.get(managing);
      if (booking) booking.cancelled = true;
      return go(`/manage/${managing}/cancelled`);
    }
    return { url: `${origin}${path}`, navigated: false };
  };

  const fieldKey = new Map([
    ["e1", "party"],
    ["e2", "day"],
    ["e3", "time"],
    ["d1", "first"],
    ["d2", "last"],
    ["d3", "email"],
    ["d4", "phone"],
  ]);

  const port: ReplayPort = {
    observe: () => Promise.resolve(snapshot()),
    target: (_id, pointer) =>
      Promise.resolve("ref" in pointer ? targetOf(pointer.ref) : null),
    act: (_id, action) => {
      acted += 1;
      switch (action.type) {
        case "navigate": {
          const url = new URL(action.url);
          if (url.origin !== origin) {
            return Promise.reject(
              new PortError("browser.off_site", "Not this replica.")
            );
          }
          const managed = /^\/manage\/([^/]+)$/u.exec(url.pathname);
          if (managed?.[1]) managing = managed[1];
          mode = "book";
          return Promise.resolve(go(url.pathname));
        }
        case "click":
          return Promise.resolve(click(action.ref));
        case "fill": {
          const key = fieldKey.get(action.ref);
          if (key) values.set(key, action.text);
          return Promise.resolve({ url: `${origin}${path}`, navigated: false });
        }
        case "select": {
          const key = fieldKey.get(action.ref);
          const options =
            key === "party"
              ? Array.from({ length: 10 }, (_, index) =>
                  profile.partyLabel(index + 1)
                )
              : allTimes.map((time) =>
                  profile.slotLabel(
                    `${values.get("day") ?? "2026-01-01"}T${time}`
                  )
                );
          if (!options.includes(action.option)) {
            return Promise.reject(
              new PortError("browser.option_missing", "No such option.")
            );
          }
          if (key) values.set(key, action.option);
          return Promise.resolve({ url: `${origin}${path}`, navigated: false });
        }
        case "find_text":
          return Promise.resolve({
            url: `${origin}${path}`,
            navigated: false,
            found: [],
          });
        default:
          return Promise.resolve({ url: `${origin}${path}`, navigated: false });
      }
    },
  };

  return {
    port,
    start: `${origin}${venuePath}`,
    origin,
    page: snapshot,
    get presses() {
      return state.presses;
    },
    get bookings() {
      return state.bookings;
    },
    get faults() {
      return state.faults;
    },
    set faults(value: Set<ReplicaFault>) {
      state.faults = value;
    },
    manage: (code: string) => `${origin}/manage/${code}`,
  };
}
