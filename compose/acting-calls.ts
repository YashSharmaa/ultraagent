/**
 * A call that acts for a person, whose answer was lost, reads as one that may have gone through
 * (decision ONP9, `core/ports/acting.ts`), for every adapter at once: the composition hands every
 * adapter its way out through `notedFetch` and `notedEgress`, which note how each request that
 * could change something ended for the call it serves, and wraps every adapter it makes in
 * `actingMarked`, whose `actingMarks` name, port by port, the calls that act (a row per port, so a
 * new port does not compile until it says), each run by `acting`, which reads a failure by that
 * ending and by the failure's type. Nothing here reads a word of a failure or an answer.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { PortId } from "@core/control-plane/types";
import { lostAnswerOf, writeEndingOf } from "@core/ports/acting";
import type { WriteEnding } from "@core/ports/acting";
import type { AppointmentPartnerPort } from "@core/ports/booking/appointments";
import type { BookingPort } from "@core/ports/booking/offers";
import type { BookingPartnerPort } from "@core/ports/booking-partner";
import type { PortMap } from "@core/ports/catalog";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, PinnedEgress } from "@core/ports/common";
import { isTravelPartner } from "@core/ports/travel-partner";
import type { TravelPartnerPort } from "@core/ports/travel-partner";

/** One call that acts: how its last request that could change something ended, if one went. */
interface ActingCall {
  lastWrite: WriteEnding | undefined;
  /** The call that acts around it, which the same request serves. */
  readonly within: ActingCall | undefined;
}

const actingCalls = new AsyncLocalStorage<ActingCall>();

/** Methods that only read, whatever they reach. */
const readingMethods: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

function methodOf(target: Parameters<typeof fetch>[0], init?: RequestInit) {
  return (
    init?.method ?? (target instanceof Request ? target.method : "GET")
  ).toUpperCase();
}

/**
 * A request's ending, for every call that acts it serves. A refusal after a request that went
 * unanswered does not undo it (LAH5): a delete that worked, lost its answer and was tried again
 * into a 404 may have gone, so the call stays unanswered. A refusal after an answered request
 * (a draft made, then its send refused) stands as the call's refusal (ONP9).
 */
function note(ending: WriteEnding) {
  for (let call = actingCalls.getStore(); call; call = call.within) {
    call.lastWrite =
      ending === "refused" && call.lastWrite === "unanswered"
        ? "unanswered"
        : ending;
  }
}

/**
 * A read after a request that could change something was answered, which failed (no answer, or 400
 * and over): what that request did is not read, so it may have gone (ONP11: a hold paid, then its
 * order's read a 503). A read before any such request, or after a refused one, notes nothing.
 */
function readLost() {
  for (let call = actingCalls.getStore(); call; call = call.within) {
    if (call.lastWrite === "answered") call.lastWrite = "unanswered";
  }
}

async function notedRead(request: () => Promise<Response>) {
  try {
    const response = await request();
    if (response.status >= 400) readLost();
    return response;
  } catch (cause) {
    readLost();
    throw cause;
  }
}

/** A request's ending, noted for the calls that act it serves, and the request as it was. */
async function noted(method: string, request: () => Promise<Response>) {
  if (actingCalls.getStore() === undefined) return request();
  if (readingMethods.has(method)) return notedRead(request);
  try {
    const response = await request();
    note(writeEndingOf(response.status));
    return response;
  } catch (cause) {
    note("unanswered");
    throw cause;
  }
}

/** An adapter's way out, noting how each request that could change something ended. */
export function notedFetch(way: typeof fetch): typeof fetch {
  return (target, init) =>
    noted(methodOf(target, init), () => way(target, init));
}

/** A pinned way out (a sender's own unsubscribe address), noted the same way. */
export function notedEgress(
  egress: PinnedEgress | undefined
): PinnedEgress | undefined {
  if (egress === undefined) return undefined;
  return {
    ...egress,
    fetch: (url, init, to) =>
      noted(methodOf(url, init), () => egress.fetch(url, init, to)),
  };
}

