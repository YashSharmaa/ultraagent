/**
 * HubSpot in its own wire format, in memory, so the real adapters parse real bytes: OAuth's
 * date-versioned token, revoke and introspect endpoints (form-encoded), objects v3 (`search` with
 * `query` or `filterGroups`, `batch/read`, a single read with `associations`, `PATCH` and create
 * with HubSpot-defined association type ids), associations v4 (one record's, and `batch/read`),
 * properties, deal pipelines and account info. Errors come back as HubSpot sends them, a 409 on
 * a contact's email names the existing id, and a 429 can be planted. Nothing here reaches
 * HubSpot. The shapes come from developers.hubspot.com (retrieved 2026-11-09).
 *
 * Marketing (B2HSM, DMKT): lists searched a page at a time with their size and edit history
 * (`/crm/lists/2026-09`), marketing emails filtered by date and paged, with their stats, a period's
 * `statistics/list` summed from the emails sent in it, and a create (`/marketing/emails/2026-09`),
 * campaigns paged and named, with their assets a kind at a time and their `reports/metrics`
 * (`/marketing/campaigns/2026-09`), and forms with their submissions newest first, 50 a page at
 * most (`/marketing/v3/forms`, `/form-integrations/v1/submissions`), each
 * behind the scope HubSpot's reference names (retrieved 2026-11-21). On a plan without Marketing
 * Hub Professional (`plan: "free"`), HubSpot's consent keeps no campaign or email scope, so those
 * calls answer 403 `MISSING_SCOPES` as HubSpot does. Publish, website pages and blogs are not
 * routed: a request there is a 404 the tests can see in `hits`.
 */
import { z } from "zod";
import type { JsonObject, JsonValue } from "@core/control-plane/types";

const fakeObjectTypes = [
  "contacts",
  "companies",
  "deals",
  "notes",
  "tasks",
  "emails",
  "calls",
  "meetings",
] as const;

export type FakeObjectType = (typeof fakeObjectTypes)[number];

const objectTypeOf = (value: string | undefined) =>
  fakeObjectTypes.find((type) => type === value);

export interface FakeHubspotObject {
  readonly id: string;
  readonly type: FakeObjectType;
  readonly properties: Record<string, string>;
}

interface FakeProperty {
  readonly name: string;
  readonly label: string;
  readonly type: string;
  readonly options?: readonly {
    readonly label: string;
    readonly value: string;
  }[];
}

export interface FakeHubspotSeed {
  readonly objects: readonly {
    readonly id: string;
    readonly type: FakeObjectType;
    readonly properties: Readonly<Record<string, string>>;
  }[];
  /** Both ways, by type and id: `deals:401` with `contacts:301`. */
  readonly links: readonly (readonly [string, string])[];
  /** Custom properties beyond HubSpot's own, per object type. */
  readonly customProperties?: Readonly<
    Partial<Record<FakeObjectType, readonly FakeProperty[]>>
  >;
  /** The marketing side, as HubSpot's 2026-09 and legacy form APIs answer for it. */
  readonly marketing?: FakeMarketingSeed;
  /** The account's owners, as the owners API lists them, behind `crm.objects.owners.read`. */
  readonly owners?: readonly FakeHubspotOwner[];
}

export interface FakeHubspotOwner {
  readonly id: string;
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
}

export interface FakeMarketingSeed {
  /** `free` grants no campaign or marketing email scope, whatever the link asked for. */
  readonly plan?: "free" | "pro";
  readonly lists?: readonly {
    readonly listId: string;
    readonly name: string;
    readonly size: number;
    readonly processingType: "DYNAMIC" | "MANUAL" | "SNAPSHOT";
    /** HubSpot's `hs_last_record_added_at`, epoch ms as a string the way it shows them. */
    readonly lastAddedAt?: string;
    /** The size history and the edits, as `size-and-edits-history/between` answers. */
    readonly history?: {
      readonly sizes: readonly {
        readonly timestamp: string;
        readonly size: number;
      }[];
      readonly edits: readonly string[];
    };
  }[];
  readonly emails?: readonly {
    readonly id: string;
    readonly name: string;
    readonly subject: string;
    readonly state: string;
    readonly updatedAt: string;
    /** When it went out; a published email without one went out at `updatedAt`. */
    readonly publishedAt?: string;
    readonly counters?: Readonly<Record<string, number>>;
  }[];
  readonly campaigns?: readonly {
    readonly id: string;
    readonly name: string;
    readonly status: string;
    readonly startDate?: string;
    readonly endDate?: string;
    readonly assets?: Readonly<
      Record<
        string,
        readonly {
          readonly id: string;
          readonly name: string;
          readonly metrics?: Readonly<Record<string, number>>;
        }[]
      >
    >;
    /** What `reports/metrics` answers for it. */
    readonly results?: {
      readonly sessions: number;
      readonly newContactsFirstTouch: number;
      readonly newContactsLastTouch: number;
      readonly influencedContacts: number;
    };
  }[];
  readonly forms?: readonly {
    readonly id: string;
    readonly name: string;
    readonly updatedAt: string;
    readonly submissions?: readonly {
      readonly submittedAt: number;
      readonly values: readonly {
        readonly name: string;
        readonly value: string;
      }[];
    }[];
  }[];
  /** A create that names `content.widgets` is refused with a 400, as an unknown module would be. */
  readonly refusesWidgets?: boolean;
}

/** The scopes a plan without Marketing Hub Professional is never granted. */
const proOnlyScopes: ReadonlySet<string> = new Set([
  "content",
  "marketing.campaigns.read",
  "marketing.email.read",
  "marketing.email.write",
]);

