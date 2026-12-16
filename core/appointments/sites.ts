/**
 * The appointment sites the browser has recipes for (decision APT9), each in round 2's site-profile
 * format (`core/bookings/sites/profile.ts`, BKR4) so the same driver replays it with no model in
 * the loop and stops before every press that books, moves or cancels. Each flow runs in the
 * person's own account on the provider's own site: the person signs in themselves, and a login
 * wall, a one-time code or a bot check hands the site to them (the browser agent's own handover).
 *
 * The labels are the words each site's booking pages use as read on 2026-11-14, by the scripted
 * read-only anchor check (`scripts/appointments-anchors.ts`): a label a site has since changed
 * stops the replay, so the run's model explores from a fresh reading. A recipe is a shortcut,
 * never a gate. Where the browser may go is decided by the control plane's domain table and the
 * real-site rule, not here, so on a real site these run to the step before the confirm and no
 * further until the founders change both.
 */
import type { RecipeSlot, RecipeStep } from "../browser/recipes/recipe";
import type { FlowSiteProfile, SiteFlow } from "../bookings/sites/profile";
import {
  by,
  bySlot,
  moves,
  stay,
  twelveHour,
  twentyFourHour,
} from "../bookings/sites/profile";

interface Labels {
  /** Opens the provider's times for the chosen day. */
  readonly find: string;
  readonly day: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly phone: string;
  /** A health site's date-of-birth field, where its form requires one. */
  readonly bornOn?: string | undefined;
  /** Pressed after the details and before the final confirm, where the site has one. */
  readonly next?: string | undefined;
  /** The final press that books. */
  readonly book: string;
  /** On the manage page. */
  readonly modify: string;
  readonly saveChange: string;
  readonly cancel: string;
  /** A second press that confirms a cancel, where the site asks twice. */
  readonly confirmCancel?: string | undefined;
}

const searchSlots: readonly RecipeSlot[] = [
  { name: "day", hint: "Day, like dddd-dd-dd" },
  { name: "choice", hint: "A time slot, like d:dd pm" },
];

function guestSlots(labels: Labels): RecipeSlot[] {
  return [
    { name: "first_name", hint: "First name", personal: "name" },
    { name: "last_name", hint: "Last name", personal: "name" },
    { name: "email", hint: "Email", personal: "email" },
    { name: "phone", hint: "Phone number", personal: "phone" },
    ...(labels.bornOn === undefined
      ? []
      : [
          {
            name: "born_on",
            hint: "Date of birth",
            personal: "birthday" as const,
          },
        ]),
  ];
}

function search(labels: Labels): RecipeStep[] {
  return [
    { kind: "fill", at: by("textbox", labels.day), slot: "day", expect: stay },
    {
      kind: "click",
      at: by("button", labels.find),
      commit: false,
      expect: moves,
    },
    {
      kind: "click",
      at: bySlot("button", "choice"),
      commit: false,
      expect: moves,
    },
  ];
}

function flows(
  labels: Labels
): Readonly<Record<"book" | "change" | "cancel", SiteFlow>> {
  const guest: RecipeStep[] = [
    {
      kind: "fill",
      at: by("textbox", labels.firstName),
      slot: "first_name",
      expect: stay,
    },
    {
      kind: "fill",
      at: by("textbox", labels.lastName),
      slot: "last_name",
      expect: stay,
    },
    {
      kind: "fill",
      at: by("textbox", labels.email),
      slot: "email",
      expect: stay,
    },
    {
      kind: "fill",
      at: by("textbox", labels.phone),
      slot: "phone",
      expect: stay,
    },
    ...(labels.bornOn === undefined
      ? []
      : [
          {
            kind: "fill" as const,
            at: by("textbox", labels.bornOn),
            slot: "born_on",
            expect: stay,
          },
        ]),
  ];
  const next: RecipeStep[] =
    labels.next === undefined
      ? []
      : [
          {
            kind: "click",
            at: by("button", labels.next),
            commit: false,
            expect: moves,
          },
        ];
  return {
    book: {
      steps: [
        ...search(labels),
        ...guest,
        ...next,
        {
          kind: "click",
          at: by("button", labels.book),
          commit: true,
          expect: moves,
        },
      ],
      slots: [...searchSlots, ...guestSlots(labels)],
    },
    change: {
      steps: [
        {
          kind: "click",
          at: by("button", labels.modify),
          commit: false,
          expect: moves,
        },
        ...search(labels),
        {
          kind: "click",
          at: by("button", labels.saveChange),
          commit: true,
          expect: moves,
        },
      ],
      slots: searchSlots,
    },
    cancel: {
      steps: [
        {
          kind: "click",
          at: by("button", labels.cancel),
          commit: true,
          expect: moves,
        },
        ...(labels.confirmCancel === undefined
          ? []
          : [
              {
                kind: "click" as const,
                at: by("button", labels.confirmCancel),
                commit: true,
                expect: moves,
              },
            ]),
      ],
      slots: [],
    },
  };
}

