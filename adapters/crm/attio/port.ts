/**
 * Attio's CRM over REST v2, read from docs.attio.com (retrieved 2026-11-10): `records/query` with a
 * `filter`, a single record read and `PATCH`, a record made with `POST`, an object's attributes and
 * a status attribute's statuses, notes (`GET /v2/notes` by parent, `POST /v2/notes`) and tasks
 * (`GET /v2/tasks` by linked record, `POST /v2/tasks`). A record's values are arrays keyed by an
 * attribute's slug, and the active value is the one with no `active_until`. Each call carries the
 * person's own token and nothing that names them. Nothing read is kept here.
 *
 * Deals are Attio's own `deals` object: `name`, `stage` (a status), `value` (a currency) and the
 * people and company it is associated with. A deal is open unless its stage reads as won, lost or
 * closed. Its last touch is the newest note or task on it. Attio dedupes nothing a call creates, so
 * a note, a task or a person is never sent twice by this adapter: only a 429 is waited out, paced
 * by `Retry-After`. Every Attio name (a slug, an object, a scope) lives here and nowhere else.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { answerCapOf, readAllText } from "@core/ports/read-body";
import { boundedAll, vendorCallDefaults } from "@core/ports/pacing";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import type { ConnectorAccess } from "@core/ports/connector";
import type {
  CrmCompany,
  CrmContact,
  CrmDeal,
  CrmField,
  CrmFieldChange,
  CrmPort,
  CrmRecord,
  CrmRecordKind,
  CrmRecordRef,
  CrmRefusedChange,
  CrmTouch,
} from "@core/ports/crm";

const apiRoot = "https://api.attio.com/v2";
const callLimitMs = 10_000;
const rateRetries = 2;
const longestWaitMs = 4000;
/** Open deals whose last touch is read one by one, at most this many at once. */
const touchReads = 4;
/** Deals read for the pipeline in one call. Attio's own most is 500. */
const dealsAtOnce = 500;

const objectOf: Readonly<Record<CrmRecordKind, string>> = {
  contact: "people",
  company: "companies",
  deal: "deals",
};

