/**
 * Which of their saved details goes into which field of a PDF form (decision FN9, GAP-36, D-05).
 * A field is matched by its own words, its tooltip and its name, to one detail; anything else is
 * left for them, and so is every signature, every checkbox (agreeing is theirs to do) and every
 * read-only field. The plan is read back to them, field by field, before anything is filled.
 */
import type { FormField } from "../ports/document";

const formDetails = [
  "full_name",
  "first_name",
  "last_name",
  "email",
  "phone",
  "date_of_birth",
  "address_line1",
  "address_line2",
  "city",
  "region",
  "postal_code",
  "country",
] as const;
export type FormDetail = (typeof formDetails)[number];

/** Their saved details, from the vault's contact and address, and nothing else. */
export interface TheirDetails {
  readonly fullName?: string | undefined;
  readonly email?: string | undefined;
  readonly phone?: string | undefined;
  /** ISO, YYYY-MM-DD. */
  readonly dateOfBirth?: string | undefined;
  readonly address?:
    | {
        readonly line1: string;
        readonly line2?: string | undefined;
        readonly city: string;
        readonly region: string;
        readonly postalCode: string;
        readonly country: string;
      }
    | undefined;
}

/** A field's words, its name's underscores, dots and joined words split out, lower case. */
function wordsOf(field: Pick<FormField, "label" | "name">) {
  return `${field.label} ${field.name}`
    .replaceAll(/([a-z])([A-Z])/gu, "$1 $2")
    .replaceAll(/[_.\-[\]()/:]+/gu, " ")
    .toLowerCase()
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/** Whose name a field asks for when it is not theirs: a company's, a parent's, a bank's. */
const someoneElses =
  /\b(?:company|business|employer|organi[sz]ation|bank|branch|nominee|guardian|father'?s?|mother'?s?|spouse'?s?|husband'?s?|wife'?s?|parent'?s?|emergency|referee|reference|landlord|agent|witness|user|account|card|holder|beneficiary|doctor|school|course|product|file)\b/u;

/**
 * Words that make a field about another person or a body, whatever detail it asks for: an
 * emergency contact's phone, a father's date of birth, an employer's address (A2B8). Narrower
 * than `someoneElses`, which also names the person's own fields ("Account holder email").
 */
const anotherPerson =
  /\b(?:company|business|employer|organi[sz]ation|bank|branch|nominee|guardian|father'?s?|mother'?s?|spouse'?s?|husband'?s?|wife'?s?|parent'?s?|emergency|referee|reference|landlord|witness|beneficiary|doctor|school)\b/u;

/** Which of their details a field takes, by its own words, or undefined. */
export function detailOf(
  field: Pick<FormField, "label" | "name">
): FormDetail | undefined {
  const words = wordsOf(field);
  if (anotherPerson.test(words)) return undefined;
  if (/\b(?:e ?mail)\b/u.test(words)) return "email";
  if (
    /\b(?:date of birth|birth ?date|dob|birthday|(?:day|month|year) of birth|birth (?:day|month|year))\b/u.test(
      words
    )
  ) {
    return "date_of_birth";
  }
  if (
    /\b(?:phone|mobile|telephone|tel|cell|contact number|mob)\b/u.test(words) &&
    !/\bfax\b/u.test(words)
  ) {
    return "phone";
  }
  if (
    /\b(?:post ?code|postal ?code|zip(?: ?code)?|pin ?code|pincode)\b/u.test(
      words
    )
  ) {
    return "postal_code";
  }
  if (/\bcountry\b/u.test(words)) return "country";
  if (/\b(?:city|town|suburb|locality)\b/u.test(words)) return "city";
  if (/\b(?:state|province|region|territory|county)\b/u.test(words))
    return "region";
  if (
    /\b(?:address(?: line)? ?2|apartment|apt|suite|unit|flat|building)\b/u.test(
      words
    )
  ) {
    return "address_line2";
  }
  if (
    /\b(?:address(?: line)? ?1|street address|residential address|home address|address|street)\b/u.test(
      words
    ) &&
    !/\b(?:ip|web|billing address 2)\b/u.test(words)
  ) {
    return "address_line1";
  }
  if (someoneElses.test(words)) return undefined;
  if (/\b(?:first|given|fore) ?name\b/u.test(words)) return "first_name";
  if (/\b(?:last|family|sur) ?name\b|\bsurname\b/u.test(words))
    return "last_name";
  if (
    /\b(?:full ?name|applicant name|name of (?:the )?applicant|your name|name)\b/u.test(
      words
    )
  ) {
    return "full_name";
  }
  return undefined;
}

/** One part of a date, when a field is one of three boxes: the day, the month or the year. */
const dayPart = /\b(?:day|dd)\b/u;
const monthPart = /\b(?:month|mm)\b/u;
const yearPart = /\b(?:year|yyyy|yy)\b/u;

/** The part of a date a box is for, when its words name only that one (decision FS4). */
function datePartOf(field: Pick<FormField, "label" | "name">) {
  const words = wordsOf(field);
  const parts = [
    dayPart.test(words) ? "day" : undefined,
    monthPart.test(words) ? "month" : undefined,
    yearPart.test(words) ? "year" : undefined,
  ].filter((part) => part !== undefined);
  return parts.length === 1 ? parts[0] : undefined;
}

/**
 * A date of birth the way the form asks for it: one part where the field is one of three boxes
 * ("DOB DD", "Month", "YYYY"), the form's own pattern if it names one, else DD/MM/YYYY.
 */
function dateFor(field: Pick<FormField, "label" | "name">, iso: string) {
  const [year = "", month = "", day = ""] = iso.split("-");
  const words = wordsOf(field);
  switch (datePartOf(field)) {
    case "day":
      return day;
    case "month":
      return month;
    case "year":
      return /\byy\b/u.test(words) && !/\byyyy\b/u.test(words)
        ? year.slice(-2)
        : year;
    default:
      break;
  }
  if (/\bddmmyyyy\b/u.test(words)) return `${day}${month}${year}`;
  if (/\bmm ?(?:\/|-)? ?dd\b/u.test(words)) return `${month}/${day}/${year}`;
  if (/\byyyy ?(?:\/|-)? ?mm\b/u.test(words)) return iso;
  return `${day}/${month}/${year}`;
}

const monthNames = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
] as const;

