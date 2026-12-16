/**
 * Affinity's CRM with one API key per user, sent as a bearer token to both of its versions, read
 * from Affinity's v2 OpenAPI document and its v1 reference (retrieved 2026-11-10). API v2 reads a
 * person, a company or an opportunity by id, their notes, and an opportunity list's entries with
 * their fields (a deal's status is the list's ranked dropdown, `Status`); API v1 searches persons,
 * organizations and opportunities by `term`, gives a person's or a company's interaction dates,
 * and is where a note is written (`POST /notes`), because v2 has no write for one.
 *
 * A key reaches everything its user can see, so this adapter writes one thing and nothing else: a
 * note, in the exact words, only after the person's yes naming the record (decision IV3). It
 * changes no field, makes no record and keeps no task (Affinity has none): those calls are refused
 * here, whatever reaches them. Nothing read is kept, nothing is copied in bulk, and a note is never
 * sent twice: only a 429 is waited out, paced by `Retry-After`. Every Affinity name lives here.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { answerCapOf, readAllText } from "@core/ports/read-body";
import { boundedAll, vendorCallDefaults } from "@core/ports/pacing";
import type { JsonObject } from "@core/control-plane/types";
import type { ConnectorAccess } from "@core/ports/connector";
import type {
  CrmCompany,
  CrmContact,
  CrmDeal,
  CrmPort,
  CrmRecord,
  CrmRecordKind,
  CrmRecordRef,
  CrmTouch,
} from "@core/ports/crm";

const apiRoot = "https://api.affinity.co";
const callLimitMs = 10_000;
const rateRetries = 2;
const longestWaitMs = 4000;
const notesRead = 20;

const v1PersonSchema = z.looseObject({
  id: z.number(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  primary_email: z.string().nullish(),
  emails: z.array(z.string()).default([]),
  organization_ids: z.array(z.number()).default([]),
  opportunity_ids: z.array(z.number()).default([]),
  interaction_dates: z
    .looseObject({
      last_email_date: z.string().nullish(),
      last_event_date: z.string().nullish(),
      last_interaction_date: z.string().nullish(),
    })
    .nullish(),
});

const v1OrganizationSchema = z.looseObject({
  id: z.number(),
  name: z.string().nullish(),
  domain: z.string().nullish(),
  domains: z.array(z.string()).default([]),
  person_ids: z.array(z.number()).default([]),
  opportunity_ids: z.array(z.number()).default([]),
  interaction_dates: z
    .looseObject({
      last_email_date: z.string().nullish(),
      last_event_date: z.string().nullish(),
    })
    .nullish(),
});

const v1OpportunitySchema = z.looseObject({
  id: z.number(),
  name: z.string().nullish(),
  person_ids: z.array(z.number()).default([]),
  organization_ids: z.array(z.number()).default([]),
  list_entries: z.array(z.looseObject({ list_id: z.number() })).default([]),
});

const personSearchSchema = z.looseObject({
  persons: z.array(v1PersonSchema).default([]),
});
const organizationSearchSchema = z.looseObject({
  organizations: z.array(v1OrganizationSchema).default([]),
});
const opportunitySearchSchema = z.looseObject({
  opportunities: z.array(v1OpportunitySchema).default([]),
});

const noteSchema = z.looseObject({
  id: z.number(),
  content: z.looseObject({ html: z.string().nullish() }).nullish(),
  createdAt: z.string(),
});
const notePageSchema = z.looseObject({ data: z.array(noteSchema).default([]) });

const listPageSchema = z.looseObject({
  data: z
    .array(z.looseObject({ id: z.number(), type: z.string().optional() }))
    .default([]),
  pagination: z.looseObject({ nextUrl: z.string().nullish() }).optional(),
});

const fieldSchema = z.looseObject({
  name: z.string(),
  value: z
    .looseObject({
      type: z.string(),
      data: z.unknown(),
    })
    .nullish(),
});

const entryPageSchema = z.looseObject({
  data: z
    .array(
      z.looseObject({
        type: z.string(),
        entity: z.looseObject({
          id: z.number(),
          name: z.string().nullish(),
          listId: z.number().optional(),
          fields: z.array(fieldSchema).default([]),
        }),
      })
    )
    .default([]),
  pagination: z.looseObject({ nextUrl: z.string().nullish() }).optional(),
});

type Entry = z.infer<typeof entryPageSchema>["data"][number];

const madeNoteSchema = z.looseObject({ id: z.number() });

/**
 * Affinity's answer past what one read takes (RLY9, RLY53): the call fails, and nothing of it
 * is kept.
 */
