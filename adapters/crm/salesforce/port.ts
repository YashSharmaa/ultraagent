/**
 * Salesforce's CRM over its REST API v66.0, on the org's own address: `query` (SOQL) to read
 * contacts, accounts and opportunities with their activity (`ActivityHistories`,
 * `OpenActivities`) and their links (`OpportunityContactRoles`, `Contacts`, `Opportunities`),
 * `parameterizedSearch` to find by words, `describe` to say a field as the org labels it and
 * whether it can be changed, `PATCH` to change one, composite `sobjects` with `allOrNone` for the
 * Tasks a note or a task becomes, and a contact create that an org's duplicate rule may answer
 * with the record it already holds. Each call carries the person's own access token and nothing
 * that names them. Nothing read is kept here.
 *
 * The org's address rides in front of the token (`<instance_url> <token>`, decision B2SF1), and an
 * address that is not on a Salesforce domain is refused before any call. Every value put into a
 * SOQL text is a quoted, escaped literal, an id matching Salesforce's id shape, a date this code
 * formatted, or a field name the org's own describe listed; nothing else reaches a query.
 * Every Salesforce name (an object, a field, a relationship) lives here and nowhere else.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { answerCapOf, readAllText } from "@core/ports/read-body";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import type { ConnectorAccess } from "@core/ports/connector";
import type {
  CrmCompany,
  CrmContact,
  CrmDeal,
  CrmDealFilter,
  CrmDueTask,
  CrmField,
  CrmLead,
  CrmNote,
  CrmPort,
  CrmRecord,
  CrmRecordKind,
  CrmRecordRef,
  CrmRefusedChange,
  CrmTask,
  CrmTouch,
  CrmTouchKind,
} from "@core/ports/crm";

const apiRoot = "/services/data/v66.0";
const callLimitMs = 10_000;
/** How many custom fields a read shows and a change can name, as HubSpot's adapter does. */
const mostCustomFields = 30;
const mostRelated = 10;

const salesforceSuffixes: readonly string[] = [
  "salesforce.com",
  "force.com",
  "cloudforce.com",
  "database.com",
];

const objectOf: Readonly<Record<CrmRecordKind, string>> = {
  contact: "Contact",
  company: "Account",
  deal: "Opportunity",
};

/** The key prefix Salesforce gives every record of these standard objects. */
const prefixOf: Readonly<Record<CrmRecordKind, string>> = {
  contact: "003",
  company: "001",
  deal: "006",
};

const idPattern = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/u;
const apiNamePattern = /^[A-Za-z][A-Za-z0-9_]{0,79}$/u;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

const fieldsOf: Readonly<Record<CrmRecordKind, readonly string[]>> = {
  contact: [
    "Id",
    "FirstName",
    "LastName",
    "Email",
    "Title",
    "AccountId",
    "Account.Name",
    "LastModifiedDate",
  ],
  company: ["Id", "Name", "Website", "LastModifiedDate"],
  deal: [
    "Id",
    "Name",
    "toLabel(StageName)",
    "Amount",
    "CloseDate",
    "IsClosed",
    "LastActivityDate",
    "LastModifiedDate",
    "AccountId",
    "Owner.Name",
  ],
};

/** One query batch answers 2,000 rows (Salesforce's query reference); a list asks no more. */
const mostRows = 2000;
/** A record's timeline reads at most this many of its activities, as one subquery may. */
const mostActivities = 100;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/u;

const leadFields =
  "Id, FirstName, LastName, Company, Email, Title, toLabel(Status), toLabel(LeadSource), CreatedDate, Owner.Name";

const historyFields =
  "Id, Subject, Description, ActivityDate, ActivitySubtype, IsTask, LastModifiedDate";
const history = (limit: number) =>
  `(SELECT ${historyFields} FROM ActivityHistories ORDER BY ActivityDate DESC, LastModifiedDate DESC LIMIT ${String(limit)})`;
const openActivities =
  "(SELECT Id, Subject, ActivityDate, IsTask FROM OpenActivities ORDER BY ActivityDate ASC, LastModifiedDate DESC LIMIT 20)";

/** The links each kind of record reads, as child subqueries. */
const linksOf: Readonly<Record<CrmRecordKind, readonly string[]>> = {
  deal: [
    `(SELECT ContactId FROM OpportunityContactRoles LIMIT ${String(mostRelated)})`,
  ],
  contact: [
    `(SELECT OpportunityId FROM OpportunityContactRoles LIMIT ${String(mostRelated)})`,
  ],
  company: [
    `(SELECT Id FROM Contacts ORDER BY LastModifiedDate DESC LIMIT ${String(mostRelated)})`,
    `(SELECT Id FROM Opportunities ORDER BY LastModifiedDate DESC LIMIT ${String(mostRelated)})`,
  ],
};

/** The fields every CRM has, as each kind of Salesforce record calls them. */
const commonFields: Readonly<
  Record<CrmRecordKind, Readonly<Record<string, string>>>
> = {
  deal: {
    amount: "Amount",
    closedate: "CloseDate",
    stage: "StageName",
    name: "Name",
  },
  contact: {
    email: "Email",
    title: "Title",
    firstname: "FirstName",
    lastname: "LastName",
  },
  company: { name: "Name", domain: "Website" },
};

const numberTypes: ReadonlySet<string> = new Set([
  "double",
  "currency",
  "percent",
  "int",
  "long",
]);
const textTypes: ReadonlySet<string> = new Set([
  "string",
  "textarea",
  "email",
  "phone",
  "url",
]);

type Row = Readonly<Record<string, JsonValue>>;

const rowSchema = z.record(z.string(), jsonValueSchema);

const querySchema = z.looseObject({
  totalSize: z.number().default(0),
  records: z.array(rowSchema).default([]),
});

