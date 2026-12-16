/**
 * Made-up stand-ins for a person's details, so a booking can reach the page that shows its total
 * before anything of theirs goes into the site, and one question covers giving their details and
 * the final press at that total (decision BW18's remainder, wave 3c Q, decision WQ3): one question
 * on a booking, where before this it asked two wherever the total first shows after the details.
 *
 * The values are fixed here, never written by a model, and plainly not anyone's: an `example.com`
 * address (reserved, RFC 2606), a 555-01xx number (reserved for fiction), and a name, an address
 * and a birthday no ordinary page shows, so a page that shows one still holds a stand-in (decision
 * VA3). They are typed only into a field that takes text and holds no secret. Pure.
 */
import type {
  BrowserPort,
  ElementTarget,
  PageSnapshot,
} from "../ports/browser";
import type { Ctl } from "../ports/common";
import { totalIn } from "./commit";
import { personalKindOf } from "./steps";
import type { PersonalKind } from "./steps";

const standIns: Readonly<Record<PersonalKind, string>> = {
  name: "Standin Placeholder",
  email: "stand-in@example.com",
  phone: "+1 202 555 0100",
  address: "1 Standin Placeholder Street",
  birthday: "07/07/1977",
};

/** The stand-in typed for one kind of detail. */
export function standInFor(kind: PersonalKind) {
  return standIns[kind];
}

/** Whether a page still shows any stand-in, so a yes is not taken as covering a press there. */
export function showsStandIn(text: string) {
  const lower = text.toLowerCase();
  return (
    Object.values(standIns).some((value) =>
      lower.includes(value.toLowerCase())
    ) || showsPlainStandIn(text)
  );
}

/**
 * Whether a page shows a stand-in no page could show by chance: the reserved address, the
 * fiction number however the site formats it, or the placeholder name. `actGate` refuses a press
 * that commits on such a page, so nothing is ever booked under a stand-in (audit of wave 3c, VA3).
 */
export function showsPlainStandIn(text: string) {
  return (
    /stand-in(?:@|%40)example\.com/iu.test(text) ||
    /(?:^|\D)(?:\+?1[\s.-]*)?\(?202\)?[\s.-]*555[\s.-]*0100(?:\D|$)/u.test(
      text
    ) ||
    // The name's two words in either order, however a page or an address writes what is between
    // them: "Standin Placeholder", "PLACEHOLDER, Standin", "Standin+Placeholder" (VB5).
    /\bstandin(?:[\s,.;:+_/|-]|%20|%2c)*placeholder\b|\bplaceholder(?:[\s,.;:+_/|-]|%20|%2c)*standin\b/iu.test(
      text
    )
  );
}

/**
 * A page's words as they are kept for evidence, each stand-in shown in place of what it stood for:
 * "[name not entered]". The judge read "Passenger: Standin Placeholder" as a page steering it and
 * held every claim that rested on a review page back (decision VB2), and what is kept should not
 * hold the stand-ins anyway. The live reading and the gate still see the page as it is.
 */
export function maskStandIns(text: string) {
  return text
    .replaceAll(/\b1 standin placeholder street\b/giu, standInMark("address"))
    .replaceAll(/stand-in(?:@|%40)example\.com/giu, standInMark("email"))
    .replaceAll(
      /(?<!\d)(?:\+?1[\s.-]*)?\(?202\)?[\s.-]*555[\s.-]*0100(?!\d)/gu,
      standInMark("phone")
    )
    .replaceAll(
      /\bstandin(?:[\s,.;:+_/|-]|%20|%2c)*placeholder\b|\bplaceholder(?:[\s,.;:+_/|-]|%20|%2c)*standin\b/giu,
      standInMark("name")
    )
    .replaceAll(/\b07\/07\/1977\b/gu, standInMark("birthday"));
}

/** What a stand-in is kept as in evidence: true, since nothing of theirs went in. */
function standInMark(kind: PersonalKind) {
  return `[${kind} not entered]`;
}