/** The usual words, which each site below changes where its own pages differ. */
const usual: Readonly<Labels> = {
  find: "Book now",
  day: "Date",
  firstName: "First name",
  lastName: "Last name",
  email: "Email",
  phone: "Phone number",
  next: "Continue",
  book: "Confirm booking",
  modify: "Reschedule",
  saveChange: "Confirm new time",
  cancel: "Cancel appointment",
  confirmCancel: "Yes, cancel",
};

const isoDay = (local: string) => local.slice(0, 10);
const dmy = (local: string) =>
  `${local.slice(8, 10)}/${local.slice(5, 7)}/${local.slice(0, 4)}`;
const mdy = (local: string) =>
  `${local.slice(5, 7)}/${local.slice(8, 10)}/${local.slice(0, 4)}`;

const proofRules = () => ({
  code: /\b(?:confirmation|booking|appointment|reference|ref(?:erence)?\.?|order|task|request)\s*(?:number|code|id|no\.?|#)?\s*(?:is\s*)?[:#]?\s*((?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{2,22}[A-Z0-9])\b/iu,
  done: /\b(?:confirmed|you(?:'re| are) (?:all )?(?:set|booked)|booking (?:is )?complete|appointment (?:is )?(?:booked|scheduled)|request (?:is )?(?:sent|posted)|task (?:is )?(?:booked|posted))\b/iu,
});

const depositRule = () =>
  /(?:deposit|prepay(?:ment)?|pay now|booking fee|cancellation fee hold)[^\d₹$€£]{0,40}(?:₹|\$|A\$|US\$|€|£|Rs\.?\s?)\s?(\d+(?:[.,]\d{1,2})?)/iu;

interface SiteSpec {
  readonly id: string;
  readonly name: string;
  readonly sites: readonly string[];
  readonly countries: readonly string[];
  readonly labels: Partial<Labels>;
  readonly clock: "12" | "24";
  readonly day: (local: string) => string;
}

function profileOf(spec: SiteSpec): FlowSiteProfile {
  const labels: Labels = { ...usual, ...spec.labels };
  return {
    id: spec.id,
    name: spec.name,
    sites: spec.sites,
    countries: spec.countries,
    flows: flows(labels),
    slotLabel: spec.clock === "12" ? twelveHour : twentyFourHour,
    partyLabel: (size) => String(size),
    dayValue: spec.day,
    proof: proofRules(),
    deposit: depositRule(),
    manageShowsCode: true,
  };
}

/** Every appointment site with a recipe, health first, by market. */
const specs: readonly SiteSpec[] = [
  // Health. Each form asks a date of birth; nothing about why they are going is ever typed.
  {
    id: "zocdoc-site",
    name: "Zocdoc",
    sites: ["zocdoc.com"],
    countries: ["US"],
    labels: {
      find: "Book online",
      bornOn: "Date of birth",
      book: "Book appointment",
    },
    clock: "12",
    day: mdy,
  },
  {
    id: "hotdoc-site",
    name: "HotDoc",
    sites: ["hotdoc.com.au"],
    countries: ["AU"],
    labels: {
      find: "Book",
      bornOn: "Date of birth",
      book: "Book appointment",
      modify: "Change appointment",
    },
    clock: "12",
    day: dmy,
  },
  {
    id: "healthengine-site",
    name: "HealthEngine",
    sites: ["healthengine.com.au"],
    countries: ["AU"],
    labels: {
      find: "Book",
      bornOn: "Date of birth",
      book: "Confirm appointment",
    },
    clock: "12",
    day: dmy,
  },
  {
    id: "practo-site",
    name: "Practo",
    sites: ["practo.com"],
    countries: ["IN"],
    labels: {
      find: "Book Clinic Visit",
      book: "Confirm Clinic Visit",
      phone: "Mobile number",
    },
    clock: "12",
    day: dmy,
  },
  {
    id: "apollo247-site",
    name: "Apollo 24|7",
    sites: ["apollo247.com"],
    countries: ["IN"],
    labels: {
      find: "Book Hospital Visit",
      book: "Pay & Confirm",
      phone: "Mobile number",
    },
    clock: "12",
    day: dmy,
  },
  // Beauty and wellness.
  {
    id: "fresha-site",
    name: "Fresha",
    sites: ["fresha.com"],
    countries: ["US", "AU", "IN"],
    labels: { find: "Book now", next: "Continue", book: "Confirm" },
    clock: "12",
    day: isoDay,
  },
  {
    id: "booksy-site",
    name: "Booksy",
    sites: ["booksy.com"],
    countries: ["US"],
    labels: { find: "Book", book: "Confirm" },
    clock: "12",
    day: mdy,
  },
  {
    id: "vagaro-site",
    name: "Vagaro",
    sites: ["vagaro.com"],
    countries: ["US", "AU"],
    labels: { find: "Book Now", book: "Book Appointment" },
    clock: "12",
    day: mdy,
  },
  {
    id: "mindbody-site",
    name: "Mindbody",
    sites: ["mindbodyonline.com"],
    countries: ["US", "AU"],
    labels: { find: "Book now", book: "Book" },
    clock: "12",
    day: mdy,
  },
  {
    id: "square-appointments-site",
    name: "Square Appointments",
    sites: ["squareup.com", "square.site"],
    countries: ["US", "AU"],
    labels: { find: "Book", book: "Book appointment" },
    clock: "12",
    day: isoDay,
  },
  {
    id: "timely-site",
    name: "Timely",
    sites: ["gettimely.com"],
    countries: ["AU"],
    labels: { find: "Book now", book: "Confirm booking" },
    clock: "12",
    day: dmy,
  },
  // Home services. A marketplace's "book" posts a request for a day and time, or books a pro.
  {
    id: "urban-company-site",
    name: "Urban Company",
    sites: ["urbancompany.com"],
    countries: ["IN"],
    labels: { find: "Add", book: "Proceed to pay", phone: "Mobile number" },
    clock: "12",
    day: dmy,
  },
  {
    id: "airtasker-site",
    name: "Airtasker",
    sites: ["airtasker.com"],
    countries: ["AU"],
    labels: {
      find: "Post a task",
      book: "Post task",
      modify: "Edit task",
      cancel: "Cancel task",
    },
    clock: "12",
    day: dmy,
  },
  {
    id: "hipages-site",
    name: "hipages",
    sites: ["hipages.com.au"],
    countries: ["AU"],
    labels: {
      find: "Get quotes",
      book: "Submit job",
      modify: "Edit job",
      cancel: "Cancel job",
    },
    clock: "12",
    day: dmy,
  },
  {
    id: "thumbtack-site",
    name: "Thumbtack",
    sites: ["thumbtack.com"],
    countries: ["US"],
    labels: {
      find: "Check availability",
      book: "Book",
      cancel: "Cancel project",
    },
    clock: "12",
    day: mdy,
  },
  {
    id: "taskrabbit-site",
    name: "Taskrabbit",
    sites: ["taskrabbit.com"],
    countries: ["US"],
    labels: {
      find: "Select & Continue",
      book: "Confirm and chat",
      cancel: "Cancel task",
    },
    clock: "12",
    day: mdy,
  },
  {
    id: "angi-site",
    name: "Angi",
    sites: ["angi.com"],
    countries: ["US"],
    labels: {
      find: "Get quotes",
      book: "Submit request",
      cancel: "Cancel request",
    },
    clock: "12",
    day: mdy,
  },
];

/** Built per call: a profile holds expressions, which keep state of their own. */
export function appointmentSites(): readonly FlowSiteProfile[] {
  return specs.map(profileOf);
}

export function appointmentSite(id: string) {
  const spec = specs.find((one) => one.id === id);
  return spec === undefined ? undefined : profileOf(spec);
}
