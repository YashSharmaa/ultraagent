/**
 * Attio in its own wire format, in memory, so the real adapters parse real bytes: OAuth's
 * authorize step and form-encoded token endpoint (with PKCE), `GET /v2/self` for what a token
 * holds, and REST v2's records (`records/query` with `filter`, `sorts` and `limit`, a single
 * read, `PATCH` and create), attributes and their statuses or options, notes and tasks. A record's
 * values are arrays of value objects keyed by attribute slug, each with `active_from` and its
 * `attribute_type`, as Attio sends them. Errors come back as Attio sends them, and a 429 can be
 * planted. Nothing here reaches Attio. The shapes come from docs.attio.com (retrieved 2026-11-10);
 * where a filter or a list endpoint's parameters were not on the pages read, the fake takes the
 * same form the adapter sends, and the adapter's definition says which were not checked.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";

export type FakeAttioObject = "people" | "companies" | "deals";

interface WireRequestLike {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** One value of an attribute, as Attio sends it: `active_from`, its type, and its fields. */
type Value = JsonObject;

interface FakeRecord {
  readonly object: FakeAttioObject;
  readonly id: string;
  readonly createdAt: string;
  readonly values: Record<string, Value[]>;
}

interface FakeNote {
  readonly id: string;
  readonly parentObject: FakeAttioObject;
  readonly parentRecordId: string;
  readonly title: string;
  readonly content: string;
  readonly createdAt: string;
}

interface FakeTask {
  readonly id: string;
  readonly content: string;
  readonly deadlineAt: string | null;
  readonly completed: boolean;
  readonly linked: readonly {
    readonly object: FakeAttioObject;
    readonly id: string;
  }[];
  readonly createdAt: string;
}

export interface FakeAttioAttribute {
  readonly title: string;
  readonly slug: string;
  readonly type: "text" | "number" | "date" | "currency" | "status" | "select";
  readonly options?: readonly string[];
}

export interface FakeAttioSeed {
  readonly people?: readonly {
    readonly id: string;
    readonly firstName: string;
    readonly lastName?: string;
    readonly email?: string;
    readonly companyId?: string;
    readonly jobTitle?: string;
    readonly lastInteractionAt?: string;
  }[];
  readonly companies?: readonly {
    readonly id: string;
    readonly name: string;
    readonly domain?: string;
  }[];
  readonly deals?: readonly {
    readonly id: string;
    readonly name: string;
    readonly stage: string;
    readonly amount?: number;
    readonly currency?: string;
    readonly peopleIds?: readonly string[];
    readonly companyId?: string;
    /** By the custom attribute's slug. */
    readonly custom?: Readonly<Record<string, string | number>>;
    /** When its values last changed. */
    readonly changedAt?: string;
  }[];
  readonly notes?: readonly {
    readonly id: string;
    readonly parent: { readonly object: FakeAttioObject; readonly id: string };
    readonly title: string;
    readonly content: string;
    readonly createdAt: string;
  }[];
  readonly tasks?: readonly {
    readonly id: string;
    readonly content: string;
    readonly deadlineAt?: string;
    readonly completed?: boolean;
    readonly linked: readonly {
      readonly object: FakeAttioObject;
      readonly id: string;
    }[];
    readonly createdAt: string;
  }[];
  /** Custom attributes beyond Attio's own, per object. */
  readonly customAttributes?: Readonly<
    Partial<Record<FakeAttioObject, readonly FakeAttioAttribute[]>>
  >;
}

export interface FakeAttioWrite {
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly at: number;
}

const workspaceId = "14beef7a-99f7-4534-a87e-70b564330a4c";
const workspaceSlug = "seed-fund";
const objectIds: Readonly<Record<FakeAttioObject, string>> = {
  people: "97052eb9-e65e-443f-a297-f2d9a4a7f795",
  companies: "bf071e1f-6035-429d-b874-d83ea64ea13b",
  deals: "3e9a6a1f-1a2b-4c3d-8e9f-0a1b2c3d4e5f",
};

/** The deal stages Attio starts a workspace with. */
const dealStages = ["Lead", "In Progress", "Won 🎉", "Lost"] as const;

