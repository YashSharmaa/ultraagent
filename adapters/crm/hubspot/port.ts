/**
 * HubSpot's CRM over REST, read from its reference (retrieved 2026-11-09): objects v3 for
 * contacts, companies, deals, notes and tasks (`search`, `batch/read`, a single read with its
 * associations, `PATCH` and create), associations v4 (one record's, and `batch/read` for many),
 * the properties and pipelines APIs to say a field and a stage as HubSpot labels them, and
 * account info for a record's own link. Each call carries the person's own access token and
 * nothing that names them. Nothing read is kept here.
 *
 * HubSpot dedupes nothing a call creates, so a note, a task or a contact is never sent twice by
 * this adapter: only a 429, which HubSpot answers before it does anything, is waited out and
 * tried again, paced by its `Retry-After`. Every HubSpot name (a property, an object type id, an
 * association type id) lives here and nowhere else.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { answerCapOf, readAllText } from "@core/ports/read-body";
import type { JsonObject } from "@core/control-plane/types";
import type { ConnectorAccess } from "@core/ports/connector";
import { crmTouchKinds } from "@core/ports/crm";
import type {
  CrmCompany,
  CrmContact,
  CrmDeal,
  CrmDealFilter,
  CrmDueTask,
  CrmField,
  CrmFieldChange,
  CrmPort,
  CrmRecord,
  CrmRecordKind,
  CrmRecordRef,
  CrmRefusedChange,
  CrmTouch,
  CrmTouchKind,
} from "@core/ports/crm";

const apiRoot = "https://api.hubapi.com";
const callLimitMs = 10_000;
/** A 429 is waited out at most this many times, and never past the call's own limit. */
const rateRetries = 2;
const longestWaitMs = 4000;

const objectOf: Readonly<Record<CrmRecordKind, string>> = {
  contact: "contacts",
  company: "companies",
  deal: "deals",
};

/** HubSpot's object type ids, which a record's own link names. */
const objectTypeIdOf: Readonly<Record<CrmRecordKind, string>> = {
  contact: "0-1",
  company: "0-2",
  deal: "0-3",
};

/** HubSpot's own association types from a note and a task to each kind of record. */
const noteAssociation: Readonly<Record<CrmRecordKind, number>> = {
  contact: 202,
  company: 190,
  deal: 214,
};
const taskAssociation: Readonly<Record<CrmRecordKind, number>> = {
  contact: 204,
  company: 192,
  deal: 216,
};

const contactProperties: readonly string[] = [
  "firstname",
  "lastname",
  "email",
  "company",
  "jobtitle",
  "hs_lastmodifieddate",
];
const companyProperties: readonly string[] = [
  "name",
  "domain",
  "hs_lastmodifieddate",
];
const dealProperties: readonly string[] = [
  "dealname",
  "amount",
  "deal_currency_code",
  "dealstage",
  "pipeline",
  "closedate",
  "hs_is_closed",
  "notes_last_updated",
  "hs_lastmodifieddate",
  "hubspot_owner_id",
];

/** A search answers 200 at most a page (HubSpot's search reference, retrieved 2026-11-21). */
const searchPage = 200;
/** HubSpot takes six filters in one group; a list asking more is refused before any call. */
const mostFilters = 6;
/** The owners read for names, in one page as HubSpot's owners API pages them. */
const ownersPage = 500;
/** How many of each kind of engagement linked to one record a timeline reads. */
const timelineLinks = 100;

const propertiesOf: Readonly<Record<CrmRecordKind, readonly string[]>> = {
  contact: contactProperties,
  company: companyProperties,
  deal: dealProperties,
};

/** What each kind of engagement is called, and which of its fields says when and what. */
const engagements: Readonly<
  Record<
    CrmTouchKind,
    { readonly object: string; readonly at: string; readonly what: string }
  >
> = {
  note: { object: "notes", at: "hs_timestamp", what: "hs_note_body" },
  email: { object: "emails", at: "hs_timestamp", what: "hs_email_subject" },
  call: { object: "calls", at: "hs_timestamp", what: "hs_call_title" },
  meeting: {
    object: "meetings",
    at: "hs_timestamp",
    what: "hs_meeting_title",
  },
  task: { object: "tasks", at: "hs_timestamp", what: "hs_task_subject" },
};

const propertyBag = z.record(z.string(), z.string().nullish()).default({});

const objectSchema = z.looseObject({
  id: z.string(),
  properties: propertyBag,
  updatedAt: z.string().optional(),
  associations: z
    .record(
      z.string(),
      z.looseObject({
        results: z.array(z.looseObject({ id: z.coerce.string() })).default([]),
      })
    )
    .optional(),
});

type HubObject = z.infer<typeof objectSchema>;

const searchSchema = z.looseObject({
  total: z.number().default(0),
  results: z.array(objectSchema).default([]),
  paging: z
    .looseObject({
      next: z.looseObject({ after: z.coerce.string() }).optional(),
    })
    .optional(),
});

const ownerListSchema = z.looseObject({
  results: z
    .array(
      z.looseObject({
        id: z.coerce.string(),
        email: z.string().nullish(),
        firstName: z.string().nullish(),
        lastName: z.string().nullish(),
      })
    )
    .default([]),
});

const batchSchema = z.looseObject({
  results: z.array(objectSchema).default([]),
});

const associationListSchema = z.looseObject({
  results: z
    .array(z.looseObject({ toObjectId: z.coerce.string() }))
    .default([]),
});

const associationBatchSchema = z.looseObject({
  results: z
    .array(
      z.looseObject({
        from: z.looseObject({ id: z.coerce.string() }),
        to: z
          .array(z.looseObject({ toObjectId: z.coerce.string() }))
          .default([]),
      })
    )
    .default([]),
});

const pipelinesSchema = z.looseObject({
  results: z
    .array(
      z.looseObject({
        id: z.string(),
        label: z.string().default(""),
        stages: z
          .array(
            z.looseObject({
              id: z.string(),
              label: z.string().default(""),
            })
          )
          .default([]),
      })
    )
    .default([]),
});