const marketingEmailScopes = [
  "marketing.email.read",
  "marketing.email.write",
  "content",
] as const;

/** A page's answer, with HubSpot's cursor to the next one where there is one. */
function withNext(body: JsonObject, next: string | undefined): JsonObject {
  if (next !== undefined) body.paging = { next: { after: next } };
  return body;
}

/** When a seeded email went out: its own time, or a published one's last change. */
function sentAtOf(email: NonNullable<FakeMarketingSeed["emails"]>[number]) {
  if (email.publishedAt) return email.publishedAt;
  return email.state === "PUBLISHED" ? email.updatedAt : undefined;
}

const listSearchSchema = z.object({
  query: z.string().optional(),
  count: z.number().optional(),
  offset: z.number().optional(),
});

export interface FakeHubspotWrite {
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly at: number;
}

interface WireRequestLike {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const stages = [
  { id: "appointmentscheduled", label: "Appointment scheduled" },
  { id: "qualifiedtobuy", label: "Qualified to buy" },
  { id: "presentationscheduled", label: "Presentation scheduled" },
  { id: "decisionmakerboughtin", label: "Decision maker bought-in" },
  { id: "contractsent", label: "Proposal" },
  { id: "closedwon", label: "Closed won" },
  { id: "closedlost", label: "Closed lost" },
] as const;

/** HubSpot's own fields per type, as its properties API lists them. */
const ownProperties: ReadonlyMap<string, readonly FakeProperty[]> = new Map([
  [
    "contacts",
    [
      { name: "firstname", label: "First name", type: "string" },
      { name: "lastname", label: "Last name", type: "string" },
      { name: "email", label: "Email", type: "string" },
      { name: "company", label: "Company name", type: "string" },
      { name: "jobtitle", label: "Job title", type: "string" },
    ],
  ],
  [
    "companies",
    [
      { name: "name", label: "Company name", type: "string" },
      { name: "domain", label: "Company domain name", type: "string" },
    ],
  ],
  [
    "deals",
    [
      { name: "dealname", label: "Deal name", type: "string" },
      { name: "amount", label: "Amount", type: "number" },
      { name: "closedate", label: "Close date", type: "datetime" },
      {
        name: "dealstage",
        label: "Deal stage",
        type: "enumeration",
        options: stages.map((stage) => ({
          label: stage.label,
          value: stage.id,
        })),
      },
      { name: "pipeline", label: "Pipeline", type: "enumeration" },
    ],
  ],
]);

/** The association type ids the adapter must send, by what links to what. */
const associationTypes: ReadonlyMap<string, number> = new Map([
  ["notes:contacts", 202],
  ["notes:companies", 190],
  ["notes:deals", 214],
  ["tasks:contacts", 204],
  ["tasks:companies", 192],
  ["tasks:deals", 216],
]);

const scalar = z
  .union([z.string(), z.number(), z.boolean()])
  .transform((value) => String(value));

const filterSchema = z.object({
  propertyName: z.string(),
  operator: z.string(),
  value: scalar.optional(),
  highValue: scalar.optional(),
  values: z.array(scalar).optional(),
});

const searchBodySchema = z.object({
  query: z.string().optional(),
  filterGroups: z
    .array(z.object({ filters: z.array(filterSchema) }))
    .default([]),
  sorts: z
    .array(z.object({ propertyName: z.string(), direction: z.string() }))
    .default([]),
  properties: z.array(z.string()).default([]),
  limit: z.number().default(10),
  after: z.string().optional(),
});

const batchBodySchema = z.object({
  inputs: z.array(z.object({ id: scalar })).default([]),
  properties: z.array(z.string()).default([]),
});

const createBodySchema = z.object({
  properties: z.record(z.string(), scalar).default({}),
  associations: z
    .array(
      z.object({
        to: z.object({ id: scalar }),
        types: z.array(
          z.object({
            associationCategory: z.string(),
            associationTypeId: z.number(),
          })
        ),
      })
    )
    .default([]),
});

const patchBodySchema = z.object({
  properties: z.record(z.string(), scalar).default({}),
});

function json(status: number, body: JsonValue) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A field as HubSpot's properties API lists it. */
function listedProperty(property: FakeProperty, hubspotDefined: boolean) {
  return {
    name: property.name,
    label: property.label,
    type: property.type,
    hubspotDefined,
    hidden: false,
    calculated: false,
    modificationMetadata: { readOnlyValue: false },
    options: (property.options ?? []).map((option) =>
      Object.assign({}, option)
    ),
  };
}

function hubspotError(status: number, category: string, message: string) {
  return json(status, {
    status: "error",
    message,
    correlationId: "00000000-0000-4000-8000-000000000000",
    category,
  });
}

const isClosed = (object: FakeHubspotObject) =>
  String(
    ["closedwon", "closedlost"].includes(object.properties.dealstage ?? "")
  );
/** A filter's value as HubSpot compares one: a number, or a time as epoch ms. */
const numberOf = (said: string) =>
  /^\d+(?:\.\d+)?$/u.test(said) ? Number(said) : Date.parse(said);

const isClosedWon = (object: FakeHubspotObject) =>
  String(object.properties.dealstage === "closedwon");

/** What HubSpot works out itself on a deal, as its search and reads answer it. */
const computedOf = (object: FakeHubspotObject, name: string) => {
  if (object.type !== "deals") return object.properties[name];
  if (name === "hs_is_closed") return isClosed(object);
  if (name === "hs_is_closed_won") return isClosedWon(object);
  return object.properties[name];
};

/** A fake HubSpot account, with its own records, tokens and every write it took. */
export class FakeHubspot {
  readonly #client: {
    readonly clientId: string;
    readonly clientSecret: string;
  };
  readonly #hubId: number;
  readonly #objects = new Map<string, FakeHubspotObject>();
  readonly #links = new Set<string>();
  readonly #custom: NonNullable<FakeHubspotSeed["customProperties"]>;
  readonly #marketing: FakeMarketingSeed;
  readonly #owners: readonly FakeHubspotOwner[];
  readonly #codes = new Map<string, { account: string; scopes: string[] }>();
  readonly #tokens = new Map<
    string,
    { account: string; scopes: string[]; refresh: boolean }
  >();
  #nextId = 9000;
  #rateLimits = 0;
  /** Every change that reached the account, in order. */
  readonly writes: FakeHubspotWrite[] = [];
  /** Every request, as method and path. */
  readonly hits: string[] = [];
  /** Refresh tokens taken back. */
  readonly revoked: string[] = [];