const ownAttributes: Readonly<Record<FakeAttioObject, FakeAttioAttribute[]>> = {
  people: [
    { title: "Name", slug: "name", type: "text" },
    { title: "Email addresses", slug: "email_addresses", type: "text" },
    { title: "Company", slug: "company", type: "text" },
    { title: "Job title", slug: "job_title", type: "text" },
  ],
  companies: [
    { title: "Name", slug: "name", type: "text" },
    { title: "Domains", slug: "domains", type: "text" },
  ],
  deals: [
    { title: "Deal name", slug: "name", type: "text" },
    {
      title: "Deal stage",
      slug: "stage",
      type: "status",
      options: [...dealStages],
    },
    { title: "Deal value", slug: "value", type: "currency" },
    { title: "Associated people", slug: "associated_people", type: "text" },
    {
      title: "Associated company",
      slug: "associated_company",
      type: "text",
    },
  ],
};

/** Attio's own system attributes, which no write may name. */
const systemSlugs: ReadonlySet<string> = new Set([
  "email_addresses",
  "company",
  "associated_people",
  "associated_company",
]);

function json(status: number, body: JsonValue) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function attioError(status: number, code: string, message: string) {
  return json(status, {
    status_code: status,
    type: status === 429 ? "rate_limit_error" : "invalid_request_error",
    code,
    message,
  });
}

const objectOf = (value: string | undefined): FakeAttioObject | undefined =>
  value === "people" || value === "companies" || value === "deals"
    ? value
    : undefined;

const actor = {
  type: "workspace-member",
  id: "50cf242c-7fa3-4cad-87d0-75b1af71c57b",
} satisfies JsonObject;

function valueOf(type: string, fields: JsonObject, at: string) {
  return Object.assign(
    {
      active_from: at,
      active_until: null,
      created_by_actor: actor,
      attribute_type: type,
    },
    fields
  ) satisfies Value;
}

const filterValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** A JSON value as the words a filter or a write means by it. */
function wordsOf(value: JsonValue) {
  const plain = z.union([z.string(), z.number(), z.boolean()]).safeParse(value);
  return plain.success ? String(plain.data) : JSON.stringify(value);
}
type Filter = JsonObject;

const queryBodySchema = z.looseObject({
  filter: jsonObjectSchema.optional(),
  sorts: z
    .array(
      z.looseObject({
        direction: z.enum(["asc", "desc"]).default("asc"),
        attribute: z.string().optional(),
      })
    )
    .optional(),
  limit: z.number().int().positive().max(500).default(500),
  offset: z.number().int().nonnegative().default(0),
});

const writeBodySchema = z.looseObject({
  data: z.looseObject({
    values: jsonObjectSchema.default({}),
  }),
});

const noteBodySchema = z.looseObject({
  data: z.looseObject({
    parent_object: z.string(),
    parent_record_id: z.string(),
    title: z.string(),
    format: z.enum(["plaintext", "markdown"]),
    content: z.string(),
    created_at: z.string().optional(),
  }),
});

const taskBodySchema = z.looseObject({
  data: z.looseObject({
    content: z.string(),
    format: z.literal("plaintext"),
    deadline_at: z.string().nullable(),
    is_completed: z.boolean(),
    linked_records: z.array(
      z.looseObject({
        target_object: z.string(),
        target_record_id: z.string(),
      })
    ),
    assignees: z.array(z.unknown()),
  }),
});

/** The text a value says, for a filter or a sort. */
function textsOf(values: readonly Value[] | undefined, field?: string) {
  return (values ?? []).flatMap((value) => {
    const picked = field
      ? value[field]
      : (value.value ??
        value.full_name ??
        value.email_address ??
        value.domain ??
        (value.status instanceof Object && "title" in value.status
          ? value.status.title
          : undefined) ??
        value.target_record_id);
    const said = z.union([z.string(), z.number()]).safeParse(picked);
    return said.success ? [String(said.data)] : [];
  });
}