const propertyListSchema = z.looseObject({
  results: z
    .array(
      z.looseObject({
        name: z.string(),
        label: z.string().default(""),
        type: z.string().default("string"),
        hidden: z.boolean().optional(),
        calculated: z.boolean().optional(),
        hubspotDefined: z.boolean().optional(),
        modificationMetadata: z
          .looseObject({ readOnlyValue: z.boolean().optional() })
          .optional(),
        options: z
          .array(z.looseObject({ label: z.string(), value: z.string() }))
          .default([]),
      })
    )
    .default([]),
});

type HubProperty = z.infer<typeof propertyListSchema>["results"][number];

const accountSchema = z.looseObject({
  portalId: z.coerce.number().optional(),
  uiDomain: z.string().optional(),
});

const createdSchema = z.looseObject({ id: z.coerce.string() });

const conflictSchema = z.looseObject({ message: z.string().optional() });

/**
 * HubSpot's answer past what one read takes (RLY9, RLY53): the call fails, and nothing of it
 * is kept.
 */
const tooLargeAnswer = {
  code: "connector.too_large",
  message: "HubSpot's answer was more than one read takes.",
} as const;

/** What a status means to the caller, in closed codes. A 401 is worth one refresh. */
function errorOf(status: number) {
  if (status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  if (status === 403) {
    return new PortError(
      "connector.forbidden",
      "The account has not allowed this."
    );
  }
  if (status === 404) {
    return new PortError("connector.not_found", "Nothing by that id.");
  }
  if (status === 409) {
    return new PortError("connector.conflict", "That record exists.");
  }
  return new PortError(
    "connector.status",
    `HubSpot answered ${String(status)}.`,
    { retryable: status === 429 || status >= 500 }
  );
}

function waitFor(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new PortError("connector.unreachable", "Stopped."));
      },
      { once: true }
    );
  });
}

/** How long HubSpot asked us to wait, in ms, held to what a call may spend waiting. */
function retryAfterMs(response: Response) {
  const seconds = Number(response.headers.get("retry-after"));
  const ms = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 500;
  return Math.min(ms, longestWaitMs);
}

interface Raw {
  readonly status: number;
  readonly body: unknown;
}

/** What every call carries: their own token, and a type where there is a body. */
function headersFor(access: ConnectorAccess, withBody: boolean) {
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${access.accessToken}`,
  });
  if (withBody) headers.set("content-type", "application/json");
  return headers;
}

/** One call, with a 429 waited out. Anything else that is not a success is the caller's. */
async function send(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  init: { readonly method?: string; readonly body?: JsonObject } = {}
): Promise<Raw> {
  const signal = AbortSignal.any([
    ctl.signal,
    AbortSignal.timeout(callLimitMs),
  ]);
  /* oxlint-disable eslint/no-await-in-loop -- A 429 is waited out before the same call goes again. */
  for (let attempt = 0; ; attempt += 1) {
    const response = await deps
      .fetch(`${apiRoot}${path}`, {
        method: init.method ?? "GET",
        headers: headersFor(access, init.body !== undefined),
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal,
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "connector.unreachable",
          "HubSpot did not answer.",
          {
            cause,
            retryable: (init.method ?? "GET") === "GET",
          }
        );
      });
    if (response.status === 429 && attempt < rateRetries) {
      const wait = retryAfterMs(response);
      await response.body?.cancel();
      await waitFor(wait, signal);
      // A retry, counted where it is made (GRL5): the span's `retry_count` is retries.
      ctl.noteRetry?.("rate");
      continue;
    }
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
  /* oxlint-enable eslint/no-await-in-loop */
}

async function call<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  init: { readonly method?: string; readonly body?: JsonObject } = {}
): Promise<T> {
  const raw = await send(deps, access, path, ctl, init);
  if (raw.status < 200 || raw.status >= 300) throw errorOf(raw.status);
  const result = schema.safeParse(raw.body);
  if (!result.success) {
    throw new PortError(
      "connector.unreadable",
      "HubSpot's answer did not parse."
    );
  }
  return result.data;
}

const prop = (object: HubObject, name: string) => {
  const value = object.properties[name];
  return value === null || value === undefined || value === ""
    ? undefined
    : value;
};

/** HubSpot keeps a time as RFC 3339 or as epoch ms, depending on the field and its age. */
function instantOf(value: string | undefined) {
  if (value === undefined) return undefined;
  const at = /^\d{10,}$/u.test(value)
    ? new Date(Number(value))
    : new Date(value);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

/** A note's body is HubSpot's rich text: its words, with the markup taken out. */
function plainOf(html: string | undefined) {
  return (html ?? "")
    .replaceAll(/<br\s*\/?>/giu, "\n")
    .replaceAll(/<\/(?:p|div|li)>/giu, "\n")
    .replaceAll(/<[^>]+>/gu, "")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
}

/** The exact words, as HubSpot's rich text shows them: nothing in them is markup. */
function richTextOf(words: string) {
  return words
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .split(/\n{2,}/u)
    .map((paragraph) => `<p>${paragraph.replaceAll("\n", "<br>")}</p>`)
    .join("");
}

interface Account {
  readonly portalId: number;
  readonly uiDomain: string;
}

function linkOf(account: Account | undefined, kind: CrmRecordKind, id: string) {
  if (!account) return undefined;
  return `https://${account.uiDomain}/contacts/${String(account.portalId)}/record/${objectTypeIdOf[kind]}/${encodeURIComponent(id)}`;
}

type StageNames = ReadonlyMap<string, string>;

function contactOf(object: HubObject, account?: Account): CrmContact {
  const name = [prop(object, "firstname"), prop(object, "lastname")]
    .filter(Boolean)
    .join(" ");
  return {
    kind: "contact",
    id: object.id,
    name: name === "" ? (prop(object, "email") ?? "(no name)") : name,
    email: prop(object, "email"),
    company: prop(object, "company"),
    title: prop(object, "jobtitle"),
    url: linkOf(account, "contact", object.id),
    updatedAt: instantOf(
      prop(object, "hs_lastmodifieddate") ?? object.updatedAt
    ),
  };
}