  constructor(
    client: {
      readonly clientId: string;
      readonly clientSecret: string;
      readonly hubId?: number;
    },
    seed?: FakeHubspotSeed
  ) {
    this.#client = client;
    this.#hubId = client.hubId ?? 4_500_123;
    this.#custom = seed?.customProperties ?? {};
    this.#marketing = seed?.marketing ?? {};
    this.#owners = seed?.owners ?? [];
    for (const object of seed?.objects ?? []) {
      this.#objects.set(this.#key(object.type, object.id), {
        id: object.id,
        type: object.type,
        properties: Object.assign({}, object.properties),
      });
    }
    for (const [left, right] of seed?.links ?? []) this.#link(left, right);
  }

  #key(type: string, id: string) {
    return `${type}:${id}`;
  }

  #link(left: string, right: string) {
    this.#links.add(`${left}|${right}`);
    this.#links.add(`${right}|${left}`);
  }

  /** The next N calls answer 429, as HubSpot's rate limit does. */
  rateLimitNext(count: number) {
    this.#rateLimits = count;
  }

  /** What the person agreeing on HubSpot's screen hands back: a code for these scopes. */
  consent(authorizeUrl: string, account = "person") {
    const url = new URL(authorizeUrl);
    const free = this.#marketing.plan === "free";
    const scopes = [
      ...(url.searchParams.get("scope") ?? "").split(" "),
      // HubSpot grants an optional scope only where the account's plan has it.
      ...(url.searchParams.get("optional_scope") ?? "")
        .split(" ")
        .filter((scope) => !(free && proOnlyScopes.has(scope))),
    ].filter(Boolean);
    const code = `hubspot-code-${String(this.#codes.size + 1)}`;
    this.#codes.set(code, { account, scopes });
    return { code, state: url.searchParams.get("state") ?? "" };
  }

  /** A record as it now stands. */
  object(type: FakeObjectType, id: string) {
    return this.#objects.get(this.#key(type, id));
  }

  /** Everything of one type, as it now stands. */
  objectsOf(type: FakeObjectType) {
    return [...this.#objects.values()].filter((object) => object.type === type);
  }

  /** Whether two records are linked. */
  linked(left: string, right: string) {
    return this.#links.has(`${left}|${right}`);
  }

  #issue(account: string, scopes: string[]) {
    const n = String(this.#tokens.size + 1);
    const access = `hubspot-fake-access-${n}-${account}`;
    const refresh = `hubspot-fake-refresh-${n}-${account}`;
    this.#tokens.set(access, { account, scopes, refresh: false });
    this.#tokens.set(refresh, { account, scopes, refresh: true });
    return { access, refresh };
  }

  #holder(authorization: string | undefined) {
    const held = this.#tokens.get(
      authorization?.replace(/^Bearer /u, "") ?? ""
    );
    return held && !held.refresh ? held : undefined;
  }

  #token(form: URLSearchParams) {
    if (
      form.get("client_id") !== this.#client.clientId ||
      form.get("client_secret") !== this.#client.clientSecret
    ) {
      return json(400, {
        status: "BAD_CLIENT_ID",
        message: "missing or invalid client_id",
        error: "invalid_client",
      });
    }
    const grant = form.get("grant_type");
    if (grant === "authorization_code") {
      const code = this.#codes.get(form.get("code") ?? "");
      if (!code || !form.get("code_verifier") || !form.get("redirect_uri")) {
        return json(400, {
          status: "BAD_AUTH_CODE",
          message: "missing or unknown auth code",
          error: "invalid_grant",
        });
      }
      this.#codes.delete(form.get("code") ?? "");
      const { access, refresh } = this.#issue(code.account, code.scopes);
      return json(200, {
        token_type: "bearer",
        access_token: access,
        refresh_token: refresh,
        expires_in: 1800,
        hub_id: this.#hubId,
        scopes: code.scopes,
        token_use: "access_token",
      });
    }
    if (grant === "refresh_token") {
      const held = this.#tokens.get(form.get("refresh_token") ?? "");
      if (!held?.refresh) {
        return json(400, {
          status: "BAD_REFRESH_TOKEN",
          message: "missing or unknown refresh token",
          error: "invalid_grant",
        });
      }
      const { access } = this.#issue(held.account, held.scopes);
      return json(200, {
        token_type: "bearer",
        access_token: access,
        refresh_token: form.get("refresh_token") ?? "",
        expires_in: 1800,
        hub_id: this.#hubId,
        scopes: held.scopes,
        token_use: "access_token",
      });
    }
    return json(400, {
      status: "BAD_GRANT_TYPE",
      error: "unsupported_grant_type",
    });
  }

  #revoke(form: URLSearchParams) {
    const token = form.get("token") ?? "";
    const held = this.#tokens.get(token);
    if (!held) return json(404, { status: "error", message: "not found" });
    this.revoked.push(token);
    for (const [key, value] of this.#tokens) {
      if (value.account === held.account) this.#tokens.delete(key);
    }
    return new Response(null, { status: 204 });
  }

  #properties(type: string) {
    const own = (ownProperties.get(type) ?? []).map((property) =>
      listedProperty(property, true)
    );
    const custom = (this.#custom[objectTypeOf(type) ?? "notes"] ?? []).map(
      (property) => listedProperty(property, false)
    );
    const calculated =
      type === "deals"
        ? [
            {
              name: "hs_is_closed",
              label: "Is closed",
              type: "bool",
              hubspotDefined: true,
              hidden: false,
              calculated: true,
              modificationMetadata: { readOnlyValue: true },
              options: [],
            },
          ]
        : [];
    return json(200, { results: [...own, ...custom, ...calculated] });
  }

  #shown(object: FakeHubspotObject, wanted: readonly string[]) {
    const properties: Record<string, string | null> = {};
    for (const name of wanted) {
      properties[name] = computedOf(object, name) ?? null;
    }
    properties.hs_object_id = object.id;
    return {
      id: object.id,
      properties,
      createdAt: "2026-10-01T09:00:00.000Z",
      updatedAt:
        object.properties.hs_lastmodifieddate ?? "2026-10-01T09:00:00.000Z",
      archived: false,
    };
  }

  #matches(object: FakeHubspotObject, filter: z.infer<typeof filterSchema>) {
    if (filter.propertyName.startsWith("associations.")) {
      const type = filter.propertyName.slice("associations.".length);
      const plural = type === "company" ? "companies" : `${type}s`;
      return this.linked(
        this.#key(object.type, object.id),
        this.#key(plural, filter.value ?? "")
      );
    }
    const value = computedOf(object, filter.propertyName);
    switch (filter.operator) {
      case "IN":
        // HubSpot wants a string property's values in lower case.
        return (filter.values ?? []).some((one) => one === value);
      case "BETWEEN": {
        if (value === undefined || value === "") return false;
        const at = numberOf(value);
        return (
          at >= Number(filter.value ?? "") &&
          at <= Number(filter.highValue ?? "")
        );
      }
      case "EQ":
        return value === filter.value;
      case "NEQ":
        return value !== filter.value;
      case "HAS_PROPERTY":
        return value !== undefined && value !== "";
      case "NOT_HAS_PROPERTY":
        return value === undefined || value === "";
      case "LT":
      case "LTE":
      case "GT":
      case "GTE": {
        if (value === undefined || value === "") return false;
        const left = numberOf(value);
        const right = Number(filter.value);
        if (filter.operator === "LT") return left < right;
        if (filter.operator === "LTE") return left <= right;
        if (filter.operator === "GT") return left > right;
        return left >= right;
      }
      default:
        return false;
    }
  }

  #search(type: FakeObjectType, body: z.infer<typeof searchBodySchema>) {
    const words = (body.query ?? "")
      .toLowerCase()
      .split(/\s+/u)
      .filter(Boolean);
    let found = this.objectsOf(type).filter((object) => {
      if (words.length > 0) {
        const text = Object.values(object.properties).join(" ").toLowerCase();
        if (!words.every((word) => text.includes(word))) return false;
      }
      return (
        body.filterGroups.length === 0 ||
        body.filterGroups.some((group) =>
          group.filters.every((filter) => this.#matches(object, filter))
        )
      );
    });
    const [sort] = body.sorts;
    if (sort) {
      const down = sort.direction === "DESCENDING";
      found = found.toSorted((left, right) => {
        const a = left.properties[sort.propertyName] ?? "";
        const b = right.properties[sort.propertyName] ?? "";
        const numeric = /^\d+$/u.test(a) && /^\d+$/u.test(b);
        const order = numeric ? Number(a) - Number(b) : a.localeCompare(b);
        return down ? -order : order;
      });
    }
    if (body.limit > 200) {
      return hubspotError(400, "VALIDATION_ERROR", "limit must be at most 200");
    }
    const from = Number(body.after ?? "0");
    const next = from + body.limit;
    const page: JsonObject = {
      total: found.length,
      results: found
        .slice(from, next)
        .map((object) => this.#shown(object, body.properties)),
    };
    if (next < found.length) page.paging = { next: { after: String(next) } };
    return json(200, page);
  }

  #associated(type: string, id: string, toType: string) {
    const prefix = `${this.#key(type, id)}|${toType}:`;
    return [...this.#links]
      .filter((link) => link.startsWith(prefix))
      .map((link) => link.slice(prefix.length));
  }

  #create(
    type: FakeObjectType,
    body: z.infer<typeof createBodySchema>,
    request: WireRequestLike,
    path: string
  ) {
    const { properties } = body;
    const email = properties.email?.toLowerCase();
    if (type === "contacts" && email) {
      const existing = this.objectsOf("contacts").find(
        (object) => object.properties.email?.toLowerCase() === email
      );
      if (existing) {
        return hubspotError(
          409,
          "CONFLICT",
          `Contact already exists. Existing ID: ${existing.id}`
        );
      }
    }
    if ((type === "notes" || type === "tasks") && !properties.hs_timestamp) {
      return hubspotError(400, "VALIDATION_ERROR", "hs_timestamp is required");
    }
    const targets: string[] = [];
    for (const association of body.associations) {
      const typeId = association.types[0]?.associationTypeId;
      const target = (["contacts", "companies", "deals"] as const).find(
        (candidate) =>
          associationTypes.get(`${type}:${candidate}`) === typeId &&
          this.#objects.has(this.#key(candidate, association.to.id))
      );
      if (!target) {
        return hubspotError(
          400,
          "VALIDATION_ERROR",
          "One or more associations are invalid"
        );
      }
      targets.push(this.#key(target, association.to.id));
    }
    this.#nextId += 1;
    const id = String(this.#nextId);
    const object: FakeHubspotObject = {
      id,
      type,
      properties: Object.assign({}, properties, {
        hs_lastmodifieddate: new Date().toISOString(),
      }),
    };
    this.#objects.set(this.#key(type, id), object);
    for (const target of targets) {
      this.#link(this.#key(type, id), target);
      // Logging on a deal is activity on it, as HubSpot's own "Last activity date" says.
      const record = this.#objects.get(target);
      if (record?.type === "deals") {
        record.properties.notes_last_updated =
          properties.hs_timestamp ?? new Date().toISOString();
      }
    }
    this.writes.push({
      method: request.method,
      path,
      body: request.body,
      at: Date.now(),
    });
    return json(201, this.#shown(object, Object.keys(object.properties)));
  }

  /** One request, as the adapter's `fetch` sends it. */
  async handle(request: Request) {
    return this.handleWire({
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body: await request.text(),
    });
  }

  /** The same, for a request already read. */
  handleWire(request: WireRequestLike): Response {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();
    this.hits.push(`${method} ${path}`);
    if (this.#rateLimits > 0) {
      this.#rateLimits -= 1;
      return hubspotError(
        429,
        "RATE_LIMITS",
        "You have reached your secondly limit."
      );
    }
    if (path === "/oauth/2026-09/token" && method === "POST") {
      return this.#token(new URLSearchParams(request.body));
    }
    if (path === "/oauth/2026-09/token/revoke" && method === "POST") {
      return this.#revoke(new URLSearchParams(request.body));
    }
    if (path === "/oauth/v3/token/introspect" && method === "POST") {
      const held = this.#tokens.get(
        new URLSearchParams(request.body).get("access_token") ?? ""
      );
      return held
        ? json(200, {
            active: true,
            user: `${held.account}@hubspot-user.example`,
            hub_domain: "acme-sales.example",
            hub_id: this.#hubId,
            scopes: held.scopes,
            token_use: "access_token",
          })
        : json(200, { active: false });
    }
    const holder = this.#holder(
      request.headers.authorization ?? request.headers.Authorization
    );
    if (!holder) {
      return hubspotError(
        401,
        "INVALID_AUTHENTICATION",
        "Authentication credentials not found."
      );
    }
    return this.#crm(request, url, holder.scopes);
  }

  /** A marketing email as HubSpot's 2026-09 API shows it, its stats only when asked for. */
  #email(
    email: NonNullable<FakeMarketingSeed["emails"]>[number],
    withStats: boolean
  ) {
    return {
      id: email.id,
      name: email.name,
      subject: email.subject,
      state: email.state,
      isAb: false,
      isPublished: email.state === "PUBLISHED",
      updatedAt: email.updatedAt,
      publishedAt: sentAtOf(email) ?? null,
      stats:
        withStats && email.counters
          ? {
              counters: Object.assign({}, email.counters),
              ratios: { openratio: 0, clickratio: 0 },
              deviceBreakdown: {},
              qualifierStats: {},
            }
          : null,
    };
  }

  #listShown(list: NonNullable<FakeMarketingSeed["lists"]>[number]) {
    const extra: JsonObject = { hs_list_size: String(list.size) };
    if (list.lastAddedAt) extra.hs_last_record_added_at = list.lastAddedAt;
    return {
      listId: list.listId,
      name: list.name,
      objectTypeId: "0-1",
      processingType: list.processingType,
      processingStatus: "COMPLETE",
      updatedAt: "2026-11-01T09:00:00.000Z",
      additionalProperties: extra,
    };
  }

  /** `statistics/list` for one span: the emails sent in it, and their counters summed. */
  #statistics(url: URL) {
    const from = Date.parse(url.searchParams.get("startTimestamp") ?? "");
    const to = Date.parse(url.searchParams.get("endTimestamp") ?? "");
    const sent = (this.#marketing.emails ?? []).filter((email) => {
      const at = Date.parse(sentAtOf(email) ?? "");
      return !Number.isNaN(at) && at >= from && at < to;
    });
    const counters: Record<string, number> = {};
    for (const email of sent) {
      for (const [name, value] of Object.entries(email.counters ?? {})) {
        counters[name] = (counters[name] ?? 0) + value;
      }
    }
    return json(200, {
      aggregate: {
        counters,
        ratios: { openratio: 0, clickratio: 0 },
        deviceBreakdown: {},
        qualifierStats: {},
      },
      campaignAggregations: {},
      emails: sent.map((email) => Number(email.id)),
    });
  }

  /** One campaign's assets of one kind, a page at a time, with metrics only for dated asks. */
  #campaignAssets(
    found: NonNullable<FakeMarketingSeed["campaigns"]>[number],
    kind: string,
    url: URL
  ) {
    const dated = url.searchParams.has("startDate");
    const all = found.assets?.[kind] ?? [];
    const from = Number(url.searchParams.get("after") ?? "0");
    const limit = Number(url.searchParams.get("limit") ?? "10");
    const page = all.slice(from, from + limit);
    const next = from + limit < all.length ? String(from + limit) : undefined;
    const results = page.map((asset): JsonValue =>
      dated && asset.metrics
        ? { id: asset.id, name: asset.name, metrics: { ...asset.metrics } }
        : { id: asset.id, name: asset.name }
    );
    return withNext({ results }, next);
  }

  /** HubSpot's marketing paths this fake knows, or undefined to fall through. */
  #marketingRoute(
    request: WireRequestLike,
    url: URL,
    needs: (scope: string) => Response | undefined
  ): Response | undefined {
    const path = url.pathname;
    const parsed = z
      .looseObject({})
      .parse(request.body === "" ? {} : JSON.parse(request.body));
    const method = request.method.toUpperCase();
    const seed = this.#marketing;
    const emailScope = (scopes: readonly string[]) =>
      scopes.every((scope) => needs(scope) !== undefined)
        ? needs(scopes[0] ?? "content")
        : undefined;
    const pageOf = <T>(all: readonly T[], fallback: number) => {
      const from = Number(url.searchParams.get("after") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? String(fallback));
      const next = from + limit < all.length ? String(from + limit) : undefined;
      return { items: all.slice(from, from + limit), next };
    };
    if (path === "/crm/lists/2026-09/search" && method === "POST") {
      const missing = needs("crm.lists.read");
      if (missing) return missing;
      const body = listSearchSchema.parse(parsed);
      const query = body.query?.toLowerCase() ?? "";
      const matched = (seed.lists ?? []).filter((list) =>
        list.name.toLowerCase().includes(query)
      );
      const offset = body.offset ?? 0;
      const lists = matched.slice(offset, offset + (body.count ?? 20));
      return json(200, {
        lists: lists.map((list) => this.#listShown(list)),
        hasMore: offset + lists.length < matched.length,
        offset: offset + lists.length,
        total: matched.length,
      });
    }
    const history =
      /^\/crm\/lists\/2026-09\/([^/]+)\/size-and-edits-history\/between$/u.exec(
        path
      );
    if (history?.[1] && method === "GET") {
      const missing = needs("crm.lists.read");
      if (missing) return missing;
      const found = (seed.lists ?? []).find(
        (list) => list.listId === decodeURIComponent(history[1] ?? "")
      );
      if (!found) {
        return hubspotError(404, "OBJECT_NOT_FOUND", "List does not exist.");
      }
      const from = Date.parse(url.searchParams.get("startDate") ?? "");
      const to = Date.parse(url.searchParams.get("endDate") ?? "");
      const within = (at: number) => at >= from && at <= to;
      return json(200, {
        sizeHistory: (found.history?.sizes ?? [])
          .filter((point) => within(Number(point.timestamp)))
          .map((point) => ({ timestamp: point.timestamp, size: point.size })),
        editHistory: (found.history?.edits ?? []).filter((at) =>
          within(Date.parse(at))
        ),
      });
    }
    const oneList = /^\/crm\/lists\/2026-09\/([^/]+)$/u.exec(path);
    if (oneList?.[1] && method === "GET") {
      const missing = needs("crm.lists.read");
      if (missing) return missing;
      const found = (seed.lists ?? []).find(
        (list) => list.listId === decodeURIComponent(oneList[1] ?? "")
      );
      return found
        ? json(200, { list: this.#listShown(found) })
        : hubspotError(404, "OBJECT_NOT_FOUND", "List does not exist.");
    }
    if (
      path === "/marketing/emails/2026-09/statistics/list" &&
      method === "GET"
    ) {
      const missing = emailScope(marketingEmailScopes);
      if (missing) return missing;
      return this.#statistics(url);
    }
    if (path === "/marketing/emails/2026-09" && method === "GET") {
      const missing = emailScope([
        "marketing.email.read",
        ...marketingEmailScopes,
      ]);
      if (missing) return missing;
      const withStats = url.searchParams.get("includeStats") === "true";
      const bound = (name: string) => {
        const value = url.searchParams.get(name);
        return value === null ? undefined : Date.parse(value);
      };
      const updatedAfter = bound("updatedAfter");
      const publishedAfter = bound("publishedAfter");
      const publishedBefore = bound("publishedBefore");
      const matched = (seed.emails ?? []).filter((email) => {
        const updated = Date.parse(email.updatedAt);
        const published = Date.parse(sentAtOf(email) ?? "");
        if (updatedAfter !== undefined && !(updated >= updatedAfter)) {
          return false;
        }
        if (publishedAfter !== undefined && !(published >= publishedAfter)) {
          return false;
        }
        return !(
          publishedBefore !== undefined && !(published < publishedBefore)
        );
      });
      const { items, next } = pageOf(matched, 10);
      return json(
        200,
        withNext(
          {
            total: matched.length,
            results: items.map((email) => this.#email(email, withStats)),
          },
          next
        )
      );
    }
    if (path === "/marketing/emails/2026-09" && method === "POST") {
      const missing = emailScope(["marketing.email.write", "content"]);
      if (missing) return missing;
      const body = z
        .looseObject({ content: z.looseObject({}).optional() })
        .parse(parsed);
      if (seed.refusesWidgets === true && body.content?.widgets !== undefined) {
        return hubspotError(
          400,
          "VALIDATION_ERROR",
          "Unknown module in widgets."
        );
      }
      const id = String(this.#nextId++);
      this.writes.push({ method, path, body: request.body, at: Date.now() });
      return json(201, {
        ...parsed,
        id,
        state: "DRAFT",
        isAb: false,
        isPublished: false,
        createdAt: "2026-11-21T09:00:00.000Z",
        updatedAt: "2026-11-21T09:00:00.000Z",
      });
    }
    if (path === "/marketing/campaigns/2026-09" && method === "GET") {
      const missing = needs("marketing.campaigns.read");
      if (missing) return missing;
      const name = url.searchParams.get("name")?.toLowerCase() ?? "";
      const matched = (seed.campaigns ?? []).filter((campaign) =>
        campaign.name.toLowerCase().includes(name)
      );
      const { items, next } = pageOf(matched, 50);
      return json(
        200,
        withNext(
          {
            total: matched.length,
            results: items.map((campaign) => ({
              id: campaign.id,
              properties: {
                hs_name: campaign.name,
                hs_campaign_status: campaign.status,
                hs_start_date: campaign.startDate ?? null,
                hs_end_date: campaign.endDate ?? null,
              },
              createdAt: "2026-10-01T09:00:00.000Z",
              updatedAt: "2026-11-01T09:00:00.000Z",
            })),
          },
          next
        )
      );
    }
    const campaignPart =
      /^\/marketing\/campaigns\/2026-09\/([^/]+)(?:\/(reports\/metrics|assets\/([A-Z_]+)))?$/u.exec(
        path
      );
    if (campaignPart?.[1] && method === "GET") {
      const missing = needs("marketing.campaigns.read");
      if (missing) return missing;
      const found = (seed.campaigns ?? []).find(
        (campaign) => campaign.id === decodeURIComponent(campaignPart[1] ?? "")
      );
      if (!found) {
        return hubspotError(
          404,
          "OBJECT_NOT_FOUND",
          "Campaign does not exist."
        );
      }
      if (campaignPart[2] === "reports/metrics") {
        return json(
          200,
          found.results
            ? { ...found.results }
            : {
                sessions: 0,
                newContactsFirstTouch: 0,
                newContactsLastTouch: 0,
                influencedContacts: 0,
              }
        );
      }
      if (campaignPart[3]) {
        return json(200, this.#campaignAssets(found, campaignPart[3], url));
      }
      return json(200, {
        id: found.id,
        properties: {
          hs_name: found.name,
          hs_campaign_status: found.status,
          hs_start_date: found.startDate ?? null,
          hs_end_date: found.endDate ?? null,
        },
        assets: Object.fromEntries(
          Object.keys(found.assets ?? {}).map((kind) => [
            kind,
            this.#campaignAssets(found, kind, url),
          ])
        ),
        createdAt: "2026-10-01T09:00:00.000Z",
        updatedAt: "2026-11-01T09:00:00.000Z",
      });
    }
    if (path === "/marketing/v3/forms" && method === "GET") {
      const missing = needs("forms");
      if (missing) return missing;
      const { items, next } = pageOf(seed.forms ?? [], 20);
      return json(
        200,
        withNext(
          {
            results: items.map((form) => ({
              id: form.id,
              name: form.name,
              formType: "hubspot",
              archived: false,
              createdAt: "2026-09-01T09:00:00.000Z",
              updatedAt: form.updatedAt,
            })),
          },
          next
        )
      );
    }
    const submissions =
      /^\/form-integrations\/v1\/submissions\/forms\/([^/]+)$/u.exec(path);
    if (submissions?.[1] && method === "GET") {
      const missing = needs("forms");
      if (missing) return missing;
      const found = (seed.forms ?? []).find(
        (form) => form.id === decodeURIComponent(submissions[1] ?? "")
      );
      if (!found) {
        return hubspotError(404, "OBJECT_NOT_FOUND", "Form does not exist.");
      }
      if (Number(url.searchParams.get("limit") ?? "20") > 50) {
        return hubspotError(400, "VALIDATION_ERROR", "limit is at most 50.");
      }
      // Newest first, as HubSpot returns them.
      const newestFirst = (found.submissions ?? []).toSorted(
        (left, right) => right.submittedAt - left.submittedAt
      );
      const { items, next } = pageOf(newestFirst, 20);
      return json(
        200,
        withNext(
          {
            results: items.map((entry) => ({
              conversionId: `conversion-${String(entry.submittedAt)}`,
              submittedAt: entry.submittedAt,
              values: entry.values.map((value) => Object.assign({}, value)),
              pageUrl: "https://acme.example/contact",
            })),
          },
          next
        )
      );
    }
    return undefined;
  }

  #crm(request: WireRequestLike, url: URL, scopes: readonly string[]) {
    const path = url.pathname;
    const method = request.method.toUpperCase();
    const parsed: unknown = request.body === "" ? {} : JSON.parse(request.body);
    const needs = (scope: string) =>
      scopes.includes(scope)
        ? undefined
        : hubspotError(
            403,
            "MISSING_SCOPES",
            `This app hasn't been granted all required scopes: ${scope}`
          );
    if (path === "/account-info/v3/details") {
      return json(200, {
        portalId: this.#hubId,
        uiDomain: "app.hubspot.com",
        timeZone: "US/Eastern",
        accountType: "STANDARD",
      });
    }
    if (path === "/crm/v3/pipelines/deals") {
      return json(200, {
        results: [
          {
            id: "default",
            label: "Sales Pipeline",
            displayOrder: 0,
            stages: stages.map((stage, displayOrder) => ({
              id: stage.id,
              label: stage.label,
              displayOrder,
              metadata: {
                isClosed: String(stage.id.startsWith("closed")),
                probability: "0.5",
              },
            })),
          },
        ],
      });
    }
    if (path === "/crm/v3/owners" && method === "GET") {
      const missing = needs("crm.objects.owners.read");
      if (missing) return missing;
      const email = url.searchParams.get("email")?.toLowerCase();
      return json(200, {
        results: this.#owners
          .filter((owner) => email === undefined || owner.email === email)
          .map((owner) => ({
            id: owner.id,
            email: owner.email,
            type: "PERSON",
            firstName: owner.firstName,
            lastName: owner.lastName,
            userId: Number(owner.id) + 1,
            archived: false,
          })),
      });
    }
    const marketing = this.#marketingRoute(request, url, needs);
    if (marketing) return marketing;
    const properties = /^\/crm\/v3\/properties\/(\w+)$/u.exec(path);
    if (properties?.[1]) return this.#properties(properties[1]);
    const batchLinks =
      /^\/crm\/v4\/associations\/(\w+)\/(\w+)\/batch\/read$/u.exec(path);
    if (batchLinks?.[1] && batchLinks[2] && method === "POST") {
      const [, from, to] = batchLinks;
      const body = batchBodySchema.parse(parsed);
      return json(200, {
        status: "COMPLETE",
        results: body.inputs.flatMap(({ id }) => {
          const ids = this.#associated(from, id, to);
          return ids.length === 0
            ? []
            : [
                {
                  from: { id },
                  to: ids.map((toObjectId) => ({
                    toObjectId: Number(toObjectId),
                    associationTypes: [
                      { category: "HUBSPOT_DEFINED", typeId: 0, label: null },
                    ],
                  })),
                },
              ];
        }),
      });
    }
    const oneLink =
      /^\/crm\/v4\/objects\/(\w+)\/([^/]+)\/associations\/(\w+)$/u.exec(path);
    if (oneLink?.[1] && oneLink[2] && oneLink[3]) {
      const [, from, id, to] = oneLink;
      return json(200, {
        results: this.#associated(from, decodeURIComponent(id), to).map(
          (toObjectId) => ({
            toObjectId: Number(toObjectId),
            associationTypes: [
              { category: "HUBSPOT_DEFINED", typeId: 0, label: null },
            ],
          })
        ),
      });
    }
    const routed =
      /^\/crm\/v3\/objects\/(\w+)(?:\/(batch\/read|search|[^/]+))?$/u.exec(
        path
      );
    const type = objectTypeOf(routed?.[1]);
    if (!routed || !type) {
      return hubspotError(404, "OBJECT_NOT_FOUND", "resource not found");
    }
    const readScope =
      type === "deals"
        ? "crm.objects.deals.read"
        : type === "companies"
          ? "crm.objects.companies.read"
          : "crm.objects.contacts.read";
    const writeScope =
      type === "deals"
        ? "crm.objects.deals.write"
        : "crm.objects.contacts.write";
    const rest = routed[2];
    if (rest === "search" && method === "POST") {
      return (
        needs(readScope) ?? this.#search(type, searchBodySchema.parse(parsed))
      );
    }
    if (rest === "batch/read" && method === "POST") {
      const missing = needs(readScope);
      if (missing) return missing;
      const body = batchBodySchema.parse(parsed);
      return json(200, {
        status: "COMPLETE",
        results: body.inputs.flatMap(({ id }) => {
          const found = this.object(type, id);
          return found ? [this.#shown(found, body.properties)] : [];
        }),
      });
    }
    if (rest === undefined && method === "POST") {
      return (
        needs(writeScope) ??
        this.#create(type, createBodySchema.parse(parsed), request, path)
      );
    }
    const id = decodeURIComponent(rest ?? "");
    const found = this.object(type, id);
    if (method === "GET") {
      const missing = needs(readScope);
      if (missing) return missing;
      if (!found) {
        return hubspotError(404, "OBJECT_NOT_FOUND", "resource not found");
      }
      const wanted = (url.searchParams.get("properties") ?? "")
        .split(",")
        .filter(Boolean);
      const linkedTypes = (url.searchParams.get("associations") ?? "")
        .split(",")
        .filter(Boolean);
      const shown = this.#shown(found, wanted);
      if (linkedTypes.length === 0) return json(200, shown);
      return json(200, {
        ...shown,
        associations: Object.fromEntries(
          linkedTypes.map((to) => [
            to,
            {
              results: this.#associated(type, id, to).map((linkedId) => ({
                id: linkedId,
                type: `${type.slice(0, -1)}_to_${to.slice(0, -1)}`,
              })),
            },
          ])
        ),
      });
    }
    if (method === "PATCH") {
      const missing = needs(writeScope);
      if (missing) return missing;
      if (!found) {
        return hubspotError(404, "OBJECT_NOT_FOUND", "resource not found");
      }
      const changes = patchBodySchema.parse(parsed).properties;
      const known = new Set([
        ...(ownProperties.get(type) ?? []).map(({ name }) => name),
        ...(this.#custom[type] ?? []).map(({ name }) => name),
      ]);
      const unknown = Object.keys(changes).find((name) => !known.has(name));
      if (unknown !== undefined) {
        return hubspotError(
          400,
          "VALIDATION_ERROR",
          `Property values were not valid: ${unknown} does not exist`
        );
      }
      Object.assign(found.properties, changes, {
        hs_lastmodifieddate: new Date().toISOString(),
      });
      this.writes.push({
        method,
        path,
        body: request.body,
        at: Date.now(),
      });
      return json(200, this.#shown(found, Object.keys(changes)));
    }
    return hubspotError(405, "METHOD_NOT_ALLOWED", "method not allowed");
  }
}