export class FakeAttio {
  readonly #client: {
    readonly clientId: string;
    readonly clientSecret: string;
  };
  readonly #records = new Map<string, FakeRecord>();
  readonly #notes = new Map<string, FakeNote>();
  readonly #tasks = new Map<string, FakeTask>();
  readonly #custom: Readonly<
    Partial<Record<FakeAttioObject, readonly FakeAttioAttribute[]>>
  >;
  readonly #codes = new Map<
    string,
    {
      readonly account: string;
      readonly challenge: string | undefined;
      readonly redirect: string;
    }
  >();
  readonly #tokens = new Map<string, { readonly account: string }>();
  /** What the app holds in its dashboard: every token it issues carries these scopes. */
  #appScopes: readonly string[];
  #rateLimits = 0;
  #made = 0;
  /** Every request, as method and path. */
  readonly hits: string[] = [];
  /** Every call that changed something, in order. */
  readonly writes: FakeAttioWrite[] = [];

  constructor(
    client: { readonly clientId: string; readonly clientSecret: string },
    seed: FakeAttioSeed = {},
    appScopes: readonly string[] = [
      "record_permission:read-write",
      "object_configuration:read",
      "note:read-write",
      "task:read-write",
      "user_management:read",
    ]
  ) {
    this.#client = client;
    this.#appScopes = appScopes;
    this.#custom = seed.customAttributes ?? {};
    const seeded = "2026-01-05T10:00:00.000000000Z";
    for (const company of seed.companies ?? []) {
      this.#put({
        object: "companies",
        id: company.id,
        createdAt: seeded,
        values: {
          name: [valueOf("text", { value: company.name }, seeded)],
          domains: company.domain
            ? [
                valueOf(
                  "domain",
                  { domain: company.domain, root_domain: company.domain },
                  seeded
                ),
              ]
            : [],
        },
      });
    }
    for (const person of seed.people ?? []) {
      const full = [person.firstName, person.lastName]
        .filter(Boolean)
        .join(" ");
      this.#put({
        object: "people",
        id: person.id,
        createdAt: seeded,
        values: {
          name: [
            valueOf(
              "personal-name",
              {
                first_name: person.firstName,
                last_name: person.lastName ?? "",
                full_name: full,
              },
              seeded
            ),
          ],
          email_addresses: person.email
            ? [
                valueOf(
                  "email-address",
                  {
                    email_address: person.email,
                    email_domain: person.email.split("@")[1] ?? "",
                  },
                  seeded
                ),
              ]
            : [],
          company: person.companyId
            ? [
                valueOf(
                  "record-reference",
                  {
                    target_object: "companies",
                    target_record_id: person.companyId,
                  },
                  seeded
                ),
              ]
            : [],
          job_title: person.jobTitle
            ? [valueOf("text", { value: person.jobTitle }, seeded)]
            : [],
          last_interaction: person.lastInteractionAt
            ? [
                valueOf(
                  "interaction",
                  {
                    interaction_type: "email",
                    interacted_at: person.lastInteractionAt,
                    owner_actor: actor,
                  },
                  person.lastInteractionAt
                ),
              ]
            : [],
        },
      });
    }
    for (const deal of seed.deals ?? []) {
      const at = deal.changedAt ?? seeded;
      const values = {
        name: [valueOf("text", { value: deal.name }, at)],
        stage: [
          valueOf(
            "status",
            {
              status: {
                id: {
                  workspace_id: workspaceId,
                  status_id: `status-${deal.stage}`,
                },
                title: deal.stage,
                is_archived: false,
              },
            },
            at
          ),
        ],
        value:
          deal.amount === undefined
            ? []
            : [
                valueOf(
                  "currency",
                  {
                    currency_value: deal.amount,
                    currency_code: deal.currency ?? "USD",
                  },
                  at
                ),
              ],
        associated_people: (deal.peopleIds ?? []).map((id) =>
          valueOf(
            "record-reference",
            { target_object: "people", target_record_id: id },
            seeded
          )
        ),
        associated_company: deal.companyId
          ? [
              valueOf(
                "record-reference",
                {
                  target_object: "companies",
                  target_record_id: deal.companyId,
                },
                seeded
              ),
            ]
          : [],
      } satisfies FakeRecord["values"];
      const custom = Object.entries(deal.custom ?? {}).map(
        ([slug, raw]) =>
          [
            slug,
            [this.#written(this.#attribute("deals", slug), raw, at)],
          ] as const
      );
      this.#put({
        object: "deals",
        id: deal.id,
        createdAt: seeded,
        values: { ...values, ...Object.fromEntries(custom) },
      });
    }
    for (const note of seed.notes ?? []) {
      this.#notes.set(note.id, {
        id: note.id,
        parentObject: note.parent.object,
        parentRecordId: note.parent.id,
        title: note.title,
        content: note.content,
        createdAt: note.createdAt,
      });
    }
    for (const task of seed.tasks ?? []) {
      this.#tasks.set(task.id, {
        id: task.id,
        content: task.content,
        deadlineAt: task.deadlineAt ?? null,
        completed: task.completed ?? false,
        linked: task.linked,
        createdAt: task.createdAt,
      });
    }
  }

  #put(record: FakeRecord) {
    this.#records.set(`${record.object}:${record.id}`, record);
  }

  #attribute(object: FakeAttioObject, slug: string) {
    return [...ownAttributes[object], ...(this.#custom[object] ?? [])].find(
      (attribute) => attribute.slug === slug
    );
  }

  /** A value as Attio stores what a write said, for this attribute's type. */
  #written(
    attribute: FakeAttioAttribute | undefined,
    raw: JsonValue,
    at: string
  ): Value {
    switch (attribute?.type) {
      case "number":
        return valueOf("number", { value: Number(raw) }, at);
      case "date":
        return valueOf("date", { value: wordsOf(raw) }, at);
      case "currency":
        return valueOf(
          "currency",
          { currency_value: Number(raw), currency_code: "USD" },
          at
        );
      case "status":
        return valueOf(
          "status",
          {
            status: {
              id: {
                workspace_id: workspaceId,
                status_id: `status-${wordsOf(raw)}`,
              },
              title: wordsOf(raw),
              is_archived: false,
            },
          },
          at
        );
      case "select":
        return valueOf(
          "select",
          {
            option: {
              id: { option_id: `option-${wordsOf(raw)}` },
              title: wordsOf(raw),
            },
          },
          at
        );
      default:
        return valueOf("text", { value: wordsOf(raw) }, at);
    }
  }

  /** The next N calls answer 429, as Attio's rate limit does. */
  rateLimitNext(count: number) {
    this.#rateLimits = count;
  }

  /** What the app's dashboard grants from now on. */
  grantScopes(scopes: readonly string[]) {
    this.#appScopes = scopes;
  }

  /** What the person agreeing on Attio's screen hands back: a code, bound to the PKCE challenge. */
  consent(authorizeUrl: string, account = "person") {
    const url = new URL(authorizeUrl);
    const code = `attio-code-${String(this.#codes.size + 1)}-${account}`;
    this.#codes.set(code, {
      account,
      challenge: url.searchParams.get("code_challenge") ?? undefined,
      redirect: url.searchParams.get("redirect_uri") ?? "",
    });
    return { code, state: url.searchParams.get("state") ?? "" };
  }

  /** A token as a real exchange would issue it, for a test that starts already connected. */
  issueToken(account = "person") {
    const token = `attio-fake-token-${String(this.#tokens.size + 1)}-${account}`;
    this.#tokens.set(token, { account });
    return token;
  }

  /** A token taken back in Attio's settings: every call with it is refused from now on. */
  revokeAll() {
    this.#tokens.clear();
  }

  record(object: FakeAttioObject, id: string) {
    return this.#records.get(`${object}:${id}`);
  }

  recordsOf(object: FakeAttioObject) {
    return [...this.#records.values()].filter(
      (record) => record.object === object
    );
  }

  notesOn(object: FakeAttioObject, id: string) {
    return [...this.#notes.values()].filter(
      (note) => note.parentObject === object && note.parentRecordId === id
    );
  }

  tasksOn(object: FakeAttioObject, id: string) {
    return [...this.#tasks.values()].filter((task) =>
      task.linked.some((link) => link.object === object && link.id === id)
    );
  }

  /** As `fetch` would be answered. */
  async handle(request: Request): Promise<Response> {
    return this.handleWire({
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body: await request.text(),
    });
  }

  handleWire(request: WireRequestLike): Response {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    this.hits.push(`${method} ${url.host}${url.pathname}`);
    if (this.#rateLimits > 0) {
      this.#rateLimits -= 1;
      return new Response(
        JSON.stringify({
          status_code: 429,
          type: "rate_limit_error",
          code: "rate_limit_exceeded",
          message: "Rate limit exceeded, please try again later",
        }),
        {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "1" },
        }
      );
    }
    if (url.host === "app.attio.com") {
      if (url.pathname === "/oauth/token" && method === "POST") {
        return this.#token(new URLSearchParams(request.body));
      }
      return attioError(404, "not_found", "No such page.");
    }
    const holder = this.#tokens.get(
      (
        request.headers.authorization ??
        request.headers.Authorization ??
        ""
      ).replace(/^Bearer /u, "")
    );
    if (url.pathname === "/v2/self" && method === "GET") {
      return holder
        ? json(200, {
            active: true,
            scope: this.#appScopes.join(" "),
            client_id: this.#client.clientId,
            token_type: "Bearer",
            exp: null,
            iat: 1_762_700_000,
            sub: `sub-${holder.account}`,
            aud: this.#client.clientId,
            iss: "attio.com",
            token_level: "workspace",
            authorized_by_workspace_member_id: actor.id,
            workspace_id: workspaceId,
            workspace_name: "Seed Fund",
            workspace_slug: workspaceSlug,
            workspace_logo_url: null,
          })
        : json(200, { active: false });
    }
    if (!holder) {
      return attioError(401, "unauthorized", "Invalid or expired token.");
    }
    return this.#rest(request, url, method);
  }

  #token(form: URLSearchParams) {
    if (
      form.get("client_id") !== this.#client.clientId ||
      form.get("client_secret") !== this.#client.clientSecret
    ) {
      return attioError(401, "invalid_client", "Client authentication failed.");
    }
    if (form.get("grant_type") !== "authorization_code") {
      return attioError(
        400,
        "unsupported_grant_type",
        "Unsupported grant type."
      );
    }
    const code = this.#codes.get(form.get("code") ?? "");
    if (!code || code.redirect !== (form.get("redirect_uri") ?? "")) {
      return attioError(400, "invalid_grant", "Invalid authorization code.");
    }
    if (code.challenge !== undefined) {
      const verifier = form.get("code_verifier") ?? "";
      const hashed = createHash("sha256").update(verifier).digest("base64url");
      if (hashed !== code.challenge) {
        return attioError(400, "invalid_grant", "PKCE verification failed.");
      }
    }
    this.#codes.delete(form.get("code") ?? "");
    return json(200, {
      access_token: this.issueToken(code.account),
      token_type: "Bearer",
    });
  }

  #needs(scope: string) {
    const [area, level] = scope.split(":");
    const held = this.#appScopes.some(
      (granted) =>
        granted === scope ||
        (level === "read" && granted === `${area ?? ""}:read-write`)
    );
    return held
      ? undefined
      : attioError(
          403,
          "missing_scopes",
          `The access token is missing the required scope: ${scope}.`
        );
  }

  #wire(record: FakeRecord) {
    return {
      id: {
        workspace_id: workspaceId,
        object_id: objectIds[record.object],
        record_id: record.id,
      },
      created_at: record.createdAt,
      web_url: `https://app.attio.com/${workspaceSlug}/${record.object === "people" ? "person" : record.object === "companies" ? "company" : "deal"}/${record.id}`,
      values: record.values,
    };
  }

  #matches(record: FakeRecord, filter: Filter): boolean {
    return Object.entries(filter).every(([key, condition]) => {
      const parts = z.array(jsonObjectSchema).safeParse(condition);
      if (key === "$or" && parts.success) {
        return parts.data.some((part) => this.#matches(record, part));
      }
      if (key === "$and" && parts.success) {
        return parts.data.every((part) => this.#matches(record, part));
      }
      if (key === "record_id") {
        const asked = z
          .looseObject({ $in: z.array(z.string()).optional() })
          .safeParse(condition);
        return asked.success && asked.data.$in
          ? asked.data.$in.includes(record.id)
          : record.id === condition;
      }
      const values = record.values[key];
      const plain = filterValue.safeParse(condition);
      if (plain.success) {
        return textsOf(values).some(
          (text) => text.toLowerCase() === String(plain.data).toLowerCase()
        );
      }
      const nested = jsonObjectSchema.safeParse(condition);
      if (!nested.success) return false;
      return Object.entries(nested.data).every(([field, inner]) => {
        if (field.startsWith("$"))
          return this.#holds(textsOf(values), field, inner);
        const operators = jsonObjectSchema.safeParse(inner);
        if (operators.success) {
          return Object.entries(operators.data).every(([operator, operand]) =>
            this.#holds(textsOf(values, field), operator, operand)
          );
        }
        return this.#holds(textsOf(values, field), "$eq", inner);
      });
    });
  }

  #holds(texts: readonly string[], operator: string, operand: JsonValue) {
    const asked = wordsOf(operand).toLowerCase();
    switch (operator) {
      case "$eq":
        return texts.some((text) => text.toLowerCase() === asked);
      case "$contains":
        return texts.some((text) => text.toLowerCase().includes(asked));
      case "$in":
        return (
          Array.isArray(operand) &&
          texts.some((text) =>
            operand.some(
              (one) => wordsOf(one).toLowerCase() === text.toLowerCase()
            )
          )
        );
      default:
        return false;
    }
  }

  #rest(request: WireRequestLike, url: URL, method: string) {
    const parts = url.pathname.split("/").filter(Boolean);
    const body: unknown = request.body === "" ? {} : JSON.parse(request.body);
    const written = (made: Response) => {
      if (method !== "GET" && made.ok) {
        this.writes.push({
          method,
          path: url.pathname,
          body: request.body,
          at: Date.now(),
        });
      }
      return made;
    };
    // /v2/objects/{object}/...
    if (parts[1] === "objects") {
      const object = objectOf(parts[2]);
      if (!object) return attioError(404, "not_found", "Object not found.");
      if (parts[3] === "attributes") {
        const refused = this.#needs("object_configuration:read");
        if (refused) return refused;
        const attributes = [
          ...ownAttributes[object],
          ...(this.#custom[object] ?? []),
        ];
        if (parts[4] !== undefined) {
          const attribute = attributes.find((item) => item.slug === parts[4]);
          if (!attribute)
            return attioError(404, "not_found", "Attribute not found.");
          return json(200, {
            data: (attribute.options ?? []).map((title) => ({
              title,
              is_archived: false,
            })),
          });
        }
        return json(200, {
          data: attributes.map((attribute) => ({
            id: {
              workspace_id: workspaceId,
              object_id: objectIds[object],
              attribute_id: `attr-${attribute.slug}`,
            },
            title: attribute.title,
            api_slug: attribute.slug,
            type:
              attribute.slug === "name" && object === "people"
                ? "personal-name"
                : attribute.slug === "email_addresses"
                  ? "email-address"
                  : attribute.slug === "domains"
                    ? "domain"
                    : attribute.slug.startsWith("associated_") ||
                        attribute.slug === "company"
                      ? "record-reference"
                      : attribute.type,
            is_system_attribute: systemSlugs.has(attribute.slug),
            is_writable: !systemSlugs.has(attribute.slug),
            is_archived: false,
            is_multiselect:
              attribute.slug === "email_addresses" ||
              attribute.slug === "domains" ||
              attribute.slug === "associated_people",
          })),
        });
      }
      if (parts[3] !== "records")
        return attioError(404, "not_found", "Not found.");
      if (parts[4] === "query" && method === "POST") {
        const refused =
          this.#needs("record_permission:read") ??
          this.#needs("object_configuration:read");
        if (refused) return refused;
        const query = queryBodySchema.safeParse(body);
        if (!query.success) {
          return attioError(400, "validation_type", "Body did not validate.");
        }
        let found = this.recordsOf(object).filter((record) =>
          query.data.filter ? this.#matches(record, query.data.filter) : true
        );
        const sort = query.data.sorts?.[0];
        if (sort?.attribute === "created_at") {
          found = found.toSorted((left, right) =>
            sort.direction === "desc"
              ? right.createdAt.localeCompare(left.createdAt)
              : left.createdAt.localeCompare(right.createdAt)
          );
        }
        return json(200, {
          data: found
            .slice(query.data.offset, query.data.offset + query.data.limit)
            .map((record) => this.#wire(record)),
        });
      }
      if (parts[4] === undefined && method === "POST") {
        const refused =
          this.#needs("record_permission:read-write") ??
          this.#needs("object_configuration:read");
        if (refused) return refused;
        const made = writeBodySchema.safeParse(body);
        if (!made.success) {
          return attioError(400, "validation_type", "Body did not validate.");
        }
        this.#made += 1;
        const id = `0a0b0c0d-0000-4000-8000-${String(this.#made).padStart(12, "0")}`;
        const at = new Date().toISOString();
        const values: Record<string, Value[]> = {};
        for (const [slug, raw] of Object.entries(made.data.data.values)) {
          values[slug] = this.#createValues(object, slug, raw, at);
        }
        const record: FakeRecord = { object, id, createdAt: at, values };
        this.#put(record);
        return written(json(200, { data: this.#wire(record) }));
      }
      const record = this.record(object, parts[4] ?? "");
      if (!record) return attioError(404, "not_found", "Record not found.");
      if (method === "GET") {
        const refused =
          this.#needs("record_permission:read") ??
          this.#needs("object_configuration:read");
        if (refused) return refused;
        return json(200, { data: this.#wire(record) });
      }
      if (method === "PATCH") {
        const refused =
          this.#needs("record_permission:read-write") ??
          this.#needs("object_configuration:read");
        if (refused) return refused;
        const change = writeBodySchema.safeParse(body);
        if (!change.success) {
          return attioError(400, "validation_type", "Body did not validate.");
        }
        const at = new Date().toISOString();
        for (const [slug, raw] of Object.entries(change.data.data.values)) {
          const attribute = this.#attribute(object, slug);
          if (!attribute || systemSlugs.has(slug)) {
            return attioError(
              400,
              "value_not_found",
              `Cannot find attribute with slug/ID "${slug}".`
            );
          }
          if (
            attribute.type === "status" &&
            !(attribute.options ?? []).includes(wordsOf(raw))
          ) {
            return attioError(
              400,
              "value_not_found",
              `Status "${wordsOf(raw)}" not found.`
            );
          }
          record.values[slug] = [this.#written(attribute, raw, at)];
        }
        return written(json(200, { data: this.#wire(record) }));
      }
    }
    if (parts[1] === "notes") {
      if (method === "GET") {
        const refused = this.#needs("note:read");
        if (refused) return refused;
        const parent = objectOf(
          url.searchParams.get("parent_object") ?? undefined
        );
        const parentId = url.searchParams.get("parent_record_id");
        const limit = Number(url.searchParams.get("limit") ?? "10");
        const notes = [...this.#notes.values()]
          .filter(
            (note) =>
              (parent === undefined || note.parentObject === parent) &&
              (parentId === null || note.parentRecordId === parentId)
          )
          .toSorted((left, right) =>
            right.createdAt.localeCompare(left.createdAt)
          )
          .slice(0, limit);
        return json(200, { data: notes.map((note) => this.#noteWire(note)) });
      }
      if (method === "POST") {
        const refused = this.#needs("note:read-write");
        if (refused) return refused;
        const note = noteBodySchema.safeParse(body);
        if (!note.success) {
          return attioError(400, "validation_type", "Body did not validate.");
        }
        const parent = objectOf(note.data.data.parent_object);
        if (!parent || !this.record(parent, note.data.data.parent_record_id)) {
          return attioError(404, "not_found", "Parent record not found.");
        }
        const made: FakeNote = {
          id: `note-${String(this.#notes.size + 1)}`,
          parentObject: parent,
          parentRecordId: note.data.data.parent_record_id,
          title: note.data.data.title,
          content: note.data.data.content,
          createdAt: note.data.data.created_at ?? new Date().toISOString(),
        };
        this.#notes.set(made.id, made);
        return written(json(200, { data: this.#noteWire(made) }));
      }
    }
    if (parts[1] === "tasks") {
      if (method === "GET") {
        const refused = this.#needs("task:read");
        if (refused) return refused;
        const object = objectOf(
          url.searchParams.get("linked_object") ?? undefined
        );
        const id = url.searchParams.get("linked_record_id");
        const completed = url.searchParams.get("is_completed");
        const limit = Number(url.searchParams.get("limit") ?? "20");
        const tasks = [...this.#tasks.values()]
          .filter(
            (task) =>
              (object === undefined ||
                task.linked.some(
                  (link) => link.object === object && link.id === id
                )) &&
              (completed === null || String(task.completed) === completed)
          )
          .toSorted((left, right) =>
            right.createdAt.localeCompare(left.createdAt)
          )
          .slice(0, limit);
        return json(200, { data: tasks.map((task) => this.#taskWire(task)) });
      }
      if (method === "POST") {
        const refused =
          this.#needs("task:read-write") ?? this.#needs("user_management:read");
        if (refused) return refused;
        const task = taskBodySchema.safeParse(body);
        if (!task.success) {
          return attioError(400, "validation_type", "Body did not validate.");
        }
        const linked = task.data.data.linked_records.flatMap((link) => {
          const object = objectOf(link.target_object);
          return object && this.record(object, link.target_record_id)
            ? [{ object, id: link.target_record_id }]
            : [];
        });
        if (linked.length !== task.data.data.linked_records.length) {
          return attioError(404, "not_found", "Linked record not found.");
        }
        const made: FakeTask = {
          id: `task-${String(this.#tasks.size + 1)}`,
          content: task.data.data.content,
          deadlineAt: task.data.data.deadline_at,
          completed: task.data.data.is_completed,
          linked,
          createdAt: new Date().toISOString(),
        };
        this.#tasks.set(made.id, made);
        return written(json(200, { data: this.#taskWire(made) }));
      }
    }
    return attioError(404, "not_found", "Not found.");
  }

  #createValues(
    object: FakeAttioObject,
    slug: string,
    raw: JsonValue,
    at: string
  ) {
    const list = Array.isArray(raw) ? raw : [raw];
    return list.map((one) => {
      if (slug === "name" && object === "people") {
        const name = z
          .object({
            first_name: z.string().default(""),
            last_name: z.string().default(""),
            full_name: z.string().default(""),
          })
          .parse(one);
        return valueOf("personal-name", name, at);
      }
      if (slug === "email_addresses") {
        const plain = z.string().safeParse(one);
        const email = plain.success
          ? plain.data
          : z.object({ email_address: z.string() }).parse(one).email_address;
        return valueOf(
          "email-address",
          { email_address: email, email_domain: email.split("@")[1] ?? "" },
          at
        );
      }
      if (slug === "company" || slug.startsWith("associated_")) {
        const link = z
          .object({
            target_object: z.string(),
            target_record_id: z.string(),
          })
          .parse(one);
        return valueOf("record-reference", link, at);
      }
      return this.#written(this.#attribute(object, slug), one, at);
    });
  }

  #noteWire(note: FakeNote) {
    return {
      id: { workspace_id: workspaceId, note_id: note.id },
      parent_object: note.parentObject,
      parent_record_id: note.parentRecordId,
      title: note.title,
      content_plaintext: note.content,
      content_markdown: note.content,
      tags: [],
      created_by_actor: actor,
      created_at: note.createdAt,
    };
  }

  #taskWire(task: FakeTask) {
    return {
      id: { workspace_id: workspaceId, task_id: task.id },
      content_plaintext: task.content,
      deadline_at: task.deadlineAt,
      is_completed: task.completed,
      linked_records: task.linked.map((link) => ({
        target_object_id: objectIds[link.object],
        target_record_id: link.id,
      })),
      assignees: [],
      created_by_actor: actor,
      created_at: task.createdAt,
    };
  }
}