/**
 * The option a choice offers for a value, as it writes it: the value itself, or for a day's or a
 * month's box its number without a leading zero, or a month by its name or its first three letters.
 */
function optionFor(
  field: Pick<FormField, "label" | "name" | "options">,
  detail: FormDetail,
  value: string
) {
  const options = field.options ?? [];
  const same = (wanted: string) =>
    options.find(
      (option) => option.trim().toLowerCase() === wanted.toLowerCase()
    );
  const exact = same(value);
  if (exact !== undefined || detail !== "date_of_birth") return exact;
  const part = datePartOf(field);
  if (part !== "day" && part !== "month") return undefined;
  const number = Number(value);
  const plain = same(String(number));
  if (plain !== undefined || part === "day") return plain;
  const name = monthNames[number - 1];
  return name === undefined
    ? undefined
    : (same(name) ?? same(name.slice(0, 3)));
}

/** What a detail is, from what they saved. */
function valueOf(
  detail: FormDetail,
  field: Pick<FormField, "label" | "name">,
  details: TheirDetails
) {
  const [first, ...rest] = (details.fullName ?? "").trim().split(/\s+/u);
  switch (detail) {
    case "full_name":
      return details.fullName;
    case "first_name":
      return first === undefined || first === "" ? undefined : first;
    case "last_name":
      return rest.length > 0 ? rest.join(" ") : undefined;
    case "email":
      return details.email;
    case "phone":
      return details.phone;
    case "date_of_birth":
      return details.dateOfBirth
        ? dateFor(field, details.dateOfBirth)
        : undefined;
    case "address_line1":
      return details.address?.line1;
    case "address_line2":
      return details.address?.line2;
    case "city":
      return details.address?.city;
    case "region":
      return details.address?.region;
    case "postal_code":
      return details.address?.postalCode;
    case "country":
      return details.address?.country;
  }
  return undefined;
}

export interface FormPlan {
  /** What goes in, field by field, in the form's order: what is read back to them first. */
  readonly fill: readonly {
    readonly name: string;
    readonly label: string;
    readonly detail: FormDetail;
    readonly value: string;
  }[];
  /** What is left for them, by the form's own words. */
  readonly left: readonly { readonly name: string; readonly label: string }[];
}

/**
 * Their details against the form's fields. Only a text field, or a choice that offers exactly the
 * value, takes one; a value the field cannot hold whole is left for them rather than cut.
 */
export function formPlan(
  fields: readonly FormField[],
  details: TheirDetails
): FormPlan {
  const fill: FormPlan["fill"][number][] = [];
  const left: FormPlan["left"][number][] = [];
  for (const field of fields) {
    if (field.readOnly) continue;
    const label = field.label.trim().slice(0, 80) || field.name;
    const detail =
      field.kind === "text" || field.kind === "choice"
        ? detailOf(field)
        : undefined;
    const value = detail ? valueOf(detail, field, details)?.trim() : undefined;
    const chosen =
      detail === undefined || value === undefined || value === ""
        ? undefined
        : field.kind === "choice"
          ? optionFor(field, detail, value)
          : value;
    const fits =
      chosen !== undefined &&
      (field.maxLength === undefined || chosen.length <= field.maxLength);
    if (detail && chosen !== undefined && fits) {
      fill.push({ name: field.name, label, detail, value: chosen });
    } else {
      left.push({ name: field.name, label });
    }
  }
  return { fill, left };
}

/** The read-back, one line a field, then what is left: shown to them, never to a model. */
export function readBackLines(plan: FormPlan) {
  return [
    ...plan.fill.map(({ label, value }) => `• ${label}: ${value}`),
    ...(plan.left.length > 0
      ? [`Left for you: ${plan.left.map(({ label }) => label).join(", ")}.`]
      : []),
  ];
}
