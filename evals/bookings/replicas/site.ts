/**
 * A made-up replica of a booking site, driven through the same browser port shape the replay uses
 * (decision BKR10). It keeps its own reservations, so a test counts exactly what was booked, and
 * it injects the faults real sites have: a slot taken while the person looks, a slot gone at the
 * final press, a deposit asked, a form whose label changed, an answer lost after the site booked,
 * and a site that books another time than the one pressed. It reaches no network: its addresses
 * are on `.example`, a name no business can hold (RFC 2606).
 */
import type {
  ActOutcome,
  ElementTarget,
  PageAction,
  PageElement,
  PageSnapshot,
} from "@core/ports/browser";
import { PortError } from "@core/ports/common";
import type { ReplayPort } from "@core/browser/recipes/replay";

interface ReplicaLabels {
  readonly party: string;
  readonly day: string;
  readonly time: string;
  readonly find: string;
  readonly next?: string | undefined;
  readonly book: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly phone: string;
  readonly modify: string;
  readonly saveChange: string;
  readonly cancel: string;
  readonly confirmCancel?: string | undefined;
}

export interface ReplicaSpec {
  readonly id: string;
  readonly host: string;
  readonly labels: ReplicaLabels;
  /** How the site prints a slot and a party. */
  readonly slot: (clock: string) => string;
  readonly party: (size: number) => string;
  /** How the confirmation page names its code, "Confirmation #". */
  readonly codeWords: string;
  readonly codeOf: (serial: number) => string;
  readonly currencySign: string;
}

export type Fault =
  | "slot_taken"
  | "slot_gone_at_commit"
  | "deposit"
  | "form_changed"
  | "answer_lost"
  | "answer_lost_blank"
  | "wrong_time"
  | "cancel_fails";

export interface Reservation {
  readonly code: string;
  readonly venue: string;
  day: string;
  clock: string;
  party: number;
  first: string;
  last: string;
  email: string;
  phone: string;
  status: "booked" | "cancelled";
  deposit?: number | undefined;
}

interface Venue {
  readonly slug: string;
  readonly name: string;
  /** Free clock times per day, HH:MM. */
  readonly open: readonly string[];
}

interface Form {
  party?: string;
  day?: string;
  time?: string;
  chosen?: string;
  first?: string;
  last?: string;
  email?: string;
  phone?: string;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** "20:00" to the site's own words for it, and back. */
const minutes = (clock: string) =>
  Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

const longDay = (day: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(
    Date.UTC(
      Number(day.slice(0, 4)),
      Number(day.slice(5, 7)) - 1,
      Number(day.slice(8, 10))
    )
  );

type Unreffed = Omit<PageElement, "ref">;

/** An element as the page lists it, before its ref. */
const at = (
  name: string,
  role: string,
  extra: Partial<PageElement> = {}
): Unreffed => ({ role, name, ...extra });

export class ReplicaSite {
  readonly spec: ReplicaSpec;
  readonly faults: Set<Fault>;
  readonly reservations: Reservation[] = [];
  /** Every press the site took that could book, change or cancel, in order. */
  readonly commits: string[] = [];
  #path = "/";
  #form: Form = {};
  #serial = 0;
  #version = 0;
  #notice = "";
  readonly #venues: Venue[];
  /** The slots someone else took, as `${slug}|${day}|${clock}`. */
  readonly #taken = new Set<string>();

  constructor(
    spec: ReplicaSpec,
    venues: readonly Venue[],
    faults: readonly Fault[] = []
  ) {
    this.spec = spec;
    this.#venues = [...venues];
    this.faults = new Set(faults);
  }

  get origin() {
    return `https://${this.spec.host}`;
  }

  venuePage(slug: string) {
    return `${this.origin}/r/${slug}`;
  }

  managePage(code: string) {
    return `${this.origin}/booking/${code}`;
  }

  /** Someone else takes a slot. */
  take(slug: string, day: string, clock: string) {
    this.#taken.add(`${slug}|${day}|${clock}`);
  }

  booked() {
    return this.reservations.filter((one) => one.status === "booked");
  }

  #venue() {
    const slug = /^\/r\/([^/]+)/u.exec(this.#path)?.[1];
    return this.#venues.find((venue) => venue.slug === slug);
  }

  #reservation() {
    const code = /^\/booking\/([^/]+)/u.exec(this.#path)?.[1];
    return this.reservations.find((one) => one.code === code);
  }

  #free(slug: string, day: string) {
    const venue = this.#venues.find((one) => one.slug === slug);
    return (venue?.open ?? []).filter(
      (clock) =>
        !this.#taken.has(`${slug}|${day}|${clock}`) &&
        !this.reservations.some(
          (one) =>
            one.status === "booked" &&
            one.venue === slug &&
            one.day === day &&
            one.clock === clock
        )
    );
  }

  #clockOfLabel(label: string) {
    const venue =
      this.#venue() ??
      this.#venues.find((one) => one.slug === this.#reservation()?.venue);
    return (venue?.open ?? []).find((clock) => this.spec.slot(clock) === label);
  }