const childSchema = z
  .looseObject({ records: z.array(rowSchema).default([]) })
  .nullish();

const searchSchema = z.looseObject({
  searchRecords: z
    .array(
      z.looseObject({
        attributes: z.looseObject({ type: z.string() }),
        Id: z.string(),
      })
    )
    .default([]),
});

const describeSchema = z.looseObject({
  fields: z
    .array(
      z.looseObject({
        name: z.string(),
        label: z.string().default(""),
        type: z.string().default("string"),
        updateable: z.boolean().default(false),
        custom: z.boolean().default(false),
        calculated: z.boolean().default(false),
        picklistValues: z
          .array(
            z.looseObject({
              label: z.string().nullish(),
              value: z.string(),
              active: z.boolean().default(true),
            })
          )
          .default([]),
      })
    )
    .default([]),
});

type Described = z.infer<typeof describeSchema>["fields"][number];

const statusSchema = z.looseObject({
  records: z
    .array(
      z.looseObject({
        ApiName: z.string(),
        IsClosed: z.boolean().default(false),
        IsDefault: z.boolean().default(false),
      })
    )
    .default([]),
});

const compositeSchema = z.array(
  z.looseObject({
    id: z.string().nullish(),
    success: z.boolean(),
  })
);

const createdSchema = z.looseObject({ id: z.string() });

const errorListSchema = z.array(
  z.looseObject({
    errorCode: z.string().optional(),
    duplicateResult: z
      .looseObject({
        matchResults: z
          .array(
            z.looseObject({
              matchRecords: z
                .array(
                  z.looseObject({
                    record: z.looseObject({
                      attributes: z
                        .looseObject({ type: z.string().optional() })
                        .optional(),
                      Id: z.string().optional(),
                    }),
                  })
                )
                .default([]),
            })
          )
          .default([]),
      })
      .optional(),
  })
);

/**
 * Salesforce's answer past what one read takes (RLY9, RLY53): the call fails, and nothing of it
 * is kept.
 */
const tooLargeAnswer = {
  code: "connector.too_large",
  message: "Salesforce's answer was more than one read takes.",
} as const;

/** An org's own address, as an https origin on a Salesforce domain, or nothing. */
function salesforceOriginOf(text: string): string | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  const host = url.hostname.toLowerCase();
  const plain =
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    (url.pathname === "/" || url.pathname === "") &&
    url.search === "" &&
    url.hash === "" &&
    /^[a-z0-9.-]+$/u.test(host);
  if (!plain) return undefined;
  return salesforceSuffixes.some((suffix) => host.endsWith(`.${suffix}`))
    ? `https://${host}`
    : undefined;
}

interface Org {
  readonly origin: string;
  readonly token: string;
}

/** The org and the token, from what the grant holds; anything else is never sent (B2SF1). */
function orgOf(access: ConnectorAccess): Org {
  const at = access.accessToken.indexOf(" ");
  const origin =
    at > 0 ? salesforceOriginOf(access.accessToken.slice(0, at)) : undefined;
  const token = at > 0 ? access.accessToken.slice(at + 1) : "";
  if (origin === undefined || token === "" || /\s/u.test(token)) {
    throw new PortError(
      "connector.host_refused",
      "The grant names no Salesforce address, so nothing was sent."
    );
  }
  return { origin, token };
}

/** A SOQL string literal: quoted, with every character SOQL treats specially escaped. */
export function soqlQuoted(value: string) {
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "\\'")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t")
    .replaceAll("\b", "\\b")
    .replaceAll("\f", "\\f");
  return `'${escaped}'`;
}

/** A record's id, checked for Salesforce's shape and the kind's own prefix, or nothing. */
function idOf(kind: CrmRecordKind, id: string) {
  return idPattern.test(id) && id.startsWith(prefixOf[kind]) ? id : undefined;
}

function checkedRef(record: CrmRecordRef) {
  const id = idOf(record.kind, record.id);
  if (id === undefined) {
    throw new PortError("connector.not_found", "Nothing by that id.");
  }
  return id;
}

/** A plain error for each answer Salesforce gives, in closed codes. A 401 is worth one renewal. */
type ErrorList = z.infer<typeof errorListSchema>;

