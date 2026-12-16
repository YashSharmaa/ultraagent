/**
 * Affinity in its own wire format, in memory, so the real adapters parse real bytes. One API key
 * per user, sent as a bearer token to both of Affinity's versions: API v2 (`/v2/auth/whoami`, a
 * person, a company and an opportunity by id, their notes, the lists and a list's entries with
 * their fields as typed values) and API v1 (search by `term` over persons, organizations and
 * opportunities, a record by id with its interaction dates, and `POST /notes`). Errors come back
 * as Affinity sends them, and a 429 can be planted. Nothing here reaches Affinity. The shapes come
 * from Affinity's v2 OpenAPI document and its v1 reference (retrieved 2026-11-10).
 */
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";

interface WireRequestLike {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface FakeAffinitySeed {
  readonly user?: {
    readonly firstName: string;
    readonly lastName: string;
    readonly email: string;
  };
  readonly tenant?: string;
  readonly persons?: readonly {
    readonly id: number;
    readonly firstName: string;
    readonly lastName?: string;
    readonly email?: string;
    readonly organizationIds?: readonly number[];
    readonly lastEmailAt?: string;
    readonly lastEventAt?: string;
  }[];
  readonly organizations?: readonly {
    readonly id: number;
    readonly name: string;
    readonly domain?: string;
  }[];
  readonly opportunities?: readonly {
    readonly id: number;
    readonly name: string;
    readonly listId: number;
    readonly status: string;
    readonly amount?: number;
    readonly closeDate?: string;
    readonly personIds?: readonly number[];
    readonly organizationIds?: readonly number[];
  }[];
  readonly lists?: readonly { readonly id: number; readonly name: string }[];
  readonly notes?: readonly {
    readonly id: number;
    readonly content: string;
    readonly createdAt: string;
    readonly personIds?: readonly number[];
    readonly organizationIds?: readonly number[];
    readonly opportunityIds?: readonly number[];
  }[];
}

type SeedPerson = NonNullable<FakeAffinitySeed["persons"]>[number];
type SeedOpportunity = NonNullable<FakeAffinitySeed["opportunities"]>[number];

interface FakeNote {
  readonly id: number;
  readonly content: string;
  readonly createdAt: string;
  readonly personIds: readonly number[];
  readonly organizationIds: readonly number[];
  readonly opportunityIds: readonly number[];
}

export interface FakeAffinityWrite {
  readonly method: string;
  readonly path: string;
  readonly body: string;
}

const statusRanks = new Map([
  ["New", 0],
  ["Contacted", 1],
  ["Diligence", 2],
  ["Closed Won", 3],
  ["Passed", 4],
]);

function json(status: number, body: JsonValue) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** v2's errors are a list; v1's a message. Both are what a client reads a status from. */
function v2Error(status: number, code: string, message: string) {
  return json(status, { errors: [{ code, message }] });
}

const noteBodySchema = z.looseObject({
  content: z.string().min(1),
  person_ids: z.array(z.number()).optional(),
  organization_ids: z.array(z.number()).optional(),
  opportunity_ids: z.array(z.number()).optional(),
  created_at: z.string().optional(),
  type: z.number().optional(),
});

export class FakeAffinity {
  readonly #key: string;
  readonly #seed: Required<Omit<FakeAffinitySeed, "notes">>;
  readonly #notes: FakeNote[] = [];
  #rateLimits = 0;
  /** Every request, as method and path. */
  readonly hits: string[] = [];
  /** Every call that changed something. */
  readonly writes: FakeAffinityWrite[] = [];