function companyOf(object: HubObject, account?: Account): CrmCompany {
  return {
    kind: "company",
    id: object.id,
    name: prop(object, "name") ?? prop(object, "domain") ?? "(no name)",
    domain: prop(object, "domain"),
    url: linkOf(account, "company", object.id),
    updatedAt: instantOf(
      prop(object, "hs_lastmodifieddate") ?? object.updatedAt
    ),
  };
}

/** Owners by their id, as HubSpot names them, for a deal's or a task's owner. */
type OwnerNames = ReadonlyMap<string, string>;

function dealOf(
  object: HubObject,
  stages: StageNames,
  account?: Account,
  extra: readonly { readonly name: string; readonly label: string }[] = [],
  owners?: OwnerNames
): CrmDeal {
  const amount = Number(prop(object, "amount"));
  const stage = prop(object, "dealstage");
  const closeDate = instantOf(prop(object, "closedate"));
  const ownerId = prop(object, "hubspot_owner_id");
  return {
    owner: ownerId === undefined ? undefined : owners?.get(ownerId),
    kind: "deal",
    id: object.id,
    name: prop(object, "dealname") ?? "(no name)",
    stage: stage === undefined ? undefined : (stages.get(stage) ?? stage),
    amount:
      prop(object, "amount") === undefined || !Number.isFinite(amount)
        ? undefined
        : { amount, currency: prop(object, "deal_currency_code") },
    closeDate: closeDate?.slice(0, 10),
    open: prop(object, "hs_is_closed") !== "true",
    lastActivityAt: instantOf(prop(object, "notes_last_updated")),
    url: linkOf(account, "deal", object.id),
    updatedAt: instantOf(
      prop(object, "hs_lastmodifieddate") ?? object.updatedAt
    ),
    fields: Object.fromEntries(
      extra.flatMap(({ name, label }) => {
        const value = prop(object, name);
        return value === undefined ? [] : [[label, value]];
      })
    ),
  };
}

function recordOf(
  kind: CrmRecordKind,
  object: HubObject,
  stages: StageNames,
  account?: Account,
  extra: readonly { readonly name: string; readonly label: string }[] = [],
  owners?: OwnerNames
): CrmRecord {
  if (kind === "contact") return contactOf(object, account);
  if (kind === "company") return companyOf(object, account);
  return dealOf(object, stages, account, extra, owners);
}

/** A search body for one page: how many, and where the last page left off. */
function pageOf(body: JsonObject, limit: number, after: string | undefined) {
  const page: JsonObject = Object.assign({}, body, { limit });
  if (after !== undefined) page.after = after;
  return page;
}

/** A day said YYYY-MM-DD as HubSpot filters a date: epoch ms, at its first or last instant, UTC. */
function dayMs(day: string, end: boolean) {
  const at = Date.parse(`${day}T${end ? "23:59:59.999" : "00:00:00.000"}Z`);
  if (Number.isNaN(at)) {
    throw new PortError("crm.bad_date", "That is not a date.");
  }
  return String(at);
}

function instantMs(value: string) {
  const at = Date.parse(value);
  if (Number.isNaN(at)) {
    throw new PortError("crm.bad_date", "That is not a date.");
  }
  return String(at);
}

type Filter = JsonObject;

/**
 * A deal filter as HubSpot's search takes it: one group of filters, or two where a quiet deal is
 * one never touched or touched before the cutoff. More than six in a group is refused (DCRM1).
 */
function dealFilterGroups(
  filter: CrmDealFilter,
  stageIds: readonly string[] | undefined,
  ownerId: string | undefined
): readonly { readonly filters: readonly Filter[] }[] {
  const shared: Filter[] = [];
  if (filter.status === "open") {
    shared.push({
      propertyName: "hs_is_closed",
      operator: "EQ",
      value: "false",
    });
  } else if (filter.status === "won") {
    shared.push({
      propertyName: "hs_is_closed_won",
      operator: "EQ",
      value: "true",
    });
  } else if (filter.status === "lost") {
    shared.push(
      { propertyName: "hs_is_closed", operator: "EQ", value: "true" },
      { propertyName: "hs_is_closed_won", operator: "EQ", value: "false" }
    );
  }
  if (ownerId !== undefined) {
    shared.push({
      propertyName: "hubspot_owner_id",
      operator: "EQ",
      value: ownerId,
    });
  }
  if (stageIds !== undefined) {
    shared.push({
      propertyName: "dealstage",
      operator: "IN",
      values: [...stageIds],
    });
  }
  if (filter.closeFrom !== undefined && filter.closeTo !== undefined) {
    shared.push({
      propertyName: "closedate",
      operator: "BETWEEN",
      value: dayMs(filter.closeFrom, false),
      highValue: dayMs(filter.closeTo, true),
    });
  } else if (filter.closeFrom !== undefined) {
    shared.push({
      propertyName: "closedate",
      operator: "GTE",
      value: dayMs(filter.closeFrom, false),
    });
  } else if (filter.closeTo !== undefined) {
    shared.push({
      propertyName: "closedate",
      operator: "LTE",
      value: dayMs(filter.closeTo, true),
    });
  }
  if (filter.minAmount !== undefined) {
    shared.push({
      propertyName: "amount",
      operator: "GTE",
      value: String(filter.minAmount),
    });
  }
  if (filter.changedSince !== undefined) {
    shared.push({
      propertyName: "hs_lastmodifieddate",
      operator: "GT",
      value: instantMs(filter.changedSince),
    });
  }
  const groups =
    filter.quietSince === undefined
      ? [{ filters: shared }]
      : [
          {
            filters: [
              ...shared,
              {
                propertyName: "notes_last_updated",
                operator: "LT",
                value: instantMs(filter.quietSince),
              },
            ],
          },
          {
            filters: [
              ...shared,
              {
                propertyName: "notes_last_updated",
                operator: "NOT_HAS_PROPERTY",
              },
            ],
          },
        ];
  if (groups.some((group) => group.filters.length > mostFilters)) {
    throw new PortError(
      "crm.too_many_filters",
      "HubSpot takes at most six conditions in one list, so nothing was read. Drop one and ask again."
    );
  }
  return groups;
}

