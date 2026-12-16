/**
 * The words around a CRM (GAP-64, GAP-87, W-23 to W-26): the one question a write asks, which
 * names the record as the CRM names it and every change, with a note's exact words; and a quiet
 * deal's row on the pipeline card. Built here from the call and never by a model. Pure.
 */
import type { CrmTouch, QuietDeal } from "../ports/crm";
import type { DealRow } from "../living/inbox";

const commonLabels: ReadonlyMap<string, string> = new Map([
  ["amount", "amount"],
  ["closedate", "close date"],
  ["stage", "stage"],
  ["name", "name"],
  ["email", "email"],
  ["company", "company"],
  ["title", "job title"],
]);

const squashed = (text: string) =>
  text.toLowerCase().replaceAll(/[\s_-]+/gu, "");

/** A field as a person reads it: "close date", or the CRM's own label as given. */
function fieldSaid(field: string) {
  return commonLabels.get(squashed(field)) ?? field;
}

const kindSaid = {
  contact: "contact",
  company: "company",
  deal: "deal",
} as const;

/**
 * "Okay to update the HubSpot deal "Northwind enterprise"?" with each change on its own line, the
 * note's exact words, and each task with when it is due on their clock. Where the record's name
 * could not be read, it says "that deal" rather than trust a model's label.
 */
export function crmWriteQuestion(input: {
  readonly crm: string;
  readonly kind: "contact" | "company" | "deal";
  readonly name: string | undefined;
  readonly changes: readonly {
    readonly field: string;
    readonly value: string;
  }[];
  readonly note: string | undefined;
  readonly tasks: readonly { readonly subject: string; readonly due: string }[];
}) {
  const record = input.name
    ? `the ${input.crm} ${kindSaid[input.kind]} "${input.name}"`
    : `that ${input.crm} ${kindSaid[input.kind]}`;
  const lines = [
    ...input.changes.map(
      (change) => `- ${fieldSaid(change.field)}: ${change.value}`
    ),
    ...(input.note === undefined ? [] : [`- log this note: "${input.note}"`]),
    ...input.tasks.map(
      (task) => `- add a task: "${task.subject}", due ${task.due}`
    ),
  ];
  return [`Okay to update ${record}?`, ...lines].join("\n");
}

/** A new contact, with only the fields that will be written. */
export function crmContactQuestion(input: {
  readonly crm: string;
  readonly fields: readonly {
    readonly label: string;
    readonly value: string;
  }[];
}) {
  return [
    `Okay to add a new contact to your ${input.crm}?`,
    ...input.fields.map((field) => `- ${field.label}: ${field.value}`),
  ].join("\n");
}

const touchWords: Readonly<Record<CrmTouch["kind"], string>> = {
  note: "a note",
  email: "an email",
  call: "a call",
  meeting: "a meeting",
  task: "a task",
};

function dayOn(at: string, zone: string | undefined) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: zone ?? "UTC",
      day: "numeric",
      month: "short",
    }).format(Date.parse(at));
  } catch {
    return at.slice(0, 10);
  }
}

/** "a note on 19 Oct", or that nothing was ever logged. */
function touchSaid(
  touch: CrmTouch | undefined,
  lastActivityAt: string | undefined,
  zone: string | undefined
) {
  if (touch) return `${touchWords[touch.kind]} on ${dayOn(touch.at, zone)}`;
  if (lastActivityAt) return `on ${dayOn(lastActivityAt, zone)}`;
  return "nothing logged yet";
}

/** A sum as a person reads it, in the deal's own currency where the CRM says it. */
function moneySaid(amount: QuietDeal["amount"]) {
  if (!amount) return undefined;
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency: amount.currency ?? "USD",
      maximumFractionDigits: 0,
    }).format(amount.amount);
  } catch {
    return String(amount.amount);
  }
}

/** One quiet deal as its card row. */
export function dealRowOf(
  deal: QuietDeal,
  now: number,
  zone: string | undefined
): DealRow {
  const last = deal.lastTouch?.at ?? deal.lastActivityAt;
  return {
    dealId: deal.id,
    name: deal.name,
    amount: moneySaid(deal.amount),
    lastTouch: touchSaid(deal.lastTouch, deal.lastActivityAt, zone),
    days:
      last === undefined
        ? undefined
        : Math.floor((now - Date.parse(last)) / 86_400_000),
    state: "open",
  };
}