const tooLargeAnswer = {
  code: "connector.too_large",
  message: "Affinity's answer was more than one read takes.",
} as const;

function errorOf(status: number) {
  if (status === 401) {
    return new PortError("connector.unauthorized", "The key was refused.");
  }
  if (status === 403) {
    return new PortError("connector.forbidden", "The key may not do this.");
  }
  if (status === 404) {
    return new PortError("connector.not_found", "Nothing by that id.");
  }
  return new PortError(
    "connector.status",
    `Affinity answered ${String(status)}.`,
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

async function call<T>(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  schema: z.ZodType<T>,
  init: { readonly method?: string; readonly body?: JsonObject } = {}
): Promise<T> {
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
        throw new PortError(
          "connector.unreachable",
          "Affinity did not answer.",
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
    if (!response.ok) {
      await response.body?.cancel();
      throw errorOf(response.status);
    }
    // Read whole or not at all, never past the cap (RLY9, RLY53).
    const text = await readAllText(
      response,
      answerCapOf(deps.vendorCalls),
      tooLargeAnswer,
      ctl.noteAnswerBytes
    );
    const parsed = schema.safeParse(text === "" ? undefined : JSON.parse(text));
    if (!parsed.success) {
      throw new PortError(
        "connector.unreadable",
        "Affinity's answer did not parse."
      );
    }
    return parsed.data;
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

function instantOf(value: string | null | undefined) {
  if (!value) return undefined;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

/** A note's HTML as its words. */
function plainOf(html: string | null | undefined) {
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
    .trim();
}

const appLink = (kind: CrmRecordKind, id: number) =>
  `https://app.affinity.co/${kind === "contact" ? "persons" : kind === "company" ? "companies" : "opportunities"}/${String(id)}`;

const closedStatus = /\b(?:won|lost|closed|passed|declined)\b/iu;

function fieldText(entry: Entry | undefined, name: RegExp) {
  const field = entry?.entity.fields.find((one) => name.test(one.name));
  const data = field?.value?.data;
  if (data === null || data === undefined) return undefined;
  const plainValue = z.union([z.string(), z.number()]).safeParse(data);
  if (plainValue.success) return String(plainValue.data);
  const ranked = z.looseObject({ text: z.string() }).safeParse(data);
  return ranked.success ? ranked.data.text : undefined;
}

function dealOf(
  opportunity: {
    readonly id: number;
    readonly name?: string | null | undefined;
  },
  entry: Entry | undefined,
  lastActivityAt?: string
): CrmDeal {
  const stage = fieldText(entry, /^status$/iu);
  const amount = Number(
    fieldText(entry, /^(?:amount|deal size|round size)$/iu)
  );
  const close = fieldText(entry, /^close[ _-]?date$/iu);
  return {
    kind: "deal",
    id: String(opportunity.id),
    name: opportunity.name ?? "(no name)",
    stage,
    amount:
      Number.isFinite(amount) &&
      fieldText(entry, /^(?:amount|deal size|round size)$/iu) !== undefined
        ? { amount, currency: undefined }
        : undefined,
    closeDate: close?.slice(0, 10),
    open: stage === undefined || !closedStatus.test(stage),
    lastActivityAt,
    url: appLink("deal", opportunity.id),
    updatedAt: lastActivityAt,
    fields: {},
  };
}

function contactOf(
  person: z.infer<typeof v1PersonSchema>,
  companies: ReadonlyMap<number, string>
): CrmContact {
  const name = [person.first_name, person.last_name].filter(Boolean).join(" ");
  const email = person.primary_email ?? person.emails[0] ?? undefined;
  const companyId = person.organization_ids[0];
  return {
    kind: "contact",
    id: String(person.id),
    name: name === "" ? (email ?? "(no name)") : name,
    email,
    company: companyId === undefined ? undefined : companies.get(companyId),
    title: undefined,
    url: appLink("contact", person.id),
    updatedAt: instantOf(person.interaction_dates?.last_interaction_date),
  };
}

function companyOf(
  organization: z.infer<typeof v1OrganizationSchema>
): CrmCompany {
  return {
    kind: "company",
    id: String(organization.id),
    name: organization.name ?? "(no name)",
    domain: organization.domain ?? organization.domains[0] ?? undefined,
    url: appLink("company", organization.id),
    updatedAt: undefined,
  };
}

const idOf = (ref: CrmRecordRef) => {
  const id = Number(ref.id);
  if (!Number.isInteger(id) || id <= 0) {
    throw new PortError("connector.not_found", "Nothing by that id.");
  }
  return id;
};

/** A note as the last touch, where a record has one. */
function noteTouch(
  notes: readonly { readonly at: string; readonly body: string }[]
): CrmTouch | undefined {
  return notes[0]
    ? { kind: "note", at: notes[0].at, summary: notes[0].body.slice(0, 200) }
    : undefined;
}

/** The newer of a note and an email or meeting Affinity saw by itself. */
function newest(...touches: readonly (CrmTouch | undefined)[]) {
  return touches
    .filter((touch): touch is CrmTouch => touch !== undefined)
    .toSorted((left, right) => right.at.localeCompare(left.at))[0];
}

function interactionTouch(
  dates: z.infer<typeof v1PersonSchema>["interaction_dates"]
) {
  const email = instantOf(dates?.last_email_date);
  const event = instantOf(dates?.last_event_date);
  return newest(
    email ? { kind: "email", at: email, summary: "an email" } : undefined,
    event ? { kind: "meeting", at: event, summary: "a meeting" } : undefined
  );
}

/** A write a key could make, which this adapter does not (IV3). */
const notHere = (what: string) =>
  Promise.reject(
    new PortError("connector.unsupported", `Affinity is not ${what} from here.`)
  );

export function createAffinityCrmPort(deps: AdapterDeps): CrmPort {
  const get = <T>(
    access: ConnectorAccess,
    path: string,
    schema: z.ZodType<T>,
    ctl: Ctl
  ) => call(deps, access, path, ctl, schema);

  const personV1 = (access: ConnectorAccess, id: number, ctl: Ctl) =>
    get(
      access,
      `/persons/${String(id)}?with_interaction_dates=true`,
      v1PersonSchema,
      ctl
    );
  const organizationV1 = (access: ConnectorAccess, id: number, ctl: Ctl) =>
    get(
      access,
      `/organizations/${String(id)}?with_interaction_dates=true`,
      v1OrganizationSchema,
      ctl
    );
  const opportunityV1 = (access: ConnectorAccess, id: number, ctl: Ctl) =>
    get(access, `/opportunities/${String(id)}`, v1OpportunitySchema, ctl);

  const companyNames = async (
    access: ConnectorAccess,
    ids: readonly number[],
    ctl: Ctl
  ) =>
    new Map(
      await boundedAll(
        [...new Set(ids)],
        (deps.vendorCalls ?? vendorCallDefaults).inFlight,
        async (id) => {
          const organization = await organizationV1(access, id, ctl).catch(
            () => undefined
          );
          return [id, organization?.name ?? ""] as const;
        }
      )
    );

  /** Every entry of a list, following its pages. */
  const entriesOf = async (
    access: ConnectorAccess,
    listId: number,
    ctl: Ctl
  ) => {
    const entries: Entry[] = [];
    let path: string | undefined =
      `/v2/lists/${String(listId)}/list-entries?limit=100`;
    /* oxlint-disable eslint/no-await-in-loop -- Pages follow one another. */
    for (let page = 0; path !== undefined && page < 10; page += 1) {
      const read: z.infer<typeof entryPageSchema> = await get(
        access,
        path,
        entryPageSchema,
        ctl
      );
      entries.push(
        ...read.data.filter((entry: Entry) => entry.type === "opportunity")
      );
      const next: string | null | undefined = read.pagination?.nextUrl;
      path = next ? new URL(next).pathname + new URL(next).search : undefined;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return entries;
  };

  /** The opportunity lists the key can see. */
  const opportunityLists = async (access: ConnectorAccess, ctl: Ctl) =>
    (await get(access, "/v2/lists?limit=100", listPageSchema, ctl)).data
      .filter((list) => list.type === undefined || list.type === "opportunity")
      .map((list) => list.id);

  const entryFor = async (
    access: ConnectorAccess,
    opportunity: z.infer<typeof v1OpportunitySchema>,
    ctl: Ctl
  ) => {
    const listId = opportunity.list_entries[0]?.list_id;
    if (listId === undefined) return undefined;
    const entries = await entriesOf(access, listId, ctl);
    return entries.find((entry) => entry.entity.id === opportunity.id);
  };

  const notesOf = async (
    access: ConnectorAccess,
    kind: CrmRecordKind,
    id: number,
    limit: number,
    ctl: Ctl
  ) => {
    const area =
      kind === "contact"
        ? "persons"
        : kind === "company"
          ? "companies"
          : "opportunities";
    const page = await get(
      access,
      `/v2/${area}/${String(id)}/notes?limit=${String(Math.max(1, limit))}`,
      notePageSchema,
      ctl
    );
    return page.data
      .flatMap((note) => {
        const at = instantOf(note.createdAt);
        return at
          ? [{ id: String(note.id), at, body: plainOf(note.content?.html) }]
          : [];
      })
      .toSorted((left, right) => right.at.localeCompare(left.at));
  };

  /** Every open deal on the key's opportunity lists, with its entry. */
  const openDeals = async (access: ConnectorAccess, ctl: Ctl) => {
    const lists = await opportunityLists(access, ctl);
    const entries = (
      await boundedAll(
        lists,
        (deps.vendorCalls ?? vendorCallDefaults).inFlight,
        (list) => entriesOf(access, list, ctl)
      )
    ).flat();
    return entries
      .map((entry) => ({ entry, deal: dealOf(entry.entity, entry) }))
      .filter(({ deal }) => deal.open);
  };

  return {
    async find({ access, text, kinds, maxResults }, ctl) {
      const term = encodeURIComponent(text);
      const size = String(maxResults);
      const found: CrmRecord[] = [];
      await Promise.all(
        kinds.map(async (kind) => {
          if (kind === "contact") {
            const page = await get(
              access,
              `/persons?term=${term}&page_size=${size}`,
              personSearchSchema,
              ctl
            );
            const names = await companyNames(
              access,
              page.persons.flatMap((person) =>
                person.organization_ids.slice(0, 1)
              ),
              ctl
            );
            found.push(
              ...page.persons.map((person) => contactOf(person, names))
            );
          } else if (kind === "company") {
            const page = await get(
              access,
              `/organizations?term=${term}&page_size=${size}`,
              organizationSearchSchema,
              ctl
            );
            found.push(...page.organizations.map(companyOf));
          } else {
            const page = await get(
              access,
              `/opportunities?term=${term}&page_size=${size}`,
              opportunitySearchSchema,
              ctl
            );
            const deals = await boundedAll(
              page.opportunities,
              (deps.vendorCalls ?? vendorCallDefaults).inFlight,
              async (opportunity) =>
                dealOf(opportunity, await entryFor(access, opportunity, ctl))
            );
            found.push(...deals);
          }
        })
      );
      return found.slice(0, maxResults);
    },

    async read({ access, record: ref, maxNotes }, ctl) {
      const id = idOf(ref);
      const notes =
        maxNotes > 0 || ref.kind === "deal"
          ? await notesOf(access, ref.kind, id, Math.max(maxNotes, 1), ctl)
          : [];
      if (ref.kind === "contact") {
        const person = await personV1(access, id, ctl);
        const names = await companyNames(access, person.organization_ids, ctl);
        const opportunities = await boundedAll(
          person.opportunity_ids.slice(0, 10),
          (deps.vendorCalls ?? vendorCallDefaults).inFlight,
          (one) => opportunityV1(access, one, ctl)
        );
        return {
          record: contactOf(person, names),
          related: [
            ...[...names.entries()].map(([companyId, name]) => ({
              kind: "company" as const,
              id: String(companyId),
              name,
              domain: undefined,
              url: appLink("company", companyId),
              updatedAt: undefined,
            })),
            ...opportunities.map((opportunity) =>
              dealOf(opportunity, undefined)
            ),
          ],
          notes: notes.slice(0, maxNotes),
          openTasks: [],
          lastTouch: newest(
            noteTouch(notes),
            interactionTouch(person.interaction_dates)
          ),
          writableFields: [],
        };
      }
      if (ref.kind === "company") {
        const organization = await organizationV1(access, id, ctl);
        const people = await boundedAll(
          organization.person_ids.slice(0, 10),
          (deps.vendorCalls ?? vendorCallDefaults).inFlight,
          (one) => personV1(access, one, ctl)
        );
        const names = new Map([[organization.id, organization.name ?? ""]]);
        return {
          record: companyOf(organization),
          related: people.map((person) => contactOf(person, names)),
          notes: notes.slice(0, maxNotes),
          openTasks: [],
          lastTouch: newest(
            noteTouch(notes),
            interactionTouch(organization.interaction_dates)
          ),
          writableFields: [],
        };
      }
      const opportunity = await opportunityV1(access, id, ctl);
      const [entry, people, organizations] = await Promise.all([
        entryFor(access, opportunity, ctl),
        boundedAll(
          opportunity.person_ids.slice(0, 10),
          (deps.vendorCalls ?? vendorCallDefaults).inFlight,
          (one) => personV1(access, one, ctl)
        ),
        boundedAll(
          opportunity.organization_ids.slice(0, 5),
          (deps.vendorCalls ?? vendorCallDefaults).inFlight,
          (one) => organizationV1(access, one, ctl)
        ),
      ]);
      const names = new Map(
        organizations.map((organization) => [
          organization.id,
          organization.name ?? "",
        ])
      );
      const touch = noteTouch(notes);
      return {
        record: dealOf(opportunity, entry, touch?.at),
        related: [
          ...people.map((person) => contactOf(person, names)),
          ...organizations.map(companyOf),
        ],
        notes: notes.slice(0, maxNotes),
        openTasks: [],
        lastTouch: touch,
        writableFields: [],
      };
    },

    async quietDeals({ access, quietSince, maxResults }, ctl) {
      const open = await openDeals(access, ctl);
      // Every open deal's notes, a few at a time for one account (GRL1).
      const touched = await boundedAll(
        open,
        (deps.vendorCalls ?? vendorCallDefaults).inFlight,
        async ({ deal }) => ({
          deal,
          touch: noteTouch(
            await notesOf(access, "deal", Number(deal.id), notesRead, ctl)
          ),
        })
      );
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

    // Affinity keeps no change time on a list entry this reads, so a deal moved when a note was
    // logged on it since then (IV3): the brief's "deals that moved" on Affinity.
    async changedDeals({ access, since, maxResults }, ctl) {
      const open = await openDeals(access, ctl);
      const touched = await boundedAll(
        open,
        (deps.vendorCalls ?? vendorCallDefaults).inFlight,
        async ({ deal }) => {
          const touch = noteTouch(
            await notesOf(access, "deal", Number(deal.id), 1, ctl)
          );
          return Object.assign({}, deal, {
            lastActivityAt: touch?.at,
            updatedAt: touch?.at,
          });
        }
      );
      return touched
        .filter((deal) => (deal.updatedAt ?? "") >= since)
        .toSorted((left, right) =>
          (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "")
        )
        .slice(0, maxResults);
    },

    update: () => notHere("changed"),
    addTask: () => notHere("given tasks"),
    createContact: () => notHere("given new records"),
    // Lists, due tasks and leads are read on HubSpot and Salesforce alone for now (DCRM6).
    listDeals: () => notHere("listing deals by filter"),
    dueTasks: () => notHere("listing tasks"),
    leads: () => notHere("keeping leads"),

    async logNote({ access, on, body, at }, ctl) {
      const ids = (kind: CrmRecordKind) =>
        on.filter((ref) => ref.kind === kind).map((ref) => idOf(ref));
      const persons = ids("contact");
      const organizations = ids("company");
      const opportunities = ids("deal");
      if (persons.length + organizations.length + opportunities.length === 0) {
        throw new PortError("crm.no_record", "A note needs a record to go on.");
      }

      const made = await call(deps, access, "/notes", ctl, madeNoteSchema, {
        method: "POST",
        body: {
          content: body,
          person_ids: persons,
          organization_ids: organizations,
          opportunity_ids: opportunities,
          created_at: at,
        },
      });
      return { id: String(made.id) };
    },
  };
}