/**
 * An adapter's deps with its way out noted, for a factory of the composition's own beside the
 * gate's (a call desk, a store's after-sale, a mandate rail): what it makes goes through
 * `actingMarked` too.
 */
export function actingDeps(deps: AdapterDeps): AdapterDeps {
  return {
    ...deps,
    fetch: notedFetch(deps.fetch),
    pinnedEgress: notedEgress(deps.pinnedEgress),
  };
}

/** One call that acts, its failure read by what its requests that could change something saw. */
async function acting<R>(run: () => Promise<R>): Promise<R> {
  const call: ActingCall = {
    lastWrite: undefined,
    within: actingCalls.getStore(),
  };
  try {
    return await actingCalls.run(call, run);
  } catch (cause) {
    throw lostAnswerOf(cause, call.lastWrite) ?? cause;
  }
}

/** Never reached: a call that acts is marked only where the adapter has it. */
function notThere(): Promise<never> {
  return Promise.reject(
    new PortError("adapter.no_method", "The adapter has no such call.")
  );
}

/** A port's adapter with each of its calls that act run by `acting`, and the rest its own. */
type Mark<P extends PortId> = (port: PortMap[P]) => PortMap[P];

/** A port none of whose calls acts for a person outside. */
type ForNobody = "acts for nobody";

/**
 * Every port's calls that act for a person (ONP9), by port: a row per port, so a new port does not
 * compile until it says.
 */
type ActingMarks = { readonly [P in PortId]: Mark<P> | ForNobody };

type MailPort = PortMap["mail"];
type FilesPort = PortMap["files"];

/**
 * A flights or stays adapter that is also a partner's own order interface (TV2-1) has calls that
 * act beyond the port's `book`: a hold or a booking placed, a hold paid, a change and a cancel
 * confirmed. Its reads (search, quote, retrieve, the change and cancel quotes) stay its own.
 */
function partnerMarked<Q>(
  port: BookingPort<Q>,
  marked: BookingPort<Q>
): BookingPort<Q> {
  if (!isTravelPartner(port)) return marked;
  const acts: Pick<
    TravelPartnerPort<Q>,
    "place" | "payHold" | "confirmChange" | "confirmCancel"
  > = {
    place: (...a) => acting(() => port.place(...a)),
    payHold: (...a) => acting(() => port.payHold(...a)),
    confirmChange: (...a) => acting(() => port.confirmChange(...a)),
    confirmCancel: (...a) => acting(() => port.confirmCancel(...a)),
  };
  return { ...marked, ...acts };
}

/**
 * A restaurant partner's booking interface behind the reservations port (BKR1), which the booking
 * desk drives itself: a booking made, moved or called off acts for a person (LAH3), as the port's
 * own `book` does. Its reads (availability, lookup) stay its own.
 */
function bookingPartnerMarked(partner: BookingPartnerPort): BookingPartnerPort {
  return {
    ...partner,
    book: (...a) => acting(() => partner.book(...a)),
    change: (...a) => acting(() => partner.change(...a)),
    cancel: (...a) => acting(() => partner.cancel(...a)),
  };
}

/** An appointment provider's own interface behind the appointments port (AP-1), the same way. */
function appointmentPartnerMarked(
  partner: AppointmentPartnerPort
): AppointmentPartnerPort {
  return {
    ...partner,
    book: (...a) => acting(() => partner.book(...a)),
    change: (...a) => acting(() => partner.change(...a)),
    cancel: (...a) => acting(() => partner.cancel(...a)),
  };
}