const valueSchema = z.looseObject({
  active_until: z.string().nullish(),
  attribute_type: z.string().optional(),
  value: z.union([z.string(), z.number(), z.boolean()]).nullish(),
  full_name: z.string().nullish(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  email_address: z.string().nullish(),
  domain: z.string().nullish(),
  currency_value: z.number().nullish(),
  currency_code: z.string().nullish(),
  target_object: z.string().nullish(),
  target_record_id: z.string().nullish(),
  interaction_type: z.string().nullish(),
  interacted_at: z.string().nullish(),
  active_from: z.string().nullish(),
  status: z.looseObject({ title: z.string() }).nullish(),
  option: z.looseObject({ title: z.string() }).nullish(),
});

type AttioValue = z.infer<typeof valueSchema>;

const recordSchema = z.looseObject({
  id: z.looseObject({ record_id: z.string() }),
  created_at: z.string().optional(),
  web_url: z.string().optional(),
  values: z.record(z.string(), z.array(valueSchema).catch([])).default({}),
});

type AttioRecord = z.infer<typeof recordSchema>;

const oneRecordSchema = z.looseObject({ data: recordSchema });
const recordListSchema = z.looseObject({
  data: z.array(recordSchema).default([]),
});

const attributeSchema = z.looseObject({
  title: z.string(),
  api_slug: z.string(),
  type: z.string(),
  is_system_attribute: z.boolean().optional(),
  is_writable: z.boolean().optional(),
  is_archived: z.boolean().optional(),
});

type AttioAttribute = z.infer<typeof attributeSchema>;

const attributeListSchema = z.looseObject({
  data: z.array(attributeSchema).default([]),
});

const optionListSchema = z.looseObject({
  data: z
    .array(
      z.looseObject({ title: z.string(), is_archived: z.boolean().optional() })
    )
    .default([]),
});

const noteSchema = z.looseObject({
  id: z.looseObject({ note_id: z.string() }),
  title: z.string().default(""),
  content_plaintext: z.string().default(""),
  created_at: z.string(),
});

const noteListSchema = z.looseObject({ data: z.array(noteSchema).default([]) });
const oneNoteSchema = z.looseObject({ data: noteSchema });

const taskSchema = z.looseObject({
  id: z.looseObject({ task_id: z.string() }),
  content_plaintext: z.string().default(""),
  deadline_at: z.string().nullish(),
  is_completed: z.boolean().default(false),
  created_at: z.string(),
});

const taskListSchema = z.looseObject({ data: z.array(taskSchema).default([]) });
const oneTaskSchema = z.looseObject({ data: taskSchema });

/**
 * Attio's answer past what one read takes (RLY9, RLY53): the call fails, and nothing of it
 * is kept.
 */
const tooLargeAnswer = {
  code: "connector.too_large",
  message: "Attio's answer was more than one read takes.",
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
    `Attio answered ${String(status)}.`,
    {
      retryable: status === 429 || status >= 500,
    }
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

function retryAfterMs(response: Response) {
  const seconds = Number(response.headers.get("retry-after"));
  const ms = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 500;
  return Math.min(ms, longestWaitMs);
}

interface Raw {
  readonly status: number;
  readonly body: unknown;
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
    const headers = new Headers({
      accept: "application/json",
      authorization: `Bearer ${access.accessToken}`,
    });
    if (init.body !== undefined)
      headers.set("content-type", "application/json");
    const response = await deps
      .fetch(`${apiRoot}${path}`, {
        method: init.method ?? "GET",
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal,
      })
      .catch((cause: unknown) => {
        throw new PortError("connector.unreachable", "Attio did not answer.", {
          cause,
          retryable: (init.method ?? "GET") === "GET",
        });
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
      "Attio's answer did not parse."
    );
  }
  return result.data;
}

/** An attribute's active values, the newest change first. */
function active(record: AttioRecord, slug: string): readonly AttioValue[] {
  return (record.values[slug] ?? []).filter(
    (value) => value.active_until === null || value.active_until === undefined
  );
}

function first(record: AttioRecord, slug: string) {
  return active(record, slug)[0];
}

function textOf(value: AttioValue | undefined): string | undefined {
  if (!value) return undefined;
  const said =
    value.full_name ??
    value.value ??
    value.email_address ??
    value.domain ??
    value.status?.title ??
    value.option?.title ??
    (value.currency_value === null || value.currency_value === undefined
      ? undefined
      : String(value.currency_value));
  return said === undefined || String(said).trim() === ""
    ? undefined
    : String(said);
}

/** Attio writes times with nanoseconds; an instant here is RFC 3339 to the millisecond. */
function instantOf(value: string | null | undefined) {
  if (!value) return undefined;
  const at = new Date(value.replace(/(\.\d{3})\d+/u, "$1"));
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

/** When a record last changed: the newest `active_from` of any value it holds. */
function changedAt(record: AttioRecord) {
  let newest: string | undefined;
  for (const values of Object.values(record.values)) {
    for (const value of values) {
      const at = instantOf(value.active_from);
      if (at !== undefined && (newest === undefined || at > newest))
        newest = at;
    }
  }
  return newest ?? instantOf(record.created_at);
}

/** Won, lost or closed, as a stage's own title says it. */
const closedStage = /\b(?:won|lost|closed|passed)\b/iu;

/** The commonly named fields every CRM has, by what Attio calls them on a deal. */
const dealSlugs: ReadonlyMap<string, string> = new Map([
  ["name", "name"],
  ["amount", "value"],
  ["stage", "stage"],
]);

function contactOf(
  record: AttioRecord,
  companies: ReadonlyMap<string, string>
): CrmContact {
  const name = first(record, "name");
  const full =
    name?.full_name ??
    [name?.first_name, name?.last_name].filter(Boolean).join(" ");
  const email = textOf(first(record, "email_addresses"));
  const companyId = first(record, "company")?.target_record_id ?? undefined;
  return {
    kind: "contact",
    id: record.id.record_id,
    name: full === "" ? (email ?? "(no name)") : full,
    email,
    company: companyId === undefined ? undefined : companies.get(companyId),
    title: textOf(first(record, "job_title")),
    url: record.web_url,
    updatedAt: changedAt(record),
  };
}

function companyOf(record: AttioRecord): CrmCompany {
  return {
    kind: "company",
    id: record.id.record_id,
    name: textOf(first(record, "name")) ?? "(no name)",
    domain: textOf(first(record, "domains")),
    url: record.web_url,
    updatedAt: changedAt(record),
  };
}

/** Values of a deal beyond the ones every CRM has, by the label Attio shows, but one left out. */
function customFieldsOf(
  record: AttioRecord,
  attributes: readonly AttioAttribute[],
  leaveOut: string | undefined
) {
  return Object.fromEntries(
    attributes.flatMap((attribute) => {
      if (!isCustom(attribute) || attribute.api_slug === leaveOut) return [];
      const said = textOf(first(record, attribute.api_slug));
      return said === undefined ? [] : [[attribute.title, said] as const];
    })
  );
}

/** A field a person can name that is not one every CRM has. */
function isCustom(attribute: AttioAttribute) {
  return (
    attribute.is_system_attribute !== true &&
    attribute.is_archived !== true &&
    ![
      "name",
      "stage",
      "value",
      "owner",
      "record_id",
      "created_at",
      "created_by",
    ].includes(attribute.api_slug)
  );
}

function closeDateSlug(attributes: readonly AttioAttribute[]) {
  return attributes.find(
    (attribute) =>
      attribute.type === "date" &&
      /^close[ _-]?date$/iu.test(attribute.title.trim())
  )?.api_slug;
}

function dealOf(
  record: AttioRecord,
  attributes: readonly AttioAttribute[],
  lastActivityAt?: string
): CrmDeal {
  const stage = textOf(first(record, "stage"));
  const value = first(record, "value");
  const closeSlug = closeDateSlug(attributes);
  const fields = customFieldsOf(record, attributes, closeSlug);
  return {
    kind: "deal",
    id: record.id.record_id,
    name: textOf(first(record, "name")) ?? "(no name)",
    stage,
    amount:
      value?.currency_value === null || value?.currency_value === undefined
        ? undefined
        : {
            amount: value.currency_value,
            currency: value.currency_code ?? undefined,
          },
    closeDate:
      closeSlug === undefined
        ? undefined
        : textOf(first(record, closeSlug))?.slice(0, 10),
    open: stage === undefined || !closedStage.test(stage),
    lastActivityAt,
    url: record.web_url,
    updatedAt: changedAt(record),
    fields,
  };
}

/** A field as a person said it, and the kind of value it takes. */
function fieldKindOf(type: string): CrmField["kind"] | undefined {
  switch (type) {
    case "text":
      return "text";
    case "number":
    case "currency":
      return "number";
    case "date":
      return "date";
    case "status":
    case "select":
      return "choice";
    default:
      return undefined;
  }
}

/** What a search for these words asks of each kind of record. */
function filterFor(kind: CrmRecordKind, text: string): JsonObject {
  if (kind === "contact") {
    return {
      $or: [
        { name: { full_name: { $contains: text } } },
        { email_addresses: { email_address: { $contains: text } } },
      ],
    };
  }
  if (kind === "company") {
    return {
      $or: [
        { name: { $contains: text } },
        { domains: { domain: { $contains: text } } },
      ],
    };
  }
  return { name: { $contains: text } };
}

const squash = (text: string) => text.toLowerCase().replaceAll(/[\s_-]+/gu, "");

/** What this adapter does not read yet, said as that and never as an empty answer. */
const notHere = (what: string) =>
  Promise.reject(
    new PortError("connector.unsupported", `Attio is not ${what} from here.`)
  );

export function createAttioCrmPort(deps: AdapterDeps): CrmPort {
  const query = (
    access: ConnectorAccess,
    object: string,
    body: JsonObject,
    ctl: Ctl
  ) =>
    call(
      deps,
      access,
      `/objects/${object}/records/query`,
      ctl,
      recordListSchema,
      {
        method: "POST",
        body,
      }
    ).then((list) => list.data);

  const readRecord = (access: ConnectorAccess, ref: CrmRecordRef, ctl: Ctl) =>
    call(
      deps,
      access,
      `/objects/${objectOf[ref.kind]}/records/${encodeURIComponent(ref.id)}`,
      ctl,
      oneRecordSchema
    ).then((one) => one.data);

  const attributesOf = (access: ConnectorAccess, object: string, ctl: Ctl) =>
    call(
      deps,
      access,
      `/objects/${object}/attributes`,
      ctl,
      attributeListSchema
    ).then((list) =>
      list.data.filter((attribute) => attribute.is_archived !== true)
    );

  const optionsOf = async (
    access: ConnectorAccess,
    object: string,
    attribute: AttioAttribute,
    ctl: Ctl
  ) => {
    const kind = attribute.type === "status" ? "statuses" : "options";
    const list = await call(
      deps,
      access,
      `/objects/${object}/attributes/${encodeURIComponent(attribute.api_slug)}/${kind}`,
      ctl,
      optionListSchema
    );
    return list.data
      .filter((option) => option.is_archived !== true)
      .map((option) => option.title);
  };

  /** Company names for the companies these people work at, read once each. */
  const companyNames = async (
    access: ConnectorAccess,
    people: readonly AttioRecord[],
    ctl: Ctl
  ) => {
    const ids = [
      ...new Set(
        people.flatMap((person) => {
          const id = first(person, "company")?.target_record_id;
          return id ? [id] : [];
        })
      ),
    ];
    if (ids.length === 0) return new Map<string, string>();
    const companies = await query(
      access,
      "companies",
      { filter: { record_id: { $in: ids } }, limit: ids.length },
      ctl
    );
    return new Map(
      companies.map((company) => [
        company.id.record_id,
        textOf(first(company, "name")) ?? "",
      ])
    );
  };

  const notesOn = (
    access: ConnectorAccess,
    ref: CrmRecordRef,
    limit: number,
    ctl: Ctl
  ) => {
    const params = new URLSearchParams({
      parent_object: objectOf[ref.kind],
      parent_record_id: ref.id,
      limit: String(Math.max(1, limit)),
    });
    return call(
      deps,
      access,
      `/notes?${params.toString()}`,
      ctl,
      noteListSchema
    ).then((list) => list.data);
  };

  const tasksOn = (
    access: ConnectorAccess,
    ref: CrmRecordRef,
    open: boolean,
    ctl: Ctl
  ) => {
    const params = new URLSearchParams({
      linked_object: objectOf[ref.kind],
      linked_record_id: ref.id,
      limit: "20",
    });
    if (open) params.set("is_completed", "false");
    return call(
      deps,
      access,
      `/tasks?${params.toString()}`,
      ctl,
      taskListSchema
    ).then((list) => list.data);
  };

  /** The newest note or task logged on a record. */
  const lastTouchOf = async (
    access: ConnectorAccess,
    ref: CrmRecordRef,
    ctl: Ctl
  ): Promise<CrmTouch | undefined> => {
    const [notes, tasks] = await Promise.all([
      notesOn(access, ref, 10, ctl),
      tasksOn(access, ref, false, ctl),
    ]);
    const touches: CrmTouch[] = [
      ...notes.flatMap((note): CrmTouch[] => {
        const at = instantOf(note.created_at);
        return at
          ? [
              {
                kind: "note",
                at,
                summary: (note.content_plaintext || note.title).slice(0, 200),
              },
            ]
          : [];
      }),
      ...tasks.flatMap((task): CrmTouch[] => {
        const at = instantOf(task.created_at);
        return at
          ? [
              {
                kind: "task",
                at,
                summary: task.content_plaintext.slice(0, 200),
              },
            ]
          : [];
      }),
    ];
    return touches.toSorted((left, right) =>
      right.at.localeCompare(left.at)
    )[0];
  };

  /** An interaction Attio logged by itself on a person or company, as a touch. */
  const interactionOf = (record: AttioRecord): CrmTouch | undefined => {
    const value = first(record, "last_interaction");
    const at = instantOf(value?.interacted_at);
    if (!at) return undefined;
    return {
      kind: value?.interaction_type === "calendar-event" ? "meeting" : "email",
      at,
      summary:
        value?.interaction_type === "calendar-event" ? "a meeting" : "an email",
    };
  };

  /** Many reads, a few at a time, in the order given. */
  async function inTurns<T, R>(
    items: readonly T[],
    work: (item: T) => Promise<R>
  ) {
    const out: R[] = [];
    /* oxlint-disable eslint/no-await-in-loop -- A few at a time, so a big pipeline stays under Attio's rate. */
    for (let start = 0; start < items.length; start += touchReads) {
      out.push(
        ...(await Promise.all(items.slice(start, start + touchReads).map(work)))
      );
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return out;
  }

  return {
    async find({ access, text, kinds, maxResults }, ctl) {
      const found = await Promise.all(
        kinds.map(async (kind) => {
          const records = await query(
            access,
            objectOf[kind],
            {
              filter: filterFor(kind, text),
              sorts: [{ direction: "desc", attribute: "created_at" }],
              limit: maxResults,
            },
            ctl
          );
          if (kind === "contact") {
            const names = await companyNames(access, records, ctl);
            return records.map((record) => contactOf(record, names));
          }
          if (kind === "company") return records.map(companyOf);
          const attributes = await attributesOf(access, "deals", ctl);
          return records.map((record) => dealOf(record, attributes));
        })
      );
      return found
        .flat()
        .toSorted((left, right) =>
          (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "")
        )
        .slice(0, maxResults);
    },

    async read({ access, record: ref, maxNotes }, ctl) {
      const object = objectOf[ref.kind];
      const [record, attributes, notes, tasks] = await Promise.all([
        readRecord(access, ref, ctl),
        attributesOf(access, object, ctl),
        maxNotes > 0
          ? notesOn(access, ref, maxNotes, ctl)
          : Promise.resolve([]),
        tasksOn(access, ref, true, ctl),
      ]);
      const touch = await lastTouchOf(access, ref, ctl);
      const related: CrmRecord[] = [];
      let shown: CrmRecord;
      if (ref.kind === "deal") {
        const peopleIds = active(record, "associated_people").flatMap((value) =>
          value.target_record_id ? [value.target_record_id] : []
        );
        const companyId =
          first(record, "associated_company")?.target_record_id ?? undefined;
        const [people, companies] = await Promise.all([
          peopleIds.length > 0
            ? query(
                access,
                "people",
                {
                  filter: { record_id: { $in: peopleIds } },
                  limit: peopleIds.length,
                },
                ctl
              )
            : Promise.resolve([]),
          companyId
            ? query(
                access,
                "companies",
                { filter: { record_id: { $in: [companyId] } }, limit: 1 },
                ctl
              )
            : Promise.resolve([]),
        ]);
        const names = new Map(
          companies.map((company) => [
            company.id.record_id,
            textOf(first(company, "name")) ?? "",
          ])
        );
        related.push(
          ...people.map((person) => contactOf(person, names)),
          ...companies.map(companyOf)
        );
        shown = dealOf(record, attributes, touch?.at);
      } else if (ref.kind === "contact") {
        const names = await companyNames(access, [record], ctl);
        shown = contactOf(record, names);
        const companyId =
          first(record, "company")?.target_record_id ?? undefined;
        const [companies, deals, dealAttributes] = await Promise.all([
          companyId
            ? query(
                access,
                "companies",
                { filter: { record_id: { $in: [companyId] } }, limit: 1 },
                ctl
              )
            : Promise.resolve([]),
          query(
            access,
            "deals",
            {
              filter: {
                associated_people: { target_record_id: { $eq: ref.id } },
              },
              limit: 10,
            },
            ctl
          ),
          attributesOf(access, "deals", ctl),
        ]);
        related.push(
          ...companies.map(companyOf),
          ...deals.map((deal) => dealOf(deal, dealAttributes))
        );
      } else {
        shown = companyOf(record);
        const [people, deals, dealAttributes] = await Promise.all([
          query(
            access,
            "people",
            {
              filter: { company: { target_record_id: { $eq: ref.id } } },
              limit: 10,
            },
            ctl
          ),
          query(
            access,
            "deals",
            {
              filter: {
                associated_company: { target_record_id: { $eq: ref.id } },
              },
              limit: 10,
            },
            ctl
          ),
          attributesOf(access, "deals", ctl),
        ]);
        const names = new Map([[ref.id, shown.name]]);
        related.push(
          ...people.map((person) => contactOf(person, names)),
          ...deals.map((deal) => dealOf(deal, dealAttributes))
        );
      }
      const named = attributes.flatMap((attribute) => {
        const kind = fieldKindOf(attribute.type);
        return isCustom(attribute) &&
          attribute.is_writable !== false &&
          kind !== undefined
          ? [{ attribute, kind }]
          : [];
      });
      // A choice's options, for the fields that have them, a few at a time (GRL1): the list of
      // fields is the workspace's own, and has no bound of ours.
      const writable: CrmField[] = await boundedAll(
        named,
        (deps.vendorCalls ?? vendorCallDefaults).inFlight,
        async ({ attribute, kind }) =>
          kind === "choice"
            ? {
                label: attribute.title,
                kind,
                choices: await optionsOf(access, object, attribute, ctl),
              }
            : { label: attribute.title, kind }
      );
      const interaction =
        ref.kind === "deal" ? undefined : interactionOf(record);
      const lastTouch =
        touch && interaction
          ? touch.at >= interaction.at
            ? touch
            : interaction
          : (touch ?? interaction);
      return {
        record: shown,
        related,
        notes: notes
          .flatMap((note) => {
            const at = instantOf(note.created_at);
            return at
              ? [{ id: note.id.note_id, at, body: note.content_plaintext }]
              : [];
          })
          .toSorted((left, right) => right.at.localeCompare(left.at))
          .slice(0, maxNotes),
        openTasks: tasks
          .filter((task) => !task.is_completed)
          .map((task) => ({
            id: task.id.task_id,
            subject: task.content_plaintext,
            dueAt: instantOf(task.deadline_at),
          })),
        lastTouch,
        writableFields: writable,
      };
    },

    async quietDeals({ access, quietSince, maxResults }, ctl) {
      const [deals, attributes] = await Promise.all([
        query(access, "deals", { limit: dealsAtOnce }, ctl),
        attributesOf(access, "deals", ctl),
      ]);
      const open = deals
        .map((record) => dealOf(record, attributes))
        .filter((deal) => deal.open);
      const touched = await inTurns(open, async (deal) => ({
        deal,
        touch: await lastTouchOf(access, { kind: "deal", id: deal.id }, ctl),
      }));
      const quiet = touched
        .filter(({ touch }) => touch === undefined || touch.at < quietSince)
        .toSorted((left, right) => {
          if (!left.touch) return right.touch ? -1 : 0;
          if (!right.touch) return 1;
          return left.touch.at.localeCompare(right.touch.at);
        })
        .slice(0, maxResults)
        .map(({ deal, touch }) =>
          Object.assign({}, deal, {
            lastActivityAt: touch?.at,
            lastTouch: touch,
          })
        );
      return { deals: quiet, openDeals: open.length };
    },

    async changedDeals({ access, since, maxResults }, ctl) {
      const [deals, attributes] = await Promise.all([
        query(access, "deals", { limit: dealsAtOnce }, ctl),
        attributesOf(access, "deals", ctl),
      ]);
      return deals
        .map((record) => dealOf(record, attributes))
        .filter((deal) => deal.open && (deal.updatedAt ?? "") >= since)
        .toSorted((left, right) =>
          (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "")
        )
        .slice(0, maxResults);
    },

    async update({ access, record: ref, changes }, ctl) {
      const object = objectOf[ref.kind];
      const attributes = await attributesOf(access, object, ctl);
      const values: [string, JsonValue][] = [];
      const applied: string[] = [];
      const refused: CrmRefusedChange[] = [];
      for (const change of changes) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Each change is checked against its own field, in order.
        const verdict = await valueFor(change, ref.kind, object, attributes);
        if ("refused" in verdict) {
          refused.push({ field: change.field, reason: verdict.refused });
          continue;
        }
        values.push([verdict.slug, verdict.value]);
        applied.push(change.field);
      }
      if (applied.length === 0) {
        const record = await readRecord(access, ref, ctl);
        return {
          record: shownOf(ref.kind, record, attributes),
          applied,
          refused,
        };
      }
      const updated = await call(
        deps,
        access,
        `/objects/${object}/records/${encodeURIComponent(ref.id)}`,
        ctl,
        oneRecordSchema,
        {
          method: "PATCH",
          body: { data: { values: Object.fromEntries(values) } },
        }
      );
      return {
        record: shownOf(ref.kind, updated.data, attributes),
        applied,
        refused,
      };

      async function valueFor(
        change: CrmFieldChange,
        kind: CrmRecordKind,
        objectSlug: string,
        held: readonly AttioAttribute[]
      ): Promise<
        | { readonly slug: string; readonly value: JsonValue }
        | { readonly refused: CrmRefusedChange["reason"] }
      > {
        const said = squash(change.field);
        const common =
          kind === "deal"
            ? dealSlugs.get(said)
            : said === "name" && kind === "company"
              ? "name"
              : undefined;
        const slug =
          said === "closedate"
            ? closeDateSlug(held)
            : (common ??
              held.find(
                (attribute) =>
                  squash(attribute.title) === said ||
                  squash(attribute.api_slug) === said
              )?.api_slug);
        const attribute = held.find((item) => item.api_slug === slug);
        if (!attribute || slug === undefined)
          return { refused: "no_such_field" };
        if (
          attribute.is_writable === false ||
          attribute.is_system_attribute === true ||
          (kind === "contact" && slug === "name")
        ) {
          return { refused: "read_only" };
        }
        const value = change.value.trim();
        switch (attribute.type) {
          case "number":
          case "currency": {
            const number = Number(value.replaceAll(/[,$€£₹\s]/gu, ""));
            return Number.isFinite(number)
              ? { slug, value: number }
              : { refused: "bad_value" };
          }
          case "date":
            return /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
              !Number.isNaN(Date.parse(value))
              ? { slug, value }
              : { refused: "bad_value" };
          case "status":
          case "select": {
            const options = await optionsOf(access, objectSlug, attribute, ctl);
            const match = options.find(
              (option) => option.toLowerCase() === value.toLowerCase()
            );
            return match === undefined
              ? { refused: "bad_value" }
              : { slug, value: match };
          }
          case "text":
            return value === "" ? { refused: "bad_value" } : { slug, value };
          default:
            return { refused: "read_only" };
        }
      }
    },

    async logNote({ access, on, body, at }, ctl) {
      if (on.length === 0) {
        throw new PortError("crm.no_record", "A note needs a record to go on.");
      }
      const firstLine = body.split("\n")[0]?.trim().slice(0, 80) ?? "";
      const title = firstLine === "" ? "Note" : firstLine;
      let firstId: string | undefined;
      /* oxlint-disable eslint/no-await-in-loop -- An Attio note has one parent, so one each, in order, never retried. */
      for (const ref of on) {
        const made = await call(deps, access, "/notes", ctl, oneNoteSchema, {
          method: "POST",
          body: {
            data: {
              parent_object: objectOf[ref.kind],
              parent_record_id: ref.id,
              title,
              format: "plaintext",
              content: body,
              created_at: at,
            },
          },
        });
        firstId ??= made.data.id.note_id;
      }
      /* oxlint-enable eslint/no-await-in-loop */
      return { id: firstId ?? "" };
    },

    async addTask({ access, on, subject, body, dueAt }, ctl) {
      const made = await call(deps, access, "/tasks", ctl, oneTaskSchema, {
        method: "POST",
        body: {
          data: {
            content: body ? `${subject}\n\n${body}` : subject,
            format: "plaintext",
            deadline_at: dueAt,
            is_completed: false,
            linked_records: on.map((ref) => ({
              target_object: objectOf[ref.kind],
              target_record_id: ref.id,
            })),
            assignees: [],
          },
        },
      });
      return { id: made.data.id.task_id };
    },

    // Lists, due tasks and leads are read on HubSpot and Salesforce alone for now (DCRM6).
    listDeals: () => notHere("listing deals by filter"),
    dueTasks: () => notHere("listing tasks"),
    leads: () => notHere("keeping leads"),

    async createContact({ access, contact }, ctl) {
      if (contact.email) {
        const held = await query(
          access,
          "people",
          {
            filter: {
              email_addresses: { email_address: { $eq: contact.email } },
            },
            limit: 1,
          },
          ctl
        );
        if (held[0]) {
          const names = await companyNames(access, held, ctl);
          return { contact: contactOf(held[0], names), existed: true };
        }
      }
      const companies = contact.company
        ? await query(
            access,
            "companies",
            { filter: { name: { $eq: contact.company } }, limit: 2 },
            ctl
          )
        : [];
      // A company is linked only where exactly one has that name: never a guessed record.
      const company = companies.length === 1 ? companies[0] : undefined;
      const values: [string, JsonValue][] = [
        [
          "name",
          [
            {
              first_name: contact.firstName,
              last_name: contact.lastName ?? "",
              full_name: [contact.firstName, contact.lastName]
                .filter(Boolean)
                .join(" "),
            },
          ],
        ],
      ];
      if (contact.email) values.push(["email_addresses", [contact.email]]);
      if (contact.title) values.push(["job_title", contact.title]);
      if (company) {
        values.push([
          "company",
          [
            {
              target_object: "companies",
              target_record_id: company.id.record_id,
            },
          ],
        ]);
      }
      const made = await call(
        deps,
        access,
        "/objects/people/records",
        ctl,
        oneRecordSchema,
        {
          method: "POST",
          body: { data: { values: Object.fromEntries(values) } },
        }
      );
      const names = new Map(
        company
          ? [[company.id.record_id, textOf(first(company, "name")) ?? ""]]
          : []
      );
      return { contact: contactOf(made.data, names), existed: false };
    },
  };

  function shownOf(
    kind: CrmRecordKind,
    record: AttioRecord,
    attributes: readonly AttioAttribute[]
  ): CrmRecord {
    if (kind === "deal") return dealOf(record, attributes);
    if (kind === "company") return companyOf(record);
    return contactOf(record, new Map());
  }
}