function errorOf(status: number, said: ErrorList | undefined) {
  const code = said?.[0]?.errorCode;
  if (status === 401 || code === "INVALID_SESSION_ID") {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  if (code === "API_DISABLED_FOR_ORG") {
    return new PortError(
      "crm.edition",
      "This Salesforce org's edition doesn't allow apps to reach it, so nothing was read or changed. Their Salesforce admin can say which editions do."
    );
  }
  if (code === "REQUEST_LIMIT_EXCEEDED") {
    return new PortError(
      "crm.limit",
      "This Salesforce org has used up its API calls for now, so nothing was read or changed. It resets on Salesforce's own schedule."
    );
  }
  if (code?.startsWith("INSUFFICIENT_ACCESS") === true || status === 403) {
    return new PortError(
      "crm.no_access",
      "Their Salesforce user isn't allowed to do that, so nothing was changed. Their Salesforce admin decides what each user can do."
    );
  }
  if (
    status === 404 ||
    code === "NOT_FOUND" ||
    code === "INVALID_ID_FIELD" ||
    code === "ENTITY_IS_DELETED"
  ) {
    return new PortError("connector.not_found", "Nothing by that id.");
  }
  if (status === 400 && code !== undefined && /^[A-Z_]{3,60}$/u.test(code)) {
    // The org's own rule refused it (a validation rule, a required field). Its words are the
    // org's, so only the closed code is said.
    return new PortError(
      "crm.refused",
      `Salesforce refused it (${code}), so nothing was changed.`
    );
  }
  return new PortError(
    "connector.status",
    `Salesforce answered ${String(status)}.`,
    { retryable: status === 503 }
  );
}

interface Raw {
  readonly status: number;
  readonly body: unknown;
}

async function send(
  deps: AdapterDeps,
  org: Org,
  path: string,
  ctl: Ctl,
  init: { readonly method?: string; readonly body?: JsonObject } = {}
): Promise<Raw> {
  const method = init.method ?? "GET";
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${org.token}`,
  });
  if (init.body !== undefined) headers.set("content-type", "application/json");
  const response = await deps
    .fetch(`${org.origin}${apiRoot}${path}`, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      throw new PortError(
        "connector.unreachable",
        "Salesforce did not answer.",
        { cause, retryable: method === "GET" }
      );
    });
  // Read whole or not at all, never past the cap (RLY9, RLY53).
  const text = await readAllText(
    response,
    answerCapOf(deps.vendorCalls),
    tooLargeAnswer,
    ctl.noteAnswerBytes
  );
  let body: unknown;
  try {
    body = text === "" ? undefined : JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { status: response.status, body };
}

async function call<T>(
  deps: AdapterDeps,
  org: Org,
  path: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  init: { readonly method?: string; readonly body?: JsonObject } = {}
): Promise<T> {
  const raw = await send(deps, org, path, ctl, init);
  if (raw.status < 200 || raw.status >= 300) {
    const error = errorOf(raw.status, errorListSchema.safeParse(raw.body).data);
    // A write Salesforce may have made is never tried again by the gate.
    throw init.method === undefined || init.method === "GET"
      ? error
      : new PortError(error.code, error.message, { retryable: false });
  }
  const result = schema.safeParse(raw.body);
  if (!result.success) {
    throw new PortError(
      "connector.unreadable",
      "Salesforce's answer did not parse."
    );
  }
  return result.data;
}

const textSchema = z.union([z.string(), z.number()]);
const amountSchema = z.number();

const text = (row: Row | undefined, key: string) => {
  const value = row?.[key];
  const said = textSchema.safeParse(value).data;
  return said === undefined || said === "" ? undefined : String(said);
};

const nested = (row: Row, key: string): Row | undefined => {
  const value = rowSchema.nullish().safeParse(row[key]).data;
  return value ?? undefined;
};

const childRows = (row: Row, key: string) =>
  childSchema.safeParse(row[key]).data?.records ?? [];

/** Salesforce writes `+0000`; RFC 3339 wants `+00:00`. */
function instantOf(value: string | undefined) {
  if (value === undefined) return undefined;
  const at = new Date(value.replace(/([+-]\d{2})(\d{2})$/u, "$1:$2"));
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

/** A date-only field (an activity's date) as the start of that day, UTC. */
function dayOf(value: string | undefined) {
  return value !== undefined && /^\d{4}-\d{2}-\d{2}$/u.test(value)
    ? `${value}T00:00:00.000Z`
    : undefined;
}

function linkOf(origin: string, kind: CrmRecordKind, id: string) {
  return `${origin}/lightning/r/${objectOf[kind]}/${encodeURIComponent(id)}/view`;
}

/** A company's domain from its website, as people say one. */
function domainOf(website: string | undefined) {
  if (website === undefined) return undefined;
  try {
    const url = new URL(
      /^https?:\/\//iu.test(website) ? website : `https://${website}`
    );
    return url.hostname.replace(/^www\./u, "") || undefined;
  } catch {
    return website;
  }
}

interface Extra {
  readonly name: string;
  readonly label: string;
}

function contactOf(row: Row, origin: string): CrmContact {
  const id = text(row, "Id") ?? "";
  const name = [text(row, "FirstName"), text(row, "LastName")]
    .filter(Boolean)
    .join(" ");
  return {
    kind: "contact",
    id,
    name: name === "" ? (text(row, "Email") ?? "(no name)") : name,
    email: text(row, "Email"),
    company: text(nested(row, "Account"), "Name"),
    title: text(row, "Title"),
    url: linkOf(origin, "contact", id),
    updatedAt: instantOf(text(row, "LastModifiedDate")),
  };
}

function companyOf(row: Row, origin: string): CrmCompany {
  const id = text(row, "Id") ?? "";
  const domain = domainOf(text(row, "Website"));
  return {
    kind: "company",
    id,
    name: text(row, "Name") ?? domain ?? "(no name)",
    domain,
    url: linkOf(origin, "company", id),
    updatedAt: instantOf(text(row, "LastModifiedDate")),
  };
}

function dealOf(
  row: Row,
  origin: string,
  extra: readonly Extra[] = []
): CrmDeal {
  const id = text(row, "Id") ?? "";
  const amount = amountSchema.safeParse(row.Amount).data;
  return {
    owner: text(nested(row, "Owner"), "Name"),
    kind: "deal",
    id,
    name: text(row, "Name") ?? "(no name)",
    // `toLabel(StageName)` answers the stage as the org labels it.
    stage: text(row, "StageName"),
    amount:
      amount === undefined
        ? undefined
        : { amount, currency: text(row, "CurrencyIsoCode") },
    closeDate: text(row, "CloseDate")?.slice(0, 10),
    open: row.IsClosed !== true,
    lastActivityAt: dayOf(text(row, "LastActivityDate")),
    url: linkOf(origin, "deal", id),
    updatedAt: instantOf(text(row, "LastModifiedDate")),
    fields: Object.fromEntries(
      extra.flatMap(({ name, label }) => {
        const value = row[name];
        if (value === true) return [[label, "Yes"]];
        if (value === false) return [[label, "No"]];
        const said = text(row, name);
        return said === undefined ? [] : [[label, said]];
      })
    ),
  };
}