/** What a field is, as a change can name it. Only a field a person could type into counts. */
function writable(property: HubProperty) {
  return (
    property.hidden !== true &&
    property.calculated !== true &&
    property.modificationMetadata?.readOnlyValue !== true
  );
}

function fieldKindOf(type: string): CrmField["kind"] {
  if (type === "number") return "number";
  if (type === "date" || type === "datetime") return "date";
  if (type === "enumeration" || type === "bool") return "choice";
  return "text";
}

/** The fields every CRM has, as each kind of HubSpot record calls them. */
const commonFields: Readonly<
  Record<CrmRecordKind, Readonly<Record<string, string>>>
> = {
  deal: {
    amount: "amount",
    closedate: "closedate",
    stage: "dealstage",
    name: "dealname",
  },
  contact: {
    email: "email",
    company: "company",
    title: "jobtitle",
    firstname: "firstname",
    lastname: "lastname",
  },
  company: { name: "name", domain: "domain" },
};

const squashed = (text: string) =>
  text.toLowerCase().replaceAll(/[\s_-]+/gu, "");

/** A number as people write one: "40", "1,20,000", "$48,000", "48k". */
function numberOf(value: string) {
  const cleaned = value
    .trim()
    .replaceAll(/[,\s]/gu, "")
    .replace(/^[^\d.-]{1,3}/u, "");
  const match = /^(-?\d+(?:\.\d+)?)(k?)$/iu.exec(cleaned);
  if (!match?.[1]) return undefined;
  const parsed = Number(match[1]);
  return String(match[2] === "" ? parsed : parsed * 1000);
}