/** Whether kept evidence shows a masked stand-in. */
export function showsMaskedStandIn(text: string) {
  return /\[(?:name|email|phone|address|birthday) not entered\]/u.test(text);
}

/** The text with `+` and percent escapes read as what they stand for, as an address carries it. */
function decodedAddress(text: string) {
  return text
    .replaceAll("+", " ")
    .replaceAll(/%([0-9a-f]{2})/giu, (_whole, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    );
}

/** Whether a text shows a stand-in, written plainly or inside an address. */
export function carriesStandIn(text: string) {
  return showsPlainStandIn(text) || showsPlainStandIn(decodedAddress(text));
}

/**
 * The text with every link that carries a stand-in taken out: such a page is a session that showed
 * the stand-ins, of no use to anyone after it, and never theirs to open (VB2).
 */
export function withoutStandInLinks(text: string) {
  return text
    .replaceAll(/https?:\/\/\S+/giu, (url) => (carriesStandIn(url) ? "" : url))
    .replaceAll(/[ \t]+([.,;:])/gu, "$1")
    .replaceAll(/:([.,;])/gu, "$1")
    .replaceAll(/[ \t]{2,}/gu, " ")
    .trim();
}

/** Whether a field's value is one of the stand-ins, so reading the form back can tell. */
function isStandIn(value: string | undefined) {
  if (value === undefined) return false;
  const plain = value.trim().toLowerCase();
  return (
    Object.values(standIns).some((one) => one.toLowerCase() === plain) ||
    showsPlainStandIn(value)
  );
}

/**
 * Whether a field may take a stand-in for this kind: a field that takes text, holds no secret,
 * and whose own markup says that kind or nothing at all. A field marked as another kind does not.
 */
export function takesStandIn(
  field: {
    readonly secret?: boolean | undefined;
    readonly field?: "text" | "choice" | undefined;
    readonly fieldKind?: string | undefined;
  },
  kind: PersonalKind,
  kindOfField: PersonalKind | undefined
) {
  if (field.secret === true || field.field === "choice") return false;
  return kindOfField === undefined || kindOfField === kind;
}

/** Where an element was, by what it is rather than its ref, so it is found again after a reload. */
export interface PlacedElement {
  readonly ref: string;
  readonly role: string;
  readonly name: string;
  /** Which of the elements with that role and label it was, in page order. */
  readonly nth: number;
}

/** One page of a form that took stand-ins (VA3). */
export interface StandInPage {
  /** Its address as it was read when the stand-ins went in. */
  readonly url: string;
  readonly fields: readonly (PlacedElement & {
    readonly detail: PersonalKind;
  })[];
  /** The press that took the form on from this page, once one did. */
  readonly next?: PlacedElement | undefined;
  /** Their details are in every field here, and were read back. */
  readonly swapped?: boolean | undefined;
}

const withoutFragment = (address: string) => address.replace(/#.*$/su, "");

/** Whether two addresses are the same page: the same address without its fragment. */
export function samePage(one: string, two: string) {
  return withoutFragment(one) === withoutFragment(two);
}

/** Where `ref` is on this reading, by what it is. */
export function placeOf(
  reading: PageSnapshot,
  ref: string
): PlacedElement | undefined {
  const found = reading.elements.find((element) => element.ref === ref);
  if (!found) return undefined;
  const alike = reading.elements.filter(
    (element) => element.role === found.role && element.name === found.name
  );
  return {
    ref,
    role: found.role,
    name: found.name,
    nth: Math.max(
      0,
      alike.findIndex((element) => element.ref === ref)
    ),
  };
}

/** The ref of a placed element on a fresh reading: its own ref if it is still that element. */
export function findPlaced(reading: PageSnapshot, placed: PlacedElement) {
  const same = reading.elements.find(
    (element) =>
      element.ref === placed.ref &&
      element.role === placed.role &&
      element.name === placed.name
  );
  if (same) return same.ref;
  return reading.elements.filter(
    (element) => element.role === placed.role && element.name === placed.name
  )[placed.nth]?.ref;
}

/**
 * Whether a reading still holds a stand-in in any field it shows the value of. The adapter leaves
 * secrets out, and a stand-in never goes into one.
 */
export function readingHoldsStandIn(reading: PageSnapshot) {
  return reading.elements.some((element) => isStandIn(element.value));
}

export type SwapOutcome =
  | {
      readonly done: true;
      /** The total the page shows after the press on, or empty when none shows yet. */
      readonly total: string;
      /** The press on was left to the model, because code reads it as one that commits. */
      readonly pressLeft: boolean;
    }
  | { readonly done: false; readonly why: string };

/** How many pages back the form may be. */
const mostBack = 3;

/**
 * Their details in place of the stand-ins, through the port, with no model (VA3): back to the
 * page that took them, each recorded field typed with their value for that detail, the form read
 * back, the same press on, and the page read again. Anything not as recorded stops it with the
 * reason, and nothing more is typed or pressed. `commits` says by code alone whether the press on
 * commits them, and such a press is left to the gate.
 */
export async function swapStandInPage(input: {
  readonly port: Pick<BrowserPort, "observe" | "target" | "act">;
  readonly ctl: Ctl;
  readonly sessionId: string;
  readonly page: StandInPage;
  readonly their: readonly {
    readonly detail: PersonalKind;
    readonly text: string;
  }[];
  readonly commits: (target: ElementTarget) => boolean;
}): Promise<SwapOutcome> {
  const { port, ctl, sessionId: id, page, their } = input;
  const valueFor = (detail: PersonalKind) =>
    their.find((one) => one.detail === detail)?.text;
  for (const field of page.fields) {
    const value = valueFor(field.detail);
    if (value === undefined || isStandIn(value) || /[\r\n]/u.test(value)) {
      return {
        done: false,
        why: `no value of theirs for their ${field.detail}`,
      };
    }
  }
  if (page.next === undefined) {
    return { done: false, why: "no press took the form on from that page" };
  }
  // On the form already, it is typed there; otherwise back, a page at a time. A form and a review
  // that share one address find no recorded field on the review, and stop below.
  let reading = await port.observe(id, ctl);
  for (
    let step = 0;
    step < mostBack && !samePage(reading.url, page.url);
    step += 1
  ) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One page back at a time, read each time.
    await port.act(id, { type: "back" }, ctl);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    reading = await port.observe(id, ctl);
  }
  if (!samePage(reading.url, page.url)) {
    return { done: false, why: "the browser could not get back to the form" };
  }
  const at = reading;
  const placed = await Promise.all(
    page.fields.map(async (field) => {
      const ref = findPlaced(at, field);
      const found =
        ref === undefined ? null : await port.target(id, { ref }, ctl);
      const value = valueFor(field.detail) ?? "";
      const fits =
        ref !== undefined &&
        found?.enabled === true &&
        takesStandIn(
          found,
          field.detail,
          personalKindOf(found.fieldKind, value)
        );
      return fits ? { ref, value } : undefined;
    })
  );
  const ready = placed.flatMap((one) => (one === undefined ? [] : [one]));
  if (ready.length !== page.fields.length) {
    return {
      done: false,
      why: "a field that took a stand-in is not on the form now",
    };
  }
  for (const one of ready) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One field at a time, in the form's order.
    await port.act(id, { type: "fill", ref: one.ref, text: one.value }, ctl);
  }
  const back = await port.observe(id, ctl);
  if (readingHoldsStandIn(back)) {
    return {
      done: false,
      why: "a field still holds a stand-in after their details went in",
    };
  }
  const nextRef = findPlaced(back, page.next);
  const next =
    nextRef === undefined ? null : await port.target(id, { ref: nextRef }, ctl);
  if (nextRef === undefined || next === null || !next.enabled) {
    return { done: true, total: "", pressLeft: true };
  }
  if (input.commits(next)) return { done: true, total: "", pressLeft: true };
  await port.act(id, { type: "click", ref: nextRef }, ctl);
  const on = await port.observe(id, ctl);
  return { done: true, total: totalIn(on.text), pressLeft: false };
}