function recordOf(
  kind: CrmRecordKind,
  row: Row,
  origin: string,
  extra: readonly Extra[] = []
): CrmRecord {
  if (kind === "contact") return contactOf(row, origin);
  if (kind === "company") return companyOf(row, origin);
  return dealOf(row, origin, extra);
}

/** What an activity was: an email, a call, a meeting, or a task, which a note is logged as. */
function touchKindOf(row: Row): CrmTouchKind {
  if (row.IsTask === false) return "meeting";
  const subtype = text(row, "ActivitySubtype");
  if (subtype === "Email" || subtype === "ListEmail") return "email";
  if (subtype === "Call") return "call";
  return "note";
}

function touchOf(row: Row | undefined): CrmTouch | undefined {
  if (row === undefined) return undefined;
  const at =
    dayOf(text(row, "ActivityDate")) ??
    instantOf(text(row, "LastModifiedDate"));
  if (at === undefined) return undefined;
  return {
    kind: touchKindOf(row),
    at,
    summary: (text(row, "Subject") ?? text(row, "Description") ?? "").slice(
      0,
      160
    ),
  };
}

/** A field a person could type into, of a type a change can be said in. */
function writable(field: Described) {
  return (
    field.updateable &&
    !field.calculated &&
    apiNamePattern.test(field.name) &&
    (numberTypes.has(field.type) ||
      textTypes.has(field.type) ||
      ["date", "datetime", "picklist", "boolean"].includes(field.type))
  );
}

function fieldKindOf(type: string): CrmField["kind"] {
  if (numberTypes.has(type)) return "number";
  if (type === "date" || type === "datetime") return "date";
  if (type === "picklist" || type === "boolean") return "choice";
  return "text";
}

function fieldOf(field: Described): CrmField {
  const label = field.label === "" ? field.name : field.label;
  const kind = fieldKindOf(field.type);
  const choices = field.picklistValues
    .filter((option) => option.active)
    .map((option) => option.label ?? option.value);
  return choices.length > 0
    ? { label, kind, choices: choices.slice(0, 20) }
    : { label, kind };
}

const squashed = (said: string) =>
  said.toLowerCase().replaceAll(/[\s_-]+/gu, "");

/** A number as people write one: "40", "1,20,000", "$48,000", "48k". */
function numberOf(value: string) {
  const cleaned = value
    .trim()
    .replaceAll(/[,\s]/gu, "")
    .replace(/^[^\d.-]{1,3}/u, "");
  const match = /^(-?\d+(?:\.\d+)?)(k?)$/iu.exec(cleaned);
  if (!match?.[1]) return undefined;
  const parsed = Number(match[1]);
  return match[2] === "" ? parsed : parsed * 1000;
}

function dateOf(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(value.trim());
  if (!match) return undefined;
  const at = new Date(`${match[0]}T00:00:00.000Z`);
  return Number.isNaN(at.getTime()) ? undefined : match[0];
}

/** A value said in words, as Salesforce takes this field's type, or nothing if it cannot be. */
function valueFor(
  field: Described,
  said: string
): string | number | boolean | undefined {
  if (numberTypes.has(field.type)) return numberOf(said);
  if (field.type === "date") return dateOf(said);
  if (field.type === "datetime") {
    const day = dateOf(said);
    return day === undefined ? undefined : `${day}T00:00:00.000Z`;
  }
  if (field.type === "picklist") {
    const wanted = squashed(said);
    return field.picklistValues.find(
      (option) =>
        option.active &&
        (squashed(option.label ?? "") === wanted ||
          squashed(option.value) === wanted)
    )?.value;
  }
  if (field.type === "boolean") {
    const wanted = squashed(said);
    if (["yes", "true", "on", "checked"].includes(wanted)) return true;
    if (["no", "false", "off", "unchecked"].includes(wanted)) return false;
    return undefined;
  }
  return said.trim() || undefined;
}

/** A date as SOQL takes one unquoted. */
function soqlDate(value: string) {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) {
    throw new PortError("crm.bad_date", "That is not a date.");
  }
  return at.toISOString().slice(0, 10);
}

function soqlDateTime(value: string) {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) {
    throw new PortError("crm.bad_date", "That is not a date.");
  }
  return at.toISOString().replace(/\.\d{3}Z$/u, "Z");
}

/** A day said YYYY-MM-DD, checked, as SOQL takes one unquoted. */
function soqlDay(value: string) {
  if (!dayPattern.test(value) || Number.isNaN(Date.parse(value))) {
    throw new PortError("crm.bad_date", "That is not a date.");
  }
  return value;
}

/** A lead as the port says one. */
function leadOf(row: Row, origin: string): CrmLead {
  const id = text(row, "Id") ?? "";
  const name = [text(row, "FirstName"), text(row, "LastName")]
    .filter(Boolean)
    .join(" ");
  return {
    id,
    name: name === "" ? (text(row, "Email") ?? "(no name)") : name,
    company: text(row, "Company"),
    email: text(row, "Email"),
    title: text(row, "Title"),
    status: text(row, "Status"),
    source: text(row, "LeadSource"),
    owner: text(nested(row, "Owner"), "Name"),
    createdAt: instantOf(text(row, "CreatedDate")),
    url: `${origin}/lightning/r/Lead/${encodeURIComponent(id)}/view`,
  };
}

/**
 * A deal filter as SOQL conditions, every value one this code formatted or a stage the org's own
 * describe named (DCRM1).
 */