  constructor(key: string, seed: FakeAffinitySeed = {}) {
    this.#key = key;
    this.#seed = {
      user: seed.user ?? {
        firstName: "Ana",
        lastName: "Gomez",
        email: "ana@seedfund.example",
      },
      tenant: seed.tenant ?? "Seed Fund",
      persons: seed.persons ?? [],
      organizations: seed.organizations ?? [],
      opportunities: seed.opportunities ?? [],
      lists: seed.lists ?? [{ id: 9001, name: "Deal flow" }],
    };
    for (const note of seed.notes ?? []) {
      this.#notes.push({
        id: note.id,
        content: note.content,
        createdAt: note.createdAt,
        personIds: note.personIds ?? [],
        organizationIds: note.organizationIds ?? [],
        opportunityIds: note.opportunityIds ?? [],
      });
    }
  }

  /** The next N calls answer 429, as Affinity's per-minute limit does. */
  rateLimitNext(count: number) {
    this.#rateLimits = count;
  }

  notesOf(kind: "person" | "organization" | "opportunity", id: number) {
    return this.#notes.filter((note) =>
      (kind === "person"
        ? note.personIds
        : kind === "organization"
          ? note.organizationIds
          : note.opportunityIds
      ).includes(id)
    );
  }

  async handle(request: Request): Promise<Response> {
    return this.handleWire({
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body: await request.text(),
    });
  }

  #holdsKey(headers: Readonly<Record<string, string>>) {
    const said = headers.authorization ?? headers.Authorization ?? "";
    if (said === `Bearer ${this.#key}`) return true;
    // v1 also takes the key as a basic password with no user name.
    const basic = /^Basic (.+)$/u.exec(said)?.[1];
    return (
      basic !== undefined &&
      Buffer.from(basic, "base64").toString("utf8") === `:${this.#key}`
    );
  }

  handleWire(request: WireRequestLike): Response {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    this.hits.push(`${method} ${url.pathname}`);
    if (this.#rateLimits > 0) {
      this.#rateLimits -= 1;
      return new Response(
        JSON.stringify({
          errors: [{ code: "rate-limit", message: "Rate limit exceeded" }],
        }),
        {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "1" },
        }
      );
    }
    if (!this.#holdsKey(request.headers)) {
      return url.pathname.startsWith("/v2/")
        ? v2Error(401, "unauthorized", "Missing or invalid API key")
        : json(401, { message: "Unauthorized" });
    }
    return url.pathname.startsWith("/v2/")
      ? this.#v2(url, method)
      : this.#v1(url, method, request.body);
  }

  #person(id: number) {
    return this.#seed.persons.find((person) => person.id === id);
  }

  #organization(id: number) {
    return this.#seed.organizations.find(
      (organization) => organization.id === id
    );
  }

  #opportunity(id: number) {
    return this.#seed.opportunities.find(
      (opportunity) => opportunity.id === id
    );
  }

  #noteWire(note: FakeNote) {
    return {
      id: note.id,
      type: "entities",
      content: {
        html: `<p>${note.content
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")}</p>`,
      },
      creator: {
        id: 1,
        firstName: this.#seed.user.firstName,
        lastName: this.#seed.user.lastName,
        primaryEmailAddress: this.#seed.user.email,
        type: "internal",
      },
      mentions: [],
      createdAt: note.createdAt,
      updatedAt: null,
    };
  }

  #paged(data: JsonValue[]) {
    return json(200, { data, pagination: { prevUrl: null, nextUrl: null } });
  }

  #v2(url: URL, method: string) {
    if (method !== "GET")
      return v2Error(405, "method-not-allowed", "Read only.");
    const parts = url.pathname.split("/").filter(Boolean);
    const limit = Number(url.searchParams.get("limit") ?? "20");
    if (url.pathname === "/v2/auth/whoami") {
      return json(200, {
        tenant: { id: 1, name: this.#seed.tenant, subdomain: "seedfund" },
        user: {
          id: 1,
          firstName: this.#seed.user.firstName,
          lastName: this.#seed.user.lastName,
          emailAddress: this.#seed.user.email,
        },
        grant: {
          type: "api-key",
          scopes: ["api"],
          createdAt: "2026-11-01T00:00:00Z",
        },
      });
    }
    if (url.pathname === "/v2/lists") {
      return this.#paged(
        this.#seed.lists.map((list) => ({
          id: list.id,
          name: list.name,
          creatorId: 1,
          ownerId: 1,
          isPublic: true,
          type: "opportunity",
        }))
      );
    }
    if (parts[1] === "lists" && parts[3] === "list-entries") {
      const listId = Number(parts[2]);
      return this.#paged(
        this.#seed.opportunities
          .filter((opportunity) => opportunity.listId === listId)
          .map((opportunity) => ({
            id: opportunity.id + 50_000,
            type: "opportunity",
            listId,
            createdAt: "2026-09-01T00:00:00Z",
            creatorId: 1,
            entity: {
              id: opportunity.id,
              name: opportunity.name,
              listId,
              fields: [
                {
                  id: "field-1001",
                  name: "Status",
                  type: "list",
                  enrichmentSource: null,
                  value: {
                    type: "ranked-dropdown",
                    data: {
                      dropdownOptionId:
                        70 + (statusRanks.get(opportunity.status) ?? 0),
                      text: opportunity.status,
                      rank: statusRanks.get(opportunity.status) ?? 0,
                      color: null,
                    },
                  },
                },
                {
                  id: "field-1002",
                  name: "Amount",
                  type: "list",
                  enrichmentSource: null,
                  value: { type: "number", data: opportunity.amount ?? null },
                },
                {
                  id: "field-1003",
                  name: "Close Date",
                  type: "list",
                  enrichmentSource: null,
                  value: {
                    type: "datetime",
                    data: opportunity.closeDate
                      ? `${opportunity.closeDate}T00:00:00Z`
                      : null,
                  },
                },
              ],
            },
          }))
      );
    }
    const id = Number(parts[2]);
    if (parts[1] === "persons" && parts[3] === "notes") {
      return this.#paged(
        this.notesOf("person", id)
          .slice(0, limit)
          .map((note) => this.#noteWire(note))
      );
    }
    if (parts[1] === "companies" && parts[3] === "notes") {
      return this.#paged(
        this.notesOf("organization", id)
          .slice(0, limit)
          .map((note) => this.#noteWire(note))
      );
    }
    if (parts[1] === "opportunities" && parts[3] === "notes") {
      return this.#paged(
        this.notesOf("opportunity", id)
          .toSorted((left, right) =>
            right.createdAt.localeCompare(left.createdAt)
          )
          .slice(0, limit)
          .map((note) => this.#noteWire(note))
      );
    }
    if (parts[1] === "persons" && parts.length === 3) {
      const person = this.#person(id);
      return person
        ? json(200, {
            id: person.id,
            firstName: person.firstName,
            lastName: person.lastName ?? null,
            primaryEmailAddress: person.email ?? null,
            emailAddresses: person.email ? [person.email] : [],
            type: "external",
            fields: [],
          })
        : v2Error(404, "not-found", "Person not found");
    }
    if (parts[1] === "companies" && parts.length === 3) {
      const organization = this.#organization(id);
      return organization
        ? json(200, {
            id: organization.id,
            name: organization.name,
            domain: organization.domain ?? null,
            domains: organization.domain ? [organization.domain] : [],
            isGlobal: false,
            fields: [],
          })
        : v2Error(404, "not-found", "Company not found");
    }
    if (parts[1] === "opportunities" && parts.length === 3) {
      const opportunity = this.#opportunity(id);
      return opportunity
        ? json(200, {
            id: opportunity.id,
            name: opportunity.name,
            listId: opportunity.listId,
          })
        : v2Error(404, "not-found", "Opportunity not found");
    }
    return v2Error(404, "not-found", "Not found");
  }

  #v1Person(person: SeedPerson, dates: boolean) {
    const base = {
      id: person.id,
      type: 0,
      first_name: person.firstName,
      last_name: person.lastName ?? "",
      primary_email: person.email ?? null,
      emails: person.email ? [person.email] : [],
      organization_ids: [...(person.organizationIds ?? [])],
      opportunity_ids: this.#seed.opportunities
        .filter((opportunity) => opportunity.personIds?.includes(person.id))
        .map((opportunity) => opportunity.id),
    };
    if (!dates) return base;
    return {
      ...base,
      interaction_dates: {
        first_email_date: null,
        last_email_date: person.lastEmailAt ?? null,
        last_event_date: person.lastEventAt ?? null,
        last_interaction_date: person.lastEmailAt ?? person.lastEventAt ?? null,
        next_event_date: null,
      },
    };
  }

  #v1(url: URL, method: string, body: string) {
    const parts = url.pathname.split("/").filter(Boolean);
    const term = (url.searchParams.get("term") ?? "").toLowerCase();
    const size = Number(url.searchParams.get("page_size") ?? "10");
    const dates = url.searchParams.get("with_interaction_dates") === "true";
    if (parts[0] === "notes" && method === "POST") {
      const parsed = noteBodySchema.safeParse(JSON.parse(body || "{}"));
      if (!parsed.success) return json(422, { message: "content is required" });
      const note = parsed.data;
      const ids = [
        ...(note.person_ids ?? []).map((id) => this.#person(id)),
        ...(note.organization_ids ?? []).map((id) => this.#organization(id)),
        ...(note.opportunity_ids ?? []).map((id) => this.#opportunity(id)),
      ];
      if (ids.length === 0) {
        return json(422, {
          message:
            "At least one person_id, organization_id, opportunity_id or parent_id must be specified",
        });
      }
      if (ids.some((found) => found === undefined)) {
        return json(404, { message: "Entity not found" });
      }
      const made: FakeNote = {
        id: 7000 + this.#notes.length + 1,
        content: note.content,
        createdAt: note.created_at ?? new Date().toISOString(),
        personIds: note.person_ids ?? [],
        organizationIds: note.organization_ids ?? [],
        opportunityIds: note.opportunity_ids ?? [],
      };
      this.#notes.push(made);
      this.writes.push({ method, path: url.pathname, body });
      return json(200, {
        id: made.id,
        creator_id: 1,
        person_ids: [...made.personIds],
        associated_person_ids: [...made.personIds],
        interaction_person_ids: [],
        interaction_id: null,
        interaction_type: null,
        is_meeting: false,
        mentioned_person_ids: [],
        organization_ids: [...made.organizationIds],
        opportunity_ids: [...made.opportunityIds],
        parent_id: null,
        content: made.content,
        type: 0,
        created_at: made.createdAt,
        updated_at: null,
      });
    }
    if (method !== "GET") return json(405, { message: "Method not allowed" });
    if (parts[0] === "persons" && parts.length === 1) {
      return json(200, {
        persons: this.#seed.persons
          .filter((person) =>
            [person.firstName, person.lastName ?? "", person.email ?? ""]
              .join(" ")
              .toLowerCase()
              .includes(term)
          )
          .slice(0, size)
          .map((person) => this.#v1Person(person, false)),
        next_page_token: null,
      });
    }
    if (parts[0] === "organizations" && parts.length === 1) {
      return json(200, {
        organizations: this.#seed.organizations
          .filter((organization) =>
            `${organization.name} ${organization.domain ?? ""}`
              .toLowerCase()
              .includes(term)
          )
          .slice(0, size)
          .map((organization) => ({
            id: organization.id,
            name: organization.name,
            domain: organization.domain ?? null,
            domains: organization.domain ? [organization.domain] : [],
            global: false,
          })),
        next_page_token: null,
      });
    }
    if (parts[0] === "opportunities" && parts.length === 1) {
      return json(200, {
        opportunities: this.#seed.opportunities
          .filter((opportunity) =>
            opportunity.name.toLowerCase().includes(term)
          )
          .slice(0, size)
          .map((opportunity) => this.#v1Opportunity(opportunity)),
        next_page_token: null,
      });
    }
    const id = Number(parts[1]);
    if (parts[0] === "persons") {
      const person = this.#person(id);
      return person
        ? json(200, this.#v1Person(person, dates))
        : json(404, { message: "Not found" });
    }
    if (parts[0] === "organizations") {
      const organization = this.#organization(id);
      if (!organization) return json(404, { message: "Not found" });
      return json(200, {
        id: organization.id,
        name: organization.name,
        domain: organization.domain ?? null,
        domains: organization.domain ? [organization.domain] : [],
        global: false,
        person_ids: this.#seed.persons
          .filter((person) => person.organizationIds?.includes(organization.id))
          .map((person) => person.id),
        opportunity_ids: this.#seed.opportunities
          .filter((opportunity) =>
            opportunity.organizationIds?.includes(organization.id)
          )
          .map((opportunity) => opportunity.id),
        interaction_dates: dates
          ? {
              last_email_date: null,
              last_event_date: null,
              last_interaction_date: null,
            }
          : null,
      });
    }
    if (parts[0] === "opportunities") {
      const opportunity = this.#opportunity(id);
      return opportunity
        ? json(200, this.#v1Opportunity(opportunity))
        : json(404, { message: "Not found" });
    }
    return json(404, { message: "Not found" });
  }

  #v1Opportunity(opportunity: SeedOpportunity) {
    return {
      id: opportunity.id,
      name: opportunity.name,
      person_ids: [...(opportunity.personIds ?? [])],
      organization_ids: [...(opportunity.organizationIds ?? [])],
      list_entries: [
        {
          id: opportunity.id + 50_000,
          list_id: opportunity.listId,
          creator_id: 1,
          entity_id: opportunity.id,
          created_at: "2026-09-01T00:00:00Z",
        },
      ],
    };
  }
}