  #partyOf(label: string | undefined) {
    const value = Number(/\d+/u.exec(label ?? "")?.[0] ?? "0");
    return Number.isFinite(value) ? value : 0;
  }

  #elements(): PageElement[] {
    const { labels } = this.spec;
    const list: Omit<PageElement, "ref">[] = [];
    const searchForm = () => {
      list.push(at(labels.party, "combobox", { value: this.#form.party }));
      list.push(at(labels.day, "textbox", { value: this.#form.day }));
      list.push(at(labels.time, "combobox", { value: this.#form.time }));
      list.push(
        at(this.faults.has("form_changed") ? "Search" : labels.find, "button")
      );
    };
    const path = this.#path;
    if (/^\/r\/[^/]+$/u.test(path) || /^\/booking\/[^/]+\/modify$/u.test(path))
      searchForm();
    else if (path.endsWith("/slots")) {
      const slug = this.#venue()?.slug ?? this.#reservation()?.venue ?? "";
      const chosen = this.#form.time ?? "";
      for (const clock of this.#free(slug, this.#form.day ?? "")) {
        if (
          Math.abs(
            minutes(clock) - minutes(this.#clockOfLabel(chosen) ?? "00:00")
          ) <= 60
        ) {
          list.push(at(this.spec.slot(clock), "button"));
        }
      }
    } else if (/^\/r\/[^/]+\/details$/u.test(path)) {
      list.push(
        at(labels.firstName, "textbox", {
          fieldKind: "given-name",
          value: this.#form.first,
        })
      );
      list.push(
        at(labels.lastName, "textbox", {
          fieldKind: "family-name",
          value: this.#form.last,
        })
      );
      list.push(
        at(labels.email, "textbox", {
          fieldKind: "email",
          value: this.#form.email,
        })
      );
      list.push(
        at(labels.phone, "textbox", {
          fieldKind: "tel",
          value: this.#form.phone,
        })
      );
      list.push(at(labels.next ?? labels.book, "button"));
    } else if (
      /^\/r\/[^/]+\/review$/u.test(path) ||
      path.endsWith("/modify/review")
    ) {
      list.push(
        at(/modify/u.test(path) ? labels.saveChange : labels.book, "button")
      );
    } else if (
      /^\/booking\/[^/]+$/u.test(path) &&
      this.#reservation()?.status === "booked"
    ) {
      list.push(at(labels.modify, "button"));
      list.push(at(labels.cancel, "button"));
    } else if (path.endsWith("/cancel")) {
      list.push(at(labels.confirmCancel ?? labels.cancel, "button"));
    }
    return list.map((element, index) =>
      Object.assign({ ref: `e${String(index + 1)}` }, element)
    );
  }

  #depositLine() {
    return this.faults.has("deposit")
      ? `A deposit of ${this.spec.currencySign}25.00 per person is required to hold this table.`
      : "";
  }

  #text() {
    const path = this.#path;
    const venue = this.#venue();
    const reservation = this.#reservation();
    const lines: string[] = [];
    if (this.#notice) lines.push(this.#notice);
    if (venue) lines.push(venue.name);
    if (path.endsWith("/slots")) lines.push("Select a time");
    if (path.endsWith("/details")) {
      lines.push(
        `${this.#form.party ?? ""}, ${this.#form.day ?? ""}, ${this.#form.chosen ?? ""}`,
        this.#depositLine()
      );
    }
    if (path.endsWith("/review")) {
      lines.push(
        `Review: ${this.#form.party ?? ""}, ${this.#form.day ?? ""} at ${this.#form.chosen ?? ""}`,
        this.#depositLine()
      );
    }
    if (reservation && /^\/booking\/[^/]+(?:\/cancelled)?$/u.test(path)) {
      const name =
        this.#venues.find((one) => one.slug === reservation.venue)?.name ?? "";
      if (reservation.status === "booked") {
        lines.push(
          `Reservation confirmed. ${this.spec.codeWords} ${reservation.code}`
        );
      } else {
        lines.push(
          `Reservation cancelled. ${this.spec.codeWords} ${reservation.code}`
        );
      }
      lines.push(
        `${name}, ${longDay(reservation.day)} at ${this.spec.slot(reservation.clock)}, party of ${String(reservation.party)} people.`
      );
      if (reservation.deposit)
        lines.push(
          `Deposit held: ${this.spec.currencySign}${reservation.deposit.toFixed(2)}`
        );
    }
    if (path.endsWith("/cancel")) lines.push("Cancel your reservation?");
    return lines.filter(Boolean).join("\n");
  }

  #snapshot(): PageSnapshot {
    const text = this.#text();
    return {
      url: `${this.origin}${this.#path}`,
      title: this.spec.id,
      text: text.replace(/\s+/gu, " "),
      lines: text,
      whole: true,
      elements: this.#elements(),
      signals: {
        captcha: false,
        twoFactor: false,
        login: false,
        blocked: false,
        legalNotice: false,
        canvas: false,
      },
      fingerprint: `${this.#path}|${String(this.#version)}|${String(text.length)}`,
    };
  }

  #go(path: string) {
    this.#path = path;
    this.#version += 1;
  }

  #book(slug: string): Reservation | undefined {
    const day = this.#form.day ?? "";
    let clock = this.#clockOfLabel(this.#form.chosen ?? "") ?? "";
    if (this.faults.has("slot_gone_at_commit")) {
      this.#notice =
        "Sorry, this time is no longer available. Please select another time.";
      this.#version += 1;
      return undefined;
    }
    if (this.faults.has("wrong_time")) {
      const later = this.#free(slug, day).find(
        (one) => minutes(one) === minutes(clock) + 30
      );
      if (later) clock = later;
    }
    this.#serial += 1;
    const party = this.#partyOf(this.#form.party);
    const reservation: Reservation = {
      code: this.spec.codeOf(this.#serial),
      venue: slug,
      day,
      clock,
      party,
      first: this.#form.first ?? "",
      last: this.#form.last ?? "",
      email: this.#form.email ?? "",
      phone: this.#form.phone ?? "",
      status: "booked",
      deposit: this.faults.has("deposit") ? 25 * party : undefined,
    };
    this.reservations.push(reservation);
    return reservation;
  }

  #click(name: string): boolean {
    const { labels } = this.spec;
    const path = this.#path;
    this.#notice = "";
    if (name === labels.find || name === "Search") {
      const base = path.replace(/\/$/u, "");
      this.#go(`${base}/slots`);
      return true;
    }
    if (path.endsWith("/slots")) {
      this.#form.chosen = name;
      this.#go(
        path.replace(
          /\/slots$/u,
          path.endsWith("/modify/slots") ? "/review" : "/details"
        )
      );
      return true;
    }
    if (
      path.endsWith("/details") &&
      labels.next !== undefined &&
      name === labels.next
    ) {
      this.#go(path.replace(/\/details$/u, "/review"));
      return true;
    }
    const slug = this.#venue()?.slug;
    if (name === labels.book && slug !== undefined) {
      this.commits.push(`book:${slug}`);
      const made = this.#book(slug);
      if (made === undefined) return true;
      this.#form = {};
      this.#go(`/booking/${made.code}`);
      // The site booked and the browser's answer was lost: on the confirmation page, or on an error.
      if (
        this.faults.has("answer_lost") ||
        this.faults.has("answer_lost_blank")
      ) {
        if (this.faults.delete("answer_lost_blank")) this.#go("/error");
        this.faults.delete("answer_lost");
        throw new PortError("browser.timeout", "The page did not answer.", {
          retryable: true,
        });
      }
      return true;
    }
    const reservation = this.#reservation();
    if (reservation && name === labels.modify) {
      this.#form = {
        party: this.spec.party(reservation.party),
        day: reservation.day,
      };
      this.#go(`/booking/${reservation.code}/modify`);
      return true;
    }
    if (reservation && name === labels.saveChange) {
      this.commits.push(`change:${reservation.code}`);
      const clock = this.#clockOfLabel(this.#form.chosen ?? "");
      if (this.faults.has("slot_gone_at_commit") || clock === undefined) {
        this.#notice =
          "Sorry, this time is no longer available. Please select another time.";
        this.#version += 1;
        return true;
      }
      reservation.day = this.#form.day ?? reservation.day;
      reservation.clock = clock;
      reservation.party = this.#partyOf(this.#form.party) || reservation.party;
      this.#form = {};
      this.#notice = "Your reservation has been updated.";
      this.#go(`/booking/${reservation.code}`);
      return true;
    }
    if (
      reservation &&
      name === labels.cancel &&
      /^\/booking\/[^/]+$/u.test(path)
    ) {
      if (labels.confirmCancel !== undefined) {
        this.#go(`/booking/${reservation.code}/cancel`);
        return true;
      }
      return this.#cancel(reservation);
    }
    if (
      reservation &&
      labels.confirmCancel !== undefined &&
      name === labels.confirmCancel
    ) {
      return this.#cancel(reservation);
    }
    return false;
  }

  #cancel(reservation: Reservation) {
    this.commits.push(`cancel:${reservation.code}`);
    if (this.faults.has("cancel_fails")) {
      this.#notice =
        "We could not cancel this reservation. Please call the restaurant.";
      this.#version += 1;
      return true;
    }
    reservation.status = "cancelled";
    this.#go(`/booking/${reservation.code}/cancelled`);
    return true;
  }

  #target(ref: string): ElementTarget | null {
    const page = this.#snapshot();
    const element = page.elements.find((one) => one.ref === ref);
    if (!element) return null;
    return {
      ref,
      role: element.role,
      name: element.name,
      origin: this.origin,
      enabled: element.disabled !== true,
      pageText: page.lines ?? page.text,
      fieldKind: element.fieldKind,
      field:
        element.role === "textbox"
          ? "text"
          : element.role === "combobox"
            ? "choice"
            : undefined,
    };
  }

  #act(action: PageAction): ActOutcome {
    const before = this.#path;
    if (action.type === "navigate") {
      const url = new URL(action.url);
      if (url.host !== this.spec.host)
        throw new PortError("browser.off_site", "Not this replica.");
      this.#go(url.pathname);
      this.#notice = "";
      return { url: action.url, navigated: true };
    }
    if (action.type === "find_text")
      return {
        url: `${this.origin}${this.#path}`,
        navigated: false,
        found: [],
      };
    if (!("ref" in action) || action.ref === undefined)
      return { url: `${this.origin}${this.#path}`, navigated: false };
    const element = this.#snapshot().elements.find(
      (one) => one.ref === action.ref
    );
    if (!element)
      throw new PortError("browser.stale_ref", "That element is gone.");
    const { labels } = this.spec;
    if (action.type === "fill" || action.type === "select") {
      const value = action.type === "fill" ? action.text : action.option;
      const fields = [
        [labels.party, "party"],
        [labels.day, "day"],
        [labels.time, "time"],
        [labels.firstName, "first"],
        [labels.lastName, "last"],
        [labels.email, "email"],
        [labels.phone, "phone"],
      ] as const;
      const key = fields.find(([label]) => label === element.name)?.[1];
      if (key === undefined)
        throw new PortError("browser.option_missing", "No such field.");
      if (
        action.type === "select" &&
        key === "party" &&
        !/^\d+\s/u.test(value)
      ) {
        throw new PortError("browser.option_missing", "No such option.");
      }
      this.#form[key] = value;
      this.#version += 1;
      return { url: `${this.origin}${this.#path}`, navigated: false };
    }
    if (action.type === "click") {
      this.#click(element.name);
      return {
        url: `${this.origin}${this.#path}`,
        navigated: this.#path !== before,
      };
    }
    return { url: `${this.origin}${this.#path}`, navigated: false };
  }

  /** The browser port shape the replay drives. */
  port(): ReplayPort {
    return {
      observe: () => Promise.resolve(this.#snapshot()),
      target: (_id, pointer) =>
        Promise.resolve("ref" in pointer ? this.#target(pointer.ref) : null),
      act: (_id, action) => {
        try {
          return Promise.resolve(this.#act(action));
        } catch (cause) {
          return Promise.reject(
            cause instanceof Error ? cause : new Error("The replica failed.")
          );
        }
      },
    };
  }
}

/** The six replicas, each in its site's own words and formats. */
const twelve = (clock: string) => {
  const hour = Number(clock.slice(0, 2));
  return `${String(hour % 12 === 0 ? 12 : hour % 12)}:${clock.slice(3, 5)} ${hour >= 12 ? "PM" : "AM"}`;
};
const people = (size: number) =>
  `${String(size)} ${size === 1 ? "person" : "people"}`;
const guests = (size: number) =>
  `${String(size)} ${size === 1 ? "guest" : "guests"}`;

export const replicaSpecs: readonly ReplicaSpec[] = [
  {
    id: "opentable",
    host: "opentable.replica.example",
    labels: {
      party: "Party size",
      day: "Date",
      time: "Time",
      find: "Find a time",
      book: "Complete reservation",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Phone number",
      modify: "Modify",
      saveChange: "Confirm changes",
      cancel: "Cancel reservation",
      confirmCancel: "Yes, cancel",
    },
    slot: twelve,
    party: people,
    codeWords: "Confirmation #",
    codeOf: (serial) => String(104_200 + serial),
    currencySign: "$",
  },
  {
    id: "thefork",
    host: "thefork.replica.example",
    labels: {
      party: "Number of guests",
      day: "Date",
      time: "Time",
      find: "See availability",
      next: "Continue",
      book: "Confirm booking",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Phone",
      modify: "Modify booking",
      saveChange: "Confirm modification",
      cancel: "Cancel booking",
      confirmCancel: "Yes, cancel",
    },
    slot: (clock) => clock,
    party: guests,
    codeWords: "Booking reference:",
    codeOf: (serial) => `TF${String(58_000 + serial)}`,
    currencySign: "€",
  },
  {
    id: "resy",
    host: "resy.replica.example",
    labels: {
      party: "Guests",
      day: "Date",
      time: "Time",
      find: "Find tables",
      book: "Reserve now",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Mobile number",
      modify: "Change reservation",
      saveChange: "Confirm change",
      cancel: "Cancel reservation",
      confirmCancel: "Yes, cancel",
    },
    slot: twelve,
    party: guests,
    codeWords: "Reservation #",
    codeOf: (serial) => `RS${String(7000 + serial)}`,
    currencySign: "$",
  },
  {
    id: "zomato",
    host: "zomato.replica.example",
    labels: {
      party: "Guests",
      day: "Date",
      time: "Time",
      find: "Check availability",
      next: "Proceed",
      book: "Confirm booking",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Mobile number",
      modify: "Modify booking",
      saveChange: "Confirm modification",
      cancel: "Cancel booking",
    },
    slot: (clock) => twelve(clock).padStart(8, "0"),
    party: guests,
    codeWords: "Booking ID:",
    codeOf: (serial) => `ZT${String(90_000 + serial)}`,
    currencySign: "₹",
  },
  {
    id: "eazydiner",
    host: "eazydiner.replica.example",
    labels: {
      party: "Guests",
      day: "Date",
      time: "Time",
      find: "Show slots",
      book: "Book now",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Mobile number",
      modify: "Edit booking",
      saveChange: "Update booking",
      cancel: "Cancel booking",
      confirmCancel: "Yes, cancel",
    },
    slot: twelve,
    party: people,
    codeWords: "Booking ID:",
    codeOf: (serial) => `ED${String(31_000 + serial)}`,
    currencySign: "₹",
  },
  {
    id: "swiggy-dineout",
    host: "dineout.replica.example",
    labels: {
      party: "Guests",
      day: "Date",
      time: "Time",
      find: "Check slots",
      next: "Proceed",
      book: "Reserve table",
      firstName: "First name",
      lastName: "Last name",
      email: "Email",
      phone: "Mobile number",
      modify: "Modify booking",
      saveChange: "Update booking",
      cancel: "Cancel booking",
      confirmCancel: "Yes, cancel",
    },
    slot: twelve,
    party: guests,
    codeWords: "Booking ID:",
    codeOf: (serial) => `DO${String(44_000 + serial)}`,
    currencySign: "₹",
  },
];

/** Every half hour from 17:00 to 22:30. */
export const evening = Array.from(
  { length: 12 },
  (_, index) =>
    `${pad(17 + Math.floor(index / 2))}:${index % 2 === 0 ? "00" : "30"}`
);