function dateOf(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(value.trim());
  if (!match) return undefined;
  const at = new Date(`${match[0]}T00:00:00.000Z`);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

interface Resolved {
  readonly properties: Record<string, string>;
  readonly applied: string[];
  readonly refused: CrmRefusedChange[];
}

/** A field a change can name, as the port says it. */
function fieldOf(property: HubProperty): CrmField {
  const label = property.label === "" ? property.name : property.label;
  const kind = fieldKindOf(property.type);
  return property.options.length > 0
    ? {
        label,
        kind,
        choices: property.options.slice(0, 20).map((option) => option.label),
      }
    : { label, kind };
}

/** A task as HubSpot takes one: its subject, its words if any, when it is due, not started. */
function taskProperties(
  subject: string,
  body: string | undefined,
  dueAt: string
) {
  const properties: JsonObject = {
    hs_timestamp: dueAt,
    hs_task_subject: subject,
    hs_task_status: "NOT_STARTED",
    hs_task_type: "TODO",
  };
  if (body !== undefined) properties.hs_task_body = richTextOf(body);
  return properties;
}

/** A new contact's fields, only those given, as HubSpot names them. */
function contactPropertiesOf(contact: {
  readonly firstName: string;
  readonly lastName?: string | undefined;
  readonly email?: string | undefined;
  readonly company?: string | undefined;
  readonly title?: string | undefined;
}) {
  const properties: JsonObject = { firstname: contact.firstName };
  if (contact.lastName) properties.lastname = contact.lastName;
  if (contact.email) properties.email = contact.email;
  if (contact.company) properties.company = contact.company;
  if (contact.title) properties.jobtitle = contact.title;
  return properties;
}

/** A new engagement's links to the records it is on, by HubSpot's own association types. */
function associationsTo(
  on: readonly CrmRecordRef[],
  types: Readonly<Record<CrmRecordKind, number>>
) {
  return on.map((ref) => ({
    to: { id: ref.id },
    types: [
      {
        associationCategory: "HUBSPOT_DEFINED",
        associationTypeId: types[ref.kind],
      },
    ],
  }));
}

export function createHubspotCrmPort(deps: AdapterDeps): CrmPort {
  const stagesOf = async (access: ConnectorAccess, ctl: Ctl) => {
    const listed = await call(
      deps,
      access,
      "/crm/v3/pipelines/deals",
      ctl,
      pipelinesSchema
    );
    return new Map(
      listed.results.flatMap((pipeline) =>
        pipeline.stages.map((stage) => [stage.id, stage.label] as const)
      )
    );
  };

  const accountOf = async (access: ConnectorAccess, ctl: Ctl) => {
    const answer = await call(
      deps,
      access,
      "/account-info/v3/details",
      ctl,
      accountSchema
    ).catch(() => undefined);
    return answer?.portalId === undefined
      ? undefined
      : {
          portalId: answer.portalId,
          uiDomain: answer.uiDomain ?? "app.hubspot.com",
        };
  };

  /**
   * The account's owners by id, for the names a list shows. A link without HubSpot's owners scope
   * reads none, and a deal is then shown with no owner rather than a wrong one.
   */
  const ownersOf = async (access: ConnectorAccess, ctl: Ctl) => {
    const listed = await call(
      deps,
      access,
      `/crm/v3/owners?limit=${String(ownersPage)}`,
      ctl,
      ownerListSchema
    ).catch(() => undefined);
    if (listed === undefined) return undefined;
    return new Map(
      listed.results.map((owner) => {
        const name = [owner.firstName, owner.lastName]
          .filter(
            (part): part is string =>
              part !== null && part !== undefined && part !== ""
          )
          .join(" ");
        return [owner.id, name === "" ? (owner.email ?? owner.id) : name];
      })
    );
  };

  /** The connected person's own owner id, by the address their link named, or nothing. */
  const ownerIdOf = async (
    access: ConnectorAccess,
    me: string | undefined,
    ctl: Ctl
  ) => {
    if (me === undefined || me.trim() === "") return undefined;
    const listed = await call(
      deps,
      access,
      `/crm/v3/owners?email=${encodeURIComponent(me.trim())}&limit=1`,
      ctl,
      ownerListSchema
    ).catch(() => undefined);
    return listed?.results[0]?.id;
  };

  /** One search, its pages followed until `most` are read or HubSpot has no more. */
  const searchAll = async (
    access: ConnectorAccess,
    object: string,
    body: JsonObject,
    most: number,
    ctl: Ctl
  ) => {
    const found: HubObject[] = [];
    let total: number;
    let after: string | undefined;
    /* oxlint-disable eslint/no-await-in-loop -- Each page names the next. */
    do {
      const page = await call(
        deps,
        access,
        `/crm/v3/objects/${object}/search`,
        ctl,
        searchSchema,
        {
          method: "POST",
          body: pageOf(body, Math.min(searchPage, most - found.length), after),
        }
      );
      total = page.total;
      found.push(...page.results);
      after = page.paging?.next?.after;
    } while (after !== undefined && found.length < most);
    /* oxlint-enable eslint/no-await-in-loop */
    return { found: found.slice(0, most), total };
  };

  /** Each record's name by kind and id, for what a task is on. */
  const namesOf = async (
    access: ConnectorAccess,
    from: string,
    ids: readonly string[],
    ctl: Ctl
  ) => {
    const on = new Map<
      string,
      {
        readonly kind: CrmRecordKind;
        readonly id: string;
        readonly name: string;
      }
    >();
    if (ids.length === 0) return on;
    // Read a company, then a contact, then a deal, so the deal, the most specific, is kept.
    for (const kind of ["company", "contact", "deal"] as const) {
      /* oxlint-disable eslint/no-await-in-loop -- Three kinds, in an order that decides the winner. */
      const links = await call(
        deps,
        access,
        `/crm/v4/associations/${from}/${objectOf[kind]}/batch/read`,
        ctl,
        associationBatchSchema,
        {
          method: "POST",
          body: { inputs: ids.slice(0, 100).map((id) => ({ id })) },
        }
      );
      const firstOf = new Map(
        links.results.flatMap((link) =>
          link.to[0] === undefined
            ? []
            : [[link.from.id, link.to[0].toObjectId]]
        )
      );
      const objects = await batchRead(
        access,
        objectOf[kind],
        [...firstOf.values()],
        propertiesOf[kind],
        ctl
      );
      /* oxlint-enable eslint/no-await-in-loop */
      const named = new Map(
        objects.map((object) => [
          object.id,
          recordOf(kind, object, new Map()).name,
        ])
      );
      for (const [task, id] of firstOf) {
        const name = named.get(id);
        if (name !== undefined) on.set(task, { kind, id, name });
      }
    }
    return on;
  };

  /** Everything logged on one record, newest first: each kind of engagement linked to it. */
  const timelineOf = async (
    access: ConnectorAccess,
    record: CrmRecordRef,
    most: number,
    ctl: Ctl
  ) => {
    const touches = await Promise.all(
      crmTouchKinds.map(async (kind) => {
        const engagement = engagements[kind];
        const ids = await associatedIds(access, record, engagement.object, ctl);
        const objects = await batchRead(
          access,
          engagement.object,
          ids.slice(0, timelineLinks),
          kind === "task"
            ? [engagement.at, engagement.what, "hs_task_status"]
            : [engagement.at, engagement.what],
          ctl
        );
        return objects.flatMap((object): CrmTouch[] => {
          // A task is on the timeline once it is done; an open one is a task still to do.
          if (
            kind === "task" &&
            prop(object, "hs_task_status") !== "COMPLETED"
          ) {
            return [];
          }
          const at = instantOf(prop(object, engagement.at));
          return at === undefined
            ? []
            : [
                {
                  kind,
                  at,
                  summary: plainOf(prop(object, engagement.what)).slice(0, 160),
                },
              ];
        });
      })
    );
    return touches
      .flat()
      .toSorted((left, right) => right.at.localeCompare(left.at))
      .slice(0, most);
  };

  const propertyList = (
    access: ConnectorAccess,
    kind: CrmRecordKind,
    ctl: Ctl
  ) =>
    call(
      deps,
      access,
      `/crm/v3/properties/${objectOf[kind]}`,
      ctl,
      propertyListSchema
    ).then((listed) => listed.results);

  const batchRead = async (
    access: ConnectorAccess,
    object: string,
    ids: readonly string[],
    properties: readonly string[],
    ctl: Ctl
  ) => {
    if (ids.length === 0) return [];
    const read = await call(
      deps,
      access,
      `/crm/v3/objects/${object}/batch/read`,
      ctl,
      batchSchema,
      {
        method: "POST",
        body: {
          inputs: [...new Set(ids)].slice(0, 100).map((id) => ({ id })),
          properties: [...properties],
        },
      }
    );
    return read.results;
  };

  const associatedIds = async (
    access: ConnectorAccess,
    record: CrmRecordRef,
    toObject: string,
    ctl: Ctl
  ) => {
    const listed = await call(
      deps,
      access,
      `/crm/v4/objects/${objectOf[record.kind]}/${encodeURIComponent(record.id)}/associations/${toObject}?limit=100`,
      ctl,
      associationListSchema
    );
    return listed.results.map(({ toObjectId }) => toObjectId);
  };

  /** The newest of each kind of engagement on each deal, with one batch call per kind. */
  const lastTouches = async (
    access: ConnectorAccess,
    dealIds: readonly string[],
    ctl: Ctl
  ) => {
    const newest = new Map<string, CrmTouch>();
    if (dealIds.length === 0) return newest;
    await Promise.all(
      crmTouchKinds.map(async (kind) => {
        const engagement = engagements[kind];
        const links = await call(
          deps,
          access,
          `/crm/v4/associations/deals/${engagement.object}/batch/read`,
          ctl,
          associationBatchSchema,
          {
            method: "POST",
            body: { inputs: dealIds.slice(0, 100).map((id) => ({ id })) },
          }
        );
        const ownerOf = new Map<string, string[]>();
        for (const link of links.results) {
          for (const to of link.to) {
            ownerOf.set(to.toObjectId, [
              ...(ownerOf.get(to.toObjectId) ?? []),
              link.from.id,
            ]);
          }
        }
        const objects = await batchRead(
          access,
          engagement.object,
          [...ownerOf.keys()],
          [engagement.at, engagement.what],
          ctl
        );
        for (const object of objects) {
          const at = instantOf(prop(object, engagement.at));
          if (at === undefined) continue;
          const summary = plainOf(prop(object, engagement.what)).slice(0, 160);
          for (const deal of ownerOf.get(object.id) ?? []) {
            const held = newest.get(deal);
            if (!held || held.at < at) {
              newest.set(deal, {
                kind,
                at,
                summary,
              });
            }
          }
        }
      })
    );
    return newest;
  };

  /** Each change as HubSpot takes it, or why it cannot be made. */
  const resolve = async (
    access: ConnectorAccess,
    record: CrmRecordRef,
    changes: readonly CrmFieldChange[],
    ctl: Ctl
  ): Promise<Resolved> => {
    const properties: Record<string, string> = {};
    const applied: string[] = [];
    const refused: CrmRefusedChange[] = [];
    const listed = await propertyList(access, record.kind, ctl);
    const byName = new Map(listed.map((property) => [property.name, property]));
    const needsStages = changes.some(
      (change) => squashed(change.field) === "stage"
    );
    const stages = needsStages
      ? await call(
          deps,
          access,
          "/crm/v3/pipelines/deals",
          ctl,
          pipelinesSchema
        )
      : undefined;
    for (const change of changes) {
      const said = squashed(change.field);
      const common = commonFields[record.kind][said];
      const property =
        (common === undefined ? undefined : byName.get(common)) ??
        listed.find(
          (candidate) =>
            squashed(candidate.label) === said ||
            squashed(candidate.name) === said
        );
      if (!property && common === undefined) {
        refused.push({ field: change.field, reason: "no_such_field" });
        continue;
      }
      const name = property?.name ?? common ?? "";
      if (property && !writable(property)) {
        refused.push({ field: change.field, reason: "read_only" });
        continue;
      }
      let value: string | undefined;
      if (name === "dealstage") {
        const wanted = squashed(change.value);
        value = stages?.results
          .flatMap((pipeline) => pipeline.stages)
          .find(
            (stage) =>
              squashed(stage.label) === wanted || squashed(stage.id) === wanted
          )?.id;
      } else {
        const type = property?.type ?? "string";
        if (type === "number") value = numberOf(change.value);
        else if (type === "date" || type === "datetime") {
          value = dateOf(change.value);
        } else if (type === "enumeration" || type === "bool") {
          const wanted = squashed(change.value);
          value = (property?.options ?? []).find(
            (option) =>
              squashed(option.label) === wanted ||
              squashed(option.value) === wanted
          )?.value;
        } else value = change.value.trim() || undefined;
      }
      if (value === undefined) {
        refused.push({ field: change.field, reason: "bad_value" });
        continue;
      }
      properties[name] = value;
      applied.push(change.field);
    }
    return { properties, applied, refused };
  };

  const readOne = async (
    access: ConnectorAccess,
    record: CrmRecordRef,
    associated: readonly string[],
    ctl: Ctl,
    extra: readonly string[] = []
  ) => {
    const query = new URLSearchParams({
      properties: [...propertiesOf[record.kind], ...extra].join(","),
    });
    if (associated.length > 0) query.set("associations", associated.join(","));
    return call(
      deps,
      access,
      `/crm/v3/objects/${objectOf[record.kind]}/${encodeURIComponent(record.id)}?${query.toString()}`,
      ctl,
      objectSchema
    );
  };

  const create = async (
    access: ConnectorAccess,
    object: string,
    body: JsonObject,
    ctl: Ctl
  ): Promise<{ readonly id: string } | { readonly conflict: unknown }> => {
    const raw = await send(deps, access, `/crm/v3/objects/${object}`, ctl, {
      method: "POST",
      body,
    });
    if (raw.status === 409) return { conflict: raw.body };
    if (raw.status < 200 || raw.status >= 300) {
      const error = errorOf(raw.status);
      // A create HubSpot may have made is never tried again on another adapter or by the gate.
      throw new PortError(error.code, error.message, { retryable: false });
    }
    const made = createdSchema.safeParse(raw.body);
    if (!made.success) {
      throw new PortError(
        "connector.unreadable",
        "HubSpot's answer did not parse."
      );
    }
    return { id: made.data.id };
  };

  return {
    async find({ access, text, kinds, maxResults }, ctl) {
      const wantsDeals = kinds.includes("deal");
      const [stages, ...found] = await Promise.all([
        wantsDeals
          ? stagesOf(access, ctl)
          : Promise.resolve(new Map<string, string>()),
        ...kinds.map((kind) =>
          call(
            deps,
            access,
            `/crm/v3/objects/${objectOf[kind]}/search`,
            ctl,
            searchSchema,
            {
              method: "POST",
              body: {
                query: text,
                limit: maxResults,
                properties: [...propertiesOf[kind]],
                sorts: [
                  {
                    propertyName: "hs_lastmodifieddate",
                    direction: "DESCENDING",
                  },
                ],
              },
            }
          ).then((answer) =>
            answer.results.map((object) => recordOf(kind, object, new Map()))
          )
        ),
      ]);
      // A deal's stage is said as HubSpot labels it, read once for every deal found.
      return found.flat().map((record) =>
        record.kind === "deal" && record.stage !== undefined
          ? Object.assign({}, record, {
              stage: stages.get(record.stage) ?? record.stage,
            })
          : record
      );
    },
    async read({ access, record, maxNotes, maxActivities = 0 }, ctl) {
      const linked: Readonly<Record<CrmRecordKind, readonly CrmRecordKind[]>> =
        {
          deal: ["contact", "company"],
          contact: ["company", "deal"],
          company: ["contact", "deal"],
        };
      const listed = await propertyList(access, record.kind, ctl);
      const custom = listed.filter(
        (property) => property.hubspotDefined !== true && writable(property)
      );
      const [object, stages, account, owners, timeline] = await Promise.all([
        readOne(
          access,
          record,
          linked[record.kind].map((kind) => objectOf[kind]),
          ctl,
          custom.map(({ name }) => name)
        ),
        stagesOf(access, ctl),
        accountOf(access, ctl),
        record.kind === "deal" ? ownersOf(access, ctl) : undefined,
        maxActivities > 0
          ? timelineOf(access, record, maxActivities, ctl)
          : undefined,
      ]);
      const related = (
        await Promise.all(
          linked[record.kind].map(async (kind) => {
            const ids = (object.associations?.[objectOf[kind]]?.results ?? [])
              .map(({ id }) => id)
              .slice(0, 10);
            const objects = await batchRead(
              access,
              objectOf[kind],
              ids,
              propertiesOf[kind],
              ctl
            );
            return objects.map((one) => recordOf(kind, one, stages, account));
          })
        )
      ).flat();
      const [noteIds, taskIds] = await Promise.all([
        associatedIds(access, record, "notes", ctl),
        associatedIds(access, record, "tasks", ctl),
      ]);
      const [notes, tasks] = await Promise.all([
        batchRead(
          access,
          "notes",
          noteIds.slice(0, 50),
          ["hs_timestamp", "hs_note_body"],
          ctl
        ),
        batchRead(
          access,
          "tasks",
          taskIds.slice(0, 50),
          ["hs_timestamp", "hs_task_subject", "hs_task_status"],
          ctl
        ),
      ]);
      const shownNotes = notes
        .map((note) => ({
          id: note.id,
          at: instantOf(prop(note, "hs_timestamp")) ?? "",
          body: plainOf(prop(note, "hs_note_body")),
        }))
        .toSorted((left, right) => right.at.localeCompare(left.at));
      const touch =
        record.kind === "deal"
          ? (await lastTouches(access, [record.id], ctl)).get(record.id)
          : shownNotes[0] === undefined
            ? undefined
            : {
                kind: "note" as const,
                at: shownNotes[0].at,
                summary: shownNotes[0].body.slice(0, 160),
              };
      return {
        record: recordOf(record.kind, object, stages, account, custom, owners),
        related,
        notes: shownNotes.slice(0, maxNotes),
        openTasks: tasks
          .filter((task) => prop(task, "hs_task_status") !== "COMPLETED")
          .map((task) => ({
            id: task.id,
            subject: prop(task, "hs_task_subject") ?? "",
            dueAt: instantOf(prop(task, "hs_timestamp")),
          })),
        lastTouch: touch,
        writableFields: custom.slice(0, 30).map(fieldOf),
        timeline,
      };
    },
    async listDeals({ access, filter, maxResults, me }, ctl) {
      const [pipelines, owners, ownerId] = await Promise.all([
        call(deps, access, "/crm/v3/pipelines/deals", ctl, pipelinesSchema),
        ownersOf(access, ctl),
        filter.mine ? ownerIdOf(access, me, ctl) : undefined,
      ]);
      if (filter.mine && ownerId === undefined) {
        throw new PortError(
          "crm.no_owner",
          "Their HubSpot link can't tell which deals are theirs (it needs HubSpot's owners permission), so nothing was read. Offer every deal instead, or connecting HubSpot again."
        );
      }
      const all = pipelines.results.flatMap((pipeline) => pipeline.stages);
      const stages = new Map(
        all.map((stage) => [stage.id, stage.label] as const)
      );
      const wanted = new Set(filter.stages.map(squashed));
      const stageIds =
        filter.stages.length === 0
          ? undefined
          : all
              .filter(
                (stage) =>
                  wanted.has(squashed(stage.label)) ||
                  wanted.has(squashed(stage.id))
              )
              .map((stage) => stage.id);
      const labels = [...new Set(all.map((stage) => stage.label))];
      // A stage nobody has matches no deal: said as none, never as every deal.
      if (stageIds?.length === 0) {
        return { deals: [], total: 0, stages: labels };
      }
      const sorts =
        filter.quietSince !== undefined
          ? [{ propertyName: "notes_last_updated", direction: "ASCENDING" }]
          : filter.changedSince !== undefined
            ? [{ propertyName: "hs_lastmodifieddate", direction: "DESCENDING" }]
            : [{ propertyName: "closedate", direction: "ASCENDING" }];
      const { found, total } = await searchAll(
        access,
        "deals",
        {
          filterGroups: dealFilterGroups(filter, stageIds, ownerId).map(
            (group) => ({ filters: [...group.filters] })
          ),
          sorts,
          properties: [...dealProperties],
        },
        maxResults,
        ctl
      );
      return {
        deals: found.map((object) =>
          dealOf(object, stages, undefined, [], owners)
        ),
        total,
        stages: labels,
      };
    },
    async dueTasks({ access, dueBy, maxResults, me }, ctl) {
      const ownerId = await ownerIdOf(access, me, ctl);
      if (ownerId === undefined) {
        throw new PortError(
          "crm.no_owner",
          "Their HubSpot link can't tell which tasks are theirs (it needs HubSpot's owners permission), so nothing was read. Offer connecting HubSpot again."
        );
      }
      const { found, total } = await searchAll(
        access,
        "tasks",
        {
          filterGroups: [
            {
              filters: [
                {
                  propertyName: "hs_task_status",
                  operator: "NEQ",
                  value: "COMPLETED",
                },
                {
                  propertyName: "hs_timestamp",
                  operator: "LTE",
                  value: instantMs(dueBy),
                },
                {
                  propertyName: "hubspot_owner_id",
                  operator: "EQ",
                  value: ownerId,
                },
              ],
            },
          ],
          sorts: [{ propertyName: "hs_timestamp", direction: "ASCENDING" }],
          properties: ["hs_task_subject", "hs_timestamp", "hs_task_status"],
        },
        maxResults,
        ctl
      );
      const on = await namesOf(
        access,
        "tasks",
        found.map(({ id }) => id),
        ctl
      );
      const tasks: CrmDueTask[] = found.map((task) => ({
        id: task.id,
        subject: prop(task, "hs_task_subject") ?? "",
        dueAt: instantOf(prop(task, "hs_timestamp")),
        on: on.get(task.id),
      }));
      return { tasks, total };
    },
    leads() {
      // HubSpot's own leads object is on its paid sales plans; contacts are what it keeps here.
      return Promise.reject(
        new PortError(
          "connector.unsupported",
          "HubSpot's leads are not read from here; its contacts are (crm-find)."
        )
      );
    },
    async quietDeals({ access, quietSince, maxResults }, ctl) {
      const cutoff = String(new Date(quietSince).getTime());
      const open = {
        propertyName: "hs_is_closed",
        operator: "EQ",
        value: "false",
      };
      const [quiet, all, stages] = await Promise.all([
        call(deps, access, "/crm/v3/objects/deals/search", ctl, searchSchema, {
          method: "POST",
          body: {
            filterGroups: [
              {
                filters: [
                  open,
                  {
                    propertyName: "notes_last_updated",
                    operator: "LT",
                    value: cutoff,
                  },
                ],
              },
              {
                filters: [
                  open,
                  {
                    propertyName: "notes_last_updated",
                    operator: "NOT_HAS_PROPERTY",
                  },
                ],
              },
            ],
            sorts: [
              { propertyName: "notes_last_updated", direction: "ASCENDING" },
            ],
            properties: [...dealProperties],
            limit: maxResults,
          },
        }),
        call(deps, access, "/crm/v3/objects/deals/search", ctl, searchSchema, {
          method: "POST",
          body: {
            filterGroups: [{ filters: [open] }],
            properties: ["dealname"],
            limit: 1,
          },
        }),
        stagesOf(access, ctl),
      ]);
      // Longest quiet first: never touched, then the oldest touch, whatever order nulls sort in.
      const deals = quiet.results
        .map((object) => dealOf(object, stages))
        .toSorted((left, right) =>
          (left.lastActivityAt ?? "").localeCompare(right.lastActivityAt ?? "")
        );
      const touches = await lastTouches(
        access,
        deals.map(({ id }) => id),
        ctl
      );
      return {
        deals: deals.map((deal) =>
          Object.assign({}, deal, { lastTouch: touches.get(deal.id) })
        ),
        openDeals: all.total,
      };
    },
    async changedDeals({ access, since, maxResults }, ctl) {
      const [changed, stages] = await Promise.all([
        call(deps, access, "/crm/v3/objects/deals/search", ctl, searchSchema, {
          method: "POST",
          body: {
            filterGroups: [
              {
                filters: [
                  {
                    propertyName: "hs_is_closed",
                    operator: "EQ",
                    value: "false",
                  },
                  {
                    propertyName: "hs_lastmodifieddate",
                    operator: "GT",
                    value: String(new Date(since).getTime()),
                  },
                ],
              },
            ],
            sorts: [
              { propertyName: "hs_lastmodifieddate", direction: "DESCENDING" },
            ],
            properties: [...dealProperties],
            limit: maxResults,
          },
        }),
        stagesOf(access, ctl),
      ]);
      return changed.results.map((object) => dealOf(object, stages));
    },
    async update({ access, record, changes }, ctl) {
      // The link never asks for the companies write scope, so a company's fields are refused
      // here, before any request, rather than by HubSpot's 403 (C3F18). Notes and tasks on a
      // company are engagements under the contacts write scope, and go through logNote and addTask.
      if (record.kind === "company" && changes.length > 0) {
        throw new PortError(
          "crm.kind_not_allowed",
          "A company's fields cannot be changed through this link."
        );
      }
      const resolved = await resolve(access, record, changes, ctl);
      if (Object.keys(resolved.properties).length > 0) {
        await call(
          deps,
          access,
          `/crm/v3/objects/${objectOf[record.kind]}/${encodeURIComponent(record.id)}`,
          ctl,
          objectSchema,
          { method: "PATCH", body: { properties: resolved.properties } }
        );
      }
      const listed = await propertyList(access, record.kind, ctl);
      const custom = listed.filter(
        (property) => property.hubspotDefined !== true && writable(property)
      );
      const [object, stages] = await Promise.all([
        readOne(
          access,
          record,
          [],
          ctl,
          custom.map(({ name }) => name)
        ),
        record.kind === "deal"
          ? stagesOf(access, ctl)
          : Promise.resolve(new Map<string, string>()),
      ]);
      return {
        record: recordOf(record.kind, object, stages, undefined, custom),
        applied: resolved.applied,
        refused: resolved.refused,
      };
    },
    async logNote({ access, on, body, at }, ctl) {
      const made = await create(
        access,
        "notes",
        {
          properties: { hs_timestamp: at, hs_note_body: richTextOf(body) },
          associations: associationsTo(on, noteAssociation),
        },
        ctl
      );
      if (!("id" in made)) {
        throw new PortError("connector.status", "HubSpot refused the note.");
      }
      return { id: made.id };
    },
    async addTask({ access, on, subject, body, dueAt }, ctl) {
      const made = await create(
        access,
        "tasks",
        {
          properties: taskProperties(subject, body, dueAt),
          associations: associationsTo(on, taskAssociation),
        },
        ctl
      );
      if (!("id" in made)) {
        throw new PortError("connector.status", "HubSpot refused the task.");
      }
      return { id: made.id };
    },
    async createContact({ access, contact }, ctl) {
      const made = await create(
        access,
        "contacts",
        { properties: contactPropertiesOf(contact) },
        ctl
      );
      // HubSpot keeps one contact per email, and names the one it already has.
      const id =
        "id" in made
          ? made.id
          : /Existing ID:\s*(\d+)/u.exec(
              conflictSchema.safeParse(made.conflict).data?.message ?? ""
            )?.[1];
      if (id === undefined) {
        throw new PortError("connector.conflict", "That contact exists.");
      }
      const object = await readOne(access, { kind: "contact", id }, [], ctl);
      return { contact: contactOf(object), existed: !("id" in made) };
    },
  };
}