function dealConditions(
  filter: CrmDealFilter,
  stageValues: readonly string[] | undefined
) {
  const where: string[] = [];
  if (filter.status === "open") where.push("IsClosed = false");
  if (filter.status === "won") where.push("IsWon = true");
  if (filter.status === "lost") where.push("IsClosed = true", "IsWon = false");
  if (stageValues !== undefined) {
    where.push(`StageName IN (${stageValues.map(soqlQuoted).join(", ")})`);
  }
  if (filter.closeFrom !== undefined) {
    where.push(`CloseDate >= ${soqlDay(filter.closeFrom)}`);
  }
  if (filter.closeTo !== undefined) {
    where.push(`CloseDate <= ${soqlDay(filter.closeTo)}`);
  }
  if (filter.minAmount !== undefined) {
    if (!Number.isFinite(filter.minAmount)) {
      throw new PortError("crm.bad_amount", "That is not an amount.");
    }
    where.push(`Amount >= ${String(filter.minAmount)}`);
  }
  if (filter.quietSince !== undefined) {
    const cutoff = soqlDate(filter.quietSince);
    where.push(`(LastActivityDate = null OR LastActivityDate < ${cutoff})`);
  }
  if (filter.changedSince !== undefined) {
    where.push(`LastModifiedDate > ${soqlDateTime(filter.changedSince)}`);
  }
  return where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`;
}

/** A note's subject: its first line, cut to a length a list shows. */
function subjectOf(body: string) {
  const line = body.trim().split(/\r?\n/u)[0]?.trim() ?? "";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/**
 * The Tasks a note or a task on these records becomes: Salesforce gives a Task one person
 * (`WhoId`) and one record (`WhatId`), so one person and several records, or several people and
 * one record, give a Task per pair, and several of each give a Task per record (decision B2SF5).
 */
function pairsOf(on: readonly CrmRecordRef[]) {
  if (on.length === 0) {
    throw new PortError("connector.not_found", "No record was named.");
  }
  const whos = on
    .filter((ref) => ref.kind === "contact")
    .map((ref) => checkedRef(ref));
  const whats = on
    .filter((ref) => ref.kind !== "contact")
    .map((ref) => checkedRef(ref));
  const [who] = whos;
  const [what] = whats;
  if (whos.length <= 1) {
    return whats.length === 0
      ? [{ who, what: undefined }]
      : whats.map((one) => ({ who, what: one }));
  }
  if (whats.length <= 1) return whos.map((one) => ({ who: one, what }));
  return [
    ...whos.map((one) => ({ who: one, what: undefined })),
    ...whats.map((one) => ({ who: undefined, what: one })),
  ];
}

export function createSalesforceCrmPort(deps: AdapterDeps): CrmPort {
  const query = (org: Org, soql: string, ctl: Ctl) =>
    call(deps, org, `/query?q=${encodeURIComponent(soql)}`, ctl, querySchema);

  const describe = async (org: Org, kind: CrmRecordKind, ctl: Ctl) =>
    (
      await call(
        deps,
        org,
        `/sobjects/${objectOf[kind]}/describe`,
        ctl,
        describeSchema
      )
    ).fields;

  /** The custom fields a read shows and a change can name, by the org's own describe. */
  const customOf = (fields: readonly Described[]) =>
    fields
      .filter((field) => field.custom && writable(field))
      .slice(0, mostCustomFields);

  const byIds = async (
    org: Org,
    kind: CrmRecordKind,
    ids: readonly string[],
    ctl: Ctl,
    extra: readonly Extra[] = []
  ) => {
    const checked = [
      ...new Set(ids.flatMap((id) => idOf(kind, id) ?? [])),
    ].slice(0, 100);
    if (checked.length === 0) return [];
    const fields = [...fieldsOf[kind], ...extra.map(({ name }) => name)];
    const answer = await query(
      org,
      `SELECT ${fields.join(", ")} FROM ${objectOf[kind]} WHERE Id IN (${checked.map(soqlQuoted).join(", ")}) ORDER BY LastModifiedDate DESC LIMIT ${String(checked.length)}`,
      ctl
    );
    return answer.records.map((row) => recordOf(kind, row, org.origin, extra));
  };

  const statusesOf = async (org: Org, ctl: Ctl) => {
    const answer = await call(
      deps,
      org,
      `/query?q=${encodeURIComponent("SELECT ApiName, IsClosed, IsDefault FROM TaskStatus ORDER BY SortOrder ASC")}`,
      ctl,
      statusSchema
    );
    const closed = answer.records.find((status) => status.IsClosed)?.ApiName;
    const open =
      answer.records.find((status) => status.IsDefault && !status.IsClosed)
        ?.ApiName ?? answer.records.find((status) => !status.IsClosed)?.ApiName;
    if (closed === undefined || open === undefined) {
      throw new PortError(
        "connector.unreadable",
        "Salesforce named no task status to use."
      );
    }
    return { closed, open };
  };

  /** Tasks made all at once or not at all, so a yes never leaves half of them. */
  const createTasks = async (
    org: Org,
    on: readonly CrmRecordRef[],
    fields: JsonObject,
    ctl: Ctl
  ) => {
    const records = pairsOf(on).map(({ who, what }) => {
      const record: JsonObject = Object.assign(
        { attributes: { type: "Task" } },
        fields
      );
      if (who !== undefined) record.WhoId = who;
      if (what !== undefined) record.WhatId = what;
      return record;
    });
    const made = await call(
      deps,
      org,
      "/composite/sobjects",
      ctl,
      compositeSchema,
      { method: "POST", body: { allOrNone: true, records } }
    );
    const [first] = made;
    if (
      first?.id === undefined ||
      first.id === null ||
      made.length !== records.length ||
      made.some((one) => !one.success)
    ) {
      throw new PortError(
        "crm.refused",
        "Salesforce refused the task, so nothing was written.",
        { retryable: false }
      );
    }
    return { id: first.id };
  };

  const dealFields = fieldsOf.deal.join(", ");

  return {
    async find({ access, text: said, kinds, maxResults }, ctl) {
      const org = orgOf(access);
      const trimmed = said.trim();
      const exactEmail = emailPattern.test(trimmed);
      // An exact email is matched by SOQL; everything else by Salesforce's own search.
      const searched = exactEmail
        ? kinds.filter((kind) => kind !== "contact")
        : kinds;
      const term = trimmed
        .replaceAll(/[?&|!{}[\]()^~*:\\"'+-]/gu, " ")
        .replaceAll(/\s+/gu, " ")
        .trim();
      const [byEmail, hits] = await Promise.all([
        exactEmail && kinds.includes("contact")
          ? query(
              org,
              `SELECT ${fieldsOf.contact.join(", ")} FROM Contact WHERE Email = ${soqlQuoted(trimmed)} ORDER BY LastModifiedDate DESC LIMIT ${String(maxResults)}`,
              ctl
            ).then((answer) =>
              answer.records.map((row) => contactOf(row, org.origin))
            )
          : Promise.resolve([]),
        searched.length > 0 && term.length >= 2
          ? call(deps, org, "/parameterizedSearch", ctl, searchSchema, {
              method: "POST",
              body: {
                q: term,
                fields: ["Id"],
                sobjects: searched.map((kind) => ({
                  name: objectOf[kind],
                  limit: maxResults,
                })),
                in: "ALL",
                overallLimit: maxResults * searched.length,
              },
            }).then((answer) => answer.searchRecords)
          : Promise.resolve([]),
      ]);
      const found = await Promise.all(
        searched.map((kind) =>
          byIds(
            org,
            kind,
            hits
              .filter((hit) => hit.attributes.type === objectOf[kind])
              .map((hit) => hit.Id),
            ctl
          )
        )
      );
      const byKind = new Map<CrmRecordKind, readonly CrmRecord[]>(
        searched.map((kind, at) => [kind, found[at] ?? []])
      );
      if (exactEmail) byKind.set("contact", byEmail);
      return kinds.flatMap((kind) =>
        (byKind.get(kind) ?? []).slice(0, maxResults)
      );
    },
    async read({ access, record, maxNotes, maxActivities = 0 }, ctl) {
      const org = orgOf(access);
      const id = checkedRef(record);
      const described = await describe(org, record.kind, ctl);
      const custom = customOf(described);
      const extra = [
        ...(record.kind === "deal" &&
        described.some((field) => field.name === "CurrencyIsoCode")
          ? [{ name: "CurrencyIsoCode", label: "Currency" }]
          : []),
        ...custom.map((field) => ({
          name: field.name,
          label: field.label === "" ? field.name : field.label,
        })),
      ];
      const fields = [
        ...fieldsOf[record.kind],
        ...extra.map(({ name }) => name),
        ...linksOf[record.kind],
        history(Math.min(Math.max(20, maxActivities), mostActivities)),
        openActivities,
      ];
      const answer = await query(
        org,
        `SELECT ${fields.join(", ")} FROM ${objectOf[record.kind]} WHERE Id = ${soqlQuoted(id)} LIMIT 1`,
        ctl
      );
      const [row] = answer.records;
      if (row === undefined) {
        throw new PortError("connector.not_found", "Nothing by that id.");
      }
      const accountId = text(row, "AccountId");
      const wanted: Readonly<Record<CrmRecordKind, readonly string[]>> =
        record.kind === "deal"
          ? {
              contact: childRows(row, "OpportunityContactRoles").flatMap(
                (role) => text(role, "ContactId") ?? []
              ),
              company: accountId === undefined ? [] : [accountId],
              deal: [],
            }
          : record.kind === "contact"
            ? {
                contact: [],
                company: accountId === undefined ? [] : [accountId],
                deal: childRows(row, "OpportunityContactRoles").flatMap(
                  (role) => text(role, "OpportunityId") ?? []
                ),
              }
            : {
                contact: childRows(row, "Contacts").flatMap(
                  (one) => text(one, "Id") ?? []
                ),
                company: [],
                deal: childRows(row, "Opportunities").flatMap(
                  (one) => text(one, "Id") ?? []
                ),
              };
      const related = (
        await Promise.all(
          (["company", "contact", "deal"] as const).map((kind) =>
            byIds(org, kind, wanted[kind].slice(0, mostRelated), ctl)
          )
        )
      ).flat();
      const histories = childRows(row, "ActivityHistories");
      const notes: CrmNote[] = histories
        .filter((one) => touchKindOf(one) === "note")
        .flatMap((one) => {
          const at =
            dayOf(text(one, "ActivityDate")) ??
            instantOf(text(one, "LastModifiedDate"));
          return at === undefined
            ? []
            : [
                {
                  id: text(one, "Id") ?? "",
                  at,
                  body: text(one, "Description") ?? text(one, "Subject") ?? "",
                },
              ];
        });
      const openTasks: CrmTask[] = childRows(row, "OpenActivities")
        .filter((one) => one.IsTask !== false)
        .map((one) => ({
          id: text(one, "Id") ?? "",
          subject: text(one, "Subject") ?? "",
          dueAt: dayOf(text(one, "ActivityDate")),
        }));
      return {
        record: recordOf(record.kind, row, org.origin, extra),
        related,
        notes: notes.slice(0, maxNotes),
        openTasks,
        lastTouch: touchOf(histories[0]),
        writableFields: custom.map(fieldOf),
        timeline:
          maxActivities > 0
            ? histories
                .flatMap((one) => touchOf(one) ?? [])
                .slice(0, maxActivities)
            : undefined,
      };
    },
    async listDeals({ access, filter, maxResults }, ctl) {
      const org = orgOf(access);
      const described = await describe(org, "deal", ctl);
      const picklist =
        described
          .find((field) => field.name === "StageName")
          ?.picklistValues.filter((option) => option.active) ?? [];
      const wanted = new Set(filter.stages.map(squashed));
      const stageValues =
        filter.stages.length === 0
          ? undefined
          : picklist
              .filter(
                (option) =>
                  wanted.has(squashed(option.label ?? "")) ||
                  wanted.has(squashed(option.value))
              )
              .map((option) => option.value);
      const stages = picklist.map((option) => option.label ?? option.value);
      // A stage the org does not have matches no deal: said as none, never as every deal.
      if (stageValues?.length === 0) {
        return { deals: [], total: 0, stages };
      }
      const currency = described.some(
        (field) => field.name === "CurrencyIsoCode"
      )
        ? ", CurrencyIsoCode"
        : "";
      const scope = filter.mine ? " USING SCOPE mine" : "";
      const where = dealConditions(filter, stageValues);
      const order =
        filter.quietSince !== undefined
          ? "LastActivityDate ASC NULLS FIRST, LastModifiedDate ASC"
          : filter.changedSince !== undefined
            ? "LastModifiedDate DESC"
            : "CloseDate ASC NULLS LAST";
      const [listed, counted] = await Promise.all([
        query(
          org,
          `SELECT ${dealFields}${currency} FROM Opportunity${scope}${where} ORDER BY ${order} LIMIT ${String(Math.min(maxResults, mostRows))}`,
          ctl
        ),
        query(org, `SELECT COUNT() FROM Opportunity${scope}${where}`, ctl),
      ]);
      return {
        deals: listed.records.map((row) => dealOf(row, org.origin)),
        total: counted.totalSize,
        stages,
      };
    },
    async dueTasks({ access, dueBy, maxResults }, ctl) {
      const org = orgOf(access);
      const where = `WHERE IsClosed = false AND ActivityDate <= ${soqlDate(dueBy)}`;
      const [listed, counted] = await Promise.all([
        query(
          org,
          `SELECT Id, Subject, ActivityDate, WhoId, WhatId FROM Task USING SCOPE mine ${where} ORDER BY ActivityDate ASC, LastModifiedDate DESC LIMIT ${String(Math.min(maxResults, mostRows))}`,
          ctl
        ),
        query(org, `SELECT COUNT() FROM Task USING SCOPE mine ${where}`, ctl),
      ]);
      // What each task is on, by its id's own prefix: an opportunity or an account, else a contact.
      const ids = listed.records.flatMap((row) =>
        [text(row, "WhatId"), text(row, "WhoId")].filter(
          (id): id is string => id !== undefined
        )
      );
      const named = (
        await Promise.all(
          (["deal", "company", "contact"] as const).map((kind) =>
            byIds(
              org,
              kind,
              ids.filter((id) => idOf(kind, id) !== undefined),
              ctl
            )
          )
        )
      ).flat();
      const byId = new Map(named.map((one) => [one.id, one]));
      const tasks: CrmDueTask[] = listed.records.map((row) => {
        const on =
          byId.get(text(row, "WhatId") ?? "") ??
          byId.get(text(row, "WhoId") ?? "");
        return {
          id: text(row, "Id") ?? "",
          subject: text(row, "Subject") ?? "",
          dueAt: dayOf(text(row, "ActivityDate")),
          on:
            on === undefined
              ? undefined
              : { kind: on.kind, id: on.id, name: on.name },
        };
      });
      return { tasks, total: counted.totalSize };
    },
    async leads({ access, mine, createdSince, maxResults }, ctl) {
      const org = orgOf(access);
      const scope = mine ? " USING SCOPE mine" : "";
      const where = ` WHERE IsConverted = false${
        createdSince === undefined
          ? ""
          : ` AND CreatedDate > ${soqlDateTime(createdSince)}`
      }`;
      const [listed, counted] = await Promise.all([
        query(
          org,
          `SELECT ${leadFields} FROM Lead${scope}${where} ORDER BY CreatedDate DESC LIMIT ${String(Math.min(maxResults, mostRows))}`,
          ctl
        ),
        query(org, `SELECT COUNT() FROM Lead${scope}${where}`, ctl),
      ]);
      return {
        leads: listed.records.map((row) => leadOf(row, org.origin)),
        total: counted.totalSize,
      };
    },
    async quietDeals({ access, quietSince, maxResults }, ctl) {
      const org = orgOf(access);
      const cutoff = soqlDate(quietSince);
      const [quiet, all] = await Promise.all([
        query(
          org,
          `SELECT ${dealFields}, ${history(1)} FROM Opportunity WHERE IsClosed = false AND (LastActivityDate = null OR LastActivityDate < ${cutoff}) ORDER BY LastActivityDate ASC NULLS FIRST, LastModifiedDate ASC LIMIT ${String(maxResults)}`,
          ctl
        ),
        query(
          org,
          "SELECT COUNT() FROM Opportunity WHERE IsClosed = false",
          ctl
        ),
      ]);
      return {
        // Never touched first, then the oldest touch (B2SF6).
        deals: quiet.records.map((row) =>
          Object.assign({}, dealOf(row, org.origin), {
            lastTouch: touchOf(childRows(row, "ActivityHistories")[0]),
          })
        ),
        openDeals: all.totalSize,
      };
    },
    async changedDeals({ access, since, maxResults }, ctl) {
      const org = orgOf(access);
      const answer = await query(
        org,
        `SELECT ${dealFields} FROM Opportunity WHERE IsClosed = false AND LastModifiedDate > ${soqlDateTime(since)} ORDER BY LastModifiedDate DESC LIMIT ${String(maxResults)}`,
        ctl
      );
      return answer.records.map((row) => dealOf(row, org.origin));
    },
    async update({ access, record, changes }, ctl) {
      const org = orgOf(access);
      const id = checkedRef(record);
      const described = await describe(org, record.kind, ctl);
      const fields: JsonObject = {};
      const applied: string[] = [];
      const refused: CrmRefusedChange[] = [];
      for (const change of changes) {
        const said = squashed(change.field);
        const common = commonFields[record.kind][said];
        const field =
          (common === undefined
            ? undefined
            : described.find((one) => one.name === common)) ??
          described.find(
            (one) => squashed(one.label) === said || squashed(one.name) === said
          );
        if (field === undefined) {
          refused.push({ field: change.field, reason: "no_such_field" });
          continue;
        }
        if (!writable(field)) {
          refused.push({ field: change.field, reason: "read_only" });
          continue;
        }
        const value = valueFor(field, change.value);
        if (value === undefined) {
          refused.push({ field: change.field, reason: "bad_value" });
          continue;
        }
        fields[field.name] = value;
        applied.push(change.field);
      }
      if (Object.keys(fields).length > 0) {
        const raw = await send(
          deps,
          org,
          `/sobjects/${objectOf[record.kind]}/${encodeURIComponent(id)}`,
          ctl,
          { method: "PATCH", body: fields }
        );
        if (raw.status < 200 || raw.status >= 300) {
          const error = errorOf(
            raw.status,
            errorListSchema.safeParse(raw.body).data
          );
          throw new PortError(error.code, error.message, { retryable: false });
        }
      }
      const extra = customOf(described).map((field) => ({
        name: field.name,
        label: field.label === "" ? field.name : field.label,
      }));
      const [after] = await byIds(org, record.kind, [id], ctl, extra);
      if (after === undefined) {
        throw new PortError("connector.not_found", "Nothing by that id.");
      }
      return { record: after, applied, refused };
    },
    async logNote({ access, on, body, at }, ctl) {
      const org = orgOf(access);
      pairsOf(on);
      const { closed } = await statusesOf(org, ctl);
      // A note is a closed Task in the exact words, dated the day it is logged.
      return createTasks(
        org,
        on,
        {
          Subject: subjectOf(body),
          Description: body,
          ActivityDate: at.slice(0, 10),
          Status: closed,
        },
        ctl
      );
    },
    async addTask({ access, on, subject, body, dueAt }, ctl) {
      const org = orgOf(access);
      pairsOf(on);
      const { open } = await statusesOf(org, ctl);
      const fields: JsonObject = {
        Subject: subject.slice(0, 255),
        ActivityDate: dueAt.slice(0, 10),
        Status: open,
      };
      if (body !== undefined) fields.Description = body;
      return createTasks(org, on, fields, ctl);
    },
    async createContact({ access, contact }, ctl) {
      const org = orgOf(access);
      const trimmedEmail = contact.email?.trim();
      const email = trimmedEmail === "" ? undefined : trimmedEmail;
      const readBack = async (id: string, existed: boolean) => {
        const [made] = await byIds(org, "contact", [id], ctl);
        if (made?.kind !== "contact") {
          throw new PortError("connector.not_found", "Nothing by that id.");
        }
        return { contact: made, existed };
      };
      // One the org already holds by that email is the answer, and nothing is made.
      if (email !== undefined) {
        const held = await query(
          org,
          `SELECT Id FROM Contact WHERE Email = ${soqlQuoted(email)} ORDER BY LastModifiedDate DESC LIMIT 1`,
          ctl
        );
        const id = text(held.records[0], "Id");
        if (id !== undefined && idOf("contact", id) !== undefined) {
          return readBack(id, true);
        }
      }
      // Salesforce needs a last name: with none given, the whole name goes there (B2SF7).
      const fields: JsonObject = contact.lastName
        ? { FirstName: contact.firstName, LastName: contact.lastName }
        : { LastName: contact.firstName };
      if (email !== undefined) fields.Email = email;
      if (contact.title) fields.Title = contact.title;
      // The company only by an account of exactly that name, and only when there is just one.
      if (contact.company) {
        const accounts = await query(
          org,
          `SELECT Id FROM Account WHERE Name = ${soqlQuoted(contact.company)} LIMIT 2`,
          ctl
        );
        const only =
          accounts.records.length === 1
            ? text(accounts.records[0], "Id")
            : undefined;
        if (only !== undefined && idOf("company", only) !== undefined) {
          fields.AccountId = only;
        }
      }
      const raw = await send(deps, org, "/sobjects/Contact", ctl, {
        method: "POST",
        body: fields,
      });
      if (raw.status >= 200 && raw.status < 300) {
        const made = createdSchema.safeParse(raw.body);
        if (!made.success || idOf("contact", made.data.id) === undefined) {
          throw new PortError(
            "connector.unreadable",
            "Salesforce's answer did not parse."
          );
        }
        return readBack(made.data.id, false);
      }
      // An org's duplicate rule answers with the contact it already holds.
      const said = errorListSchema.safeParse(raw.body).data?.[0];
      if (said?.errorCode === "DUPLICATES_DETECTED") {
        const twin = said.duplicateResult?.matchResults
          .flatMap((result) => result.matchRecords)
          .map((match) => match.record)
          .find(
            (one) =>
              (one.attributes?.type ?? "Contact") === "Contact" &&
              one.Id !== undefined &&
              idOf("contact", one.Id) !== undefined
          )?.Id;
        if (twin !== undefined) return readBack(twin, true);
      }
      const error = errorOf(
        raw.status,
        errorListSchema.safeParse(raw.body).data
      );
      throw new PortError(error.code, error.message, { retryable: false });
    },
  };
}