export const actingMarks: ActingMarks = {
  mail: (port) => {
    const marked: MailPort = {
      ...port,
      organize: (...a) => acting(() => port.organize(...a)),
      draft: (...a) => acting(() => port.draft(...a)),
      send: (...a) => acting(() => port.send(...a)),
    };
    // Marked only where the adapter has them, so one without them still says so.
    if (port.discardDraft !== undefined) {
      marked.discardDraft = (...a) =>
        acting(() => port.discardDraft?.(...a) ?? notThere());
    }
    if (port.oneClickUnsubscribe !== undefined) {
      marked.oneClickUnsubscribe = (...a) =>
        acting(() => port.oneClickUnsubscribe?.(...a) ?? notThere());
    }
    return marked;
  },
  calendar: (port) => ({
    ...port,
    createEvent: (...a) => acting(() => port.createEvent(...a)),
    updateEvent: (...a) => acting(() => port.updateEvent(...a)),
    deleteEvent: (...a) => acting(() => port.deleteEvent(...a)),
  }),
  "team-chat": (port) => ({
    ...port,
    postMessage: (...a) => acting(() => port.postMessage(...a)),
  }),
  notes: (port) => ({
    ...port,
    append: (...a) => acting(() => port.append(...a)),
    addRow: (...a) => acting(() => port.addRow(...a)),
  }),
  crm: (port) => ({
    ...port,
    update: (...a) => acting(() => port.update(...a)),
    logNote: (...a) => acting(() => port.logNote(...a)),
    addTask: (...a) => acting(() => port.addTask(...a)),
    createContact: (...a) => acting(() => port.createContact(...a)),
  }),
  marketing: (port) => ({
    ...port,
    createEmailDraft: (...a) => acting(() => port.createEmailDraft(...a)),
  }),
  social: (port) => ({
    ...port,
    post: (...a) => acting(() => port.post(...a)),
  }),
  files: (port) => {
    const marked: FilesPort = {
      ...port,
      create: (...a) => acting(() => port.create(...a)),
      appendRows: (...a) => acting(() => port.appendRows(...a)),
      appendText: (...a) => acting(() => port.appendText(...a)),
    };
    // Marked only where the adapter has them, so one without them still says so.
    if (port.putAsIs !== undefined) {
      marked.putAsIs = (...a) =>
        acting(() => port.putAsIs?.(...a) ?? notThere());
    }
    if (port.trash !== undefined) {
      marked.trash = (...a) => acting(() => port.trash?.(...a) ?? notThere());
    }
    if (port.clearRange !== undefined) {
      marked.clearRange = (...a) =>
        acting(() => port.clearRange?.(...a) ?? notThere());
    }
    return marked;
  },
  tasks: (port) => ({
    ...port,
    add: (...a) => acting(() => port.add(...a)),
    setDone: (...a) => acting(() => port.setDone(...a)),
    remove: (...a) => acting(() => port.remove(...a)),
  }),
  issues: (port) => ({
    ...port,
    comment: (...a) => acting(() => port.comment(...a)),
    create: (...a) => acting(() => port.create(...a)),
    update: (...a) => acting(() => port.update(...a)),
  }),
  "code-host": (port) => ({
    ...port,
    comment: (...a) => acting(() => port.comment(...a)),
    createIssue: (...a) => acting(() => port.createIssue(...a)),
  }),
  payments: (port) => ({
    ...port,
    start: (...a) => acting(() => port.start(...a)),
    finish: (...a) => acting(() => port.finish(...a)),
    cancel: (...a) => acting(() => port.cancel(...a)),
  }),
  flights: (port) =>
    partnerMarked(port, {
      ...port,
      book: (...a) => acting(() => port.book(...a)),
    }),
  stays: (port) =>
    partnerMarked(port, {
      ...port,
      book: (...a) => acting(() => port.book(...a)),
    }),
  reservations: (port) => ({
    ...port,
    book: (...a) => acting(() => port.book(...a)),
    partner:
      port.partner === undefined
        ? undefined
        : bookingPartnerMarked(port.partner),
  }),
  places: (port) => ({
    ...port,
    book: (...a) => acting(() => port.book(...a)),
  }),
  rides: (port) => ({
    ...port,
    book: (...a) => acting(() => port.book(...a)),
  }),
  tickets: (port) => ({
    ...port,
    book: (...a) => acting(() => port.book(...a)),
  }),
  appointments: (port) => ({
    ...port,
    book: (...a) => acting(() => port.book(...a)),
    partner:
      port.partner === undefined
        ? undefined
        : appointmentPartnerMarked(port.partner),
  }),
  "agent-mail": (port) => ({
    ...port,
    send: (...a) => acting(() => port.send(...a)),
  }),
  telephony: (port) => ({
    ...port,
    dial: (...a) => acting(() => port.dial(...a)),
    hangUp: (...a) => acting(() => port.hangUp(...a)),
  }),
  "call-agent": (port) => ({
    ...port,
    start: (...a) => acting(() => port.start(...a)),
  }),
  "mandate-payments": (port) => ({
    ...port,
    startSetup: (...a) => acting(() => port.startSetup(...a)),
    charge: (...a) => acting(() => port.charge(...a)),
    refund: (...a) => acting(() => port.refund(...a)),
    cancelMandate: (...a) => acting(() => port.cancelMandate(...a)),
  }),
  food: (port) => ({
    ...port,
    place: (...a) => acting(() => port.place(...a)),
    cancel: (...a) => acting(() => port.cancel(...a)),
    reportIssue: (...a) => acting(() => port.reportIssue(...a)),
  }),
  groceries: (port) => ({
    ...port,
    holdSlot: (...a) => acting(() => port.holdSlot(...a)),
    answerSubstitutions: (...a) => acting(() => port.answerSubstitutions(...a)),
    place: (...a) => acting(() => port.place(...a)),
    cancel: (...a) => acting(() => port.cancel(...a)),
    reportIssue: (...a) => acting(() => port.reportIssue(...a)),
  }),
  "ride-orders": (port) => ({
    ...port,
    request: (...a) => acting(() => port.request(...a)),
    place: (...a) => acting(() => port.place(...a)),
    cancel: (...a) => acting(() => port.cancel(...a)),
    reportIssue: (...a) => acting(() => port.reportIssue(...a)),
  }),
  "store-orders": (port) => ({
    ...port,
    cancel: (...a) => acting(() => port.cancel(...a)),
    startReturn: (...a) => acting(() => port.startReturn(...a)),
    refund: (...a) => acting(() => port.refund(...a)),
  }),
  "agent-peers": (port) => ({
    ...port,
    ask: (...a) => acting(() => port.ask(...a)),
  }),
  // Left out on purpose: the channel's own sends say how far they landed themselves
  // (`ChannelSendError.landing`); the connection catalogue's `run` serves reads and writes alike; a
  // sign-in's plumbing; the sign-up page's code, which the person asks for again with one tap; and
  // our own machines, stores and models, which act for nobody outside.
  channel: "acts for nobody",
  apps: "acts for nobody",
  connector: "acts for nobody",
  "sms-code": "acts for nobody",
  llm: "acts for nobody",
  voice: "acts for nobody",
  search: "acts for nobody",
  "page-read": "acts for nobody",
  browser: "acts for nobody",
  contacts: "acts for nobody",
  "meeting-notes": "acts for nobody",
  payouts: "acts for nobody",
  "video-links": "acts for nobody",
  media: "acts for nobody",
  blob: "acts for nobody",
  telemetry: "acts for nobody",
  anchor: "acts for nobody",
  age: "acts for nobody",
  document: "acts for nobody",
  image: "acts for nobody",
  weather: "acts for nobody",
  gifs: "acts for nobody",
  sound: "acts for nobody",
  compute: "acts for nobody",
  "content-screen": "acts for nobody",
  "memory-search": "acts for nobody",
  ocr: "acts for nobody",
  parcels: "acts for nobody",
};

/**
 * The adapter as made, its calls that act for a person (`actingMarks`) reading a lost answer as
 * one that may have gone through, every other call its own. A port with no call that acts gets its
 * adapter back as it was.
 */
export function actingMarked<P extends PortId>(
  port: P,
  instance: PortMap[P]
): PortMap[P] {
  const mark: Mark<P> | ForNobody = actingMarks[port];
  return mark === "acts for nobody" ? instance : mark(instance);
}
