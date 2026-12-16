/**
 * Salesforce in its own wire format, in memory, so the real adapters parse real bytes: the OAuth
 * web server flow with PKCE (authorize, token, introspect, revoke and the identity URL) on the
 * login host and the org's own host, and the REST API v66.0 on the org's own host: `query` with a
 * real parser for the SOQL subset the adapter writes (fields, `toLabel`, `COUNT()`, relationship
 * paths, child subqueries, `WHERE` with `AND`, `OR`, brackets, `=`, `!=`, `<`, `>`, `IN`,
 * typed literals, `ORDER BY` with `NULLS FIRST|LAST`, `LIMIT`), `parameterizedSearch`, `describe`,
 * `PATCH` checked against describe, a contact create with a duplicate rule, and composite
 * `sobjects` for Tasks with `allOrNone`. `USING SCOPE mine` keeps the rows the connected user
 * owns, and `Owner.Name` reads the User who owns a deal or a lead (DCRM). A string where a date is due, an unknown field, a bad
 * escape or `AND` beside `OR` without brackets is refused as Salesforce refuses it. Errors come
 * back as Salesforce sends them (`[{ message, errorCode }]`), and any can be planted. Nothing here
 * reaches Salesforce.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";

export const fakeSalesforceInstance = "https://northwind-dev.my.salesforce.com";
const instanceHost = "northwind-dev.my.salesforce.com";
const loginHost = "login.salesforce.com";
const apiRoot = "/services/data/v66.0";
const orgId = "00D5g000004FAKEEAA";
const userId = "0055g000004FAKEAAA";
/** The connected user, who owns what `USING SCOPE mine` keeps. */
export const fakeSalesforceUserId = userId;

type Scalar = string | number | boolean | null;
type Row = Record<string, Scalar>;

const scalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const textOf = (value: Scalar | undefined) => z.string().safeParse(value).data;

/** A JSON body, parsed; anything else reads as nothing. */
function bodyOf<T>(body: string, schema: z.ZodType<T>): T | undefined {
  try {
    return schema.safeParse(JSON.parse(body)).data;
  } catch {
    return undefined;
  }
}

const fieldsSchema = z.record(z.string(), scalarSchema);

const searchBodySchema = z.looseObject({
  q: z.string().default(""),
  sobjects: z
    .array(
      z.looseObject({
        name: z.string().default(""),
        limit: z.number().optional(),
      })
    )
    .default([]),
  overallLimit: z.number().optional(),
});

const compositeBodySchema = z.looseObject({
  allOrNone: z.boolean().default(false),
  records: z
    .array(
      z.looseObject({
        attributes: z.looseObject({ type: z.string() }),
        Subject: z.string().optional(),
        Description: z.string().optional(),
        ActivityDate: z.string().optional(),
        Status: z.string().optional(),
        WhoId: z.string().optional(),
        WhatId: z.string().optional(),
      })
    )
    .default([]),
});

interface FieldMeta {
  readonly name: string;
  readonly label: string;
  readonly type: string;
  readonly updateable: boolean;
  readonly custom: boolean;
  readonly calculated?: boolean;
  readonly picklist?: readonly {
    readonly value: string;
    readonly label: string;
  }[];
}

const stagePicklist = [
  { value: "Prospecting", label: "Prospecting" },
  { value: "Qualification", label: "Qualification" },
  { value: "Proposal/Price Quote", label: "Proposal" },
  { value: "Negotiation/Review", label: "Negotiation" },
  { value: "Closed Won", label: "Closed Won" },
  { value: "Closed Lost", label: "Closed Lost" },
] as const;
const closedStages: ReadonlySet<string> = new Set([
  "Closed Won",
  "Closed Lost",
]);

const meta = (
  name: string,
  label: string,
  type: string,
  updateable: boolean,
  extra: Partial<FieldMeta> = {}
): FieldMeta => ({ name, label, type, updateable, custom: false, ...extra });

/** Each object's fields as its describe lists them. */
const describeOf: ReadonlyMap<string, readonly FieldMeta[]> = new Map([
  [
    "Contact",
    [
      meta("Id", "Contact ID", "id", false),
      meta("FirstName", "First Name", "string", true),
      meta("LastName", "Last Name", "string", true),
      meta("Name", "Full Name", "string", false),
      meta("Email", "Email", "email", true),
      meta("Title", "Title", "string", true),
      meta("AccountId", "Account ID", "reference", true),
      meta("LastModifiedDate", "Last Modified Date", "datetime", false),
      meta("Twitter_Handle__c", "Twitter handle", "string", true, {
        custom: true,
      }),
    ],
  ],
  [
    "Account",
    [
      meta("Id", "Account ID", "id", false),
      meta("Name", "Account Name", "string", true),
      meta("Website", "Website", "url", true),
      meta("LastModifiedDate", "Last Modified Date", "datetime", false),
      meta("Tier__c", "Tier", "picklist", true, {
        custom: true,
        picklist: [
          { value: "Gold", label: "Gold" },
          { value: "Silver", label: "Silver" },
        ],
      }),
    ],
  ],
  [
    "Opportunity",
    [
      meta("Id", "Opportunity ID", "id", false),
      meta("Name", "Name", "string", true),
      meta("StageName", "Stage", "picklist", true, { picklist: stagePicklist }),
      meta("Amount", "Amount", "currency", true),
      meta("CloseDate", "Close Date", "date", true),
      meta("IsClosed", "Closed", "boolean", false),
      meta("LastActivityDate", "Last Activity", "date", false),
      meta("LastModifiedDate", "Last Modified Date", "datetime", false),
      meta("AccountId", "Account ID", "reference", true),
      meta("OwnerId", "Owner ID", "reference", true),
      meta("IsWon", "Won", "boolean", false),
      meta("Seats__c", "Seats", "double", true, { custom: true }),
      meta("Score__c", "Score", "double", false, {
        custom: true,
        calculated: true,
      }),
    ],
  ],
  [
    "Lead",
    [
      meta("Id", "Lead ID", "id", false),
      meta("FirstName", "First Name", "string", true),
      meta("LastName", "Last Name", "string", true),
      meta("Name", "Full Name", "string", false),
      meta("Company", "Company", "string", true),
      meta("Email", "Email", "email", true),
      meta("Title", "Title", "string", true),
      meta("Status", "Lead Status", "picklist", true, {
        picklist: [
          { value: "Open - Not Contacted", label: "Open" },
          { value: "Working - Contacted", label: "Working" },
          { value: "Closed - Converted", label: "Converted" },
        ],
      }),
      meta("LeadSource", "Lead Source", "picklist", true, {
        picklist: [
          { value: "Web", label: "Web" },
          { value: "Partner Referral", label: "Partner referral" },
        ],
      }),
      meta("IsConverted", "Converted", "boolean", false),
      meta("CreatedDate", "Created Date", "datetime", false),
      meta("OwnerId", "Owner ID", "reference", true),
      meta("LastModifiedDate", "Last Modified Date", "datetime", false),
    ],
  ],
]);

/** Objects with no describe here, by their fields and types. */
const pseudoFields: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map<
  string,
  ReadonlyMap<string, string>
>([
  [
    "Activity",
    new Map(
      Object.entries({
        Id: "id",
        Subject: "string",
        Description: "textarea",
        ActivityDate: "date",
        ActivitySubtype: "picklist",
        IsTask: "boolean",
        Status: "picklist",
        LastModifiedDate: "datetime",
      })
    ),
  ],
  [
    "OpportunityContactRole",
    new Map(
      Object.entries({
        Id: "id",
        OpportunityId: "reference",
        ContactId: "reference",
      })
    ),
  ],
  ["User", new Map(Object.entries({ Id: "id", Name: "string" }))],
  [
    "Task",
    new Map(
      Object.entries({
        Id: "id",
        Subject: "string",
        Description: "textarea",
        ActivityDate: "date",
        Status: "picklist",
        WhoId: "reference",
        WhatId: "reference",
        OwnerId: "reference",
        IsClosed: "boolean",
        LastModifiedDate: "datetime",
      })
    ),
  ],
  [
    "TaskStatus",
    new Map(
      Object.entries({
        ApiName: "string",
        MasterLabel: "string",
        IsClosed: "boolean",
        IsDefault: "boolean",
        SortOrder: "int",
      })
    ),
  ],
]);

const taskStatuses: readonly Row[] = [
  {
    ApiName: "Not Started",
    MasterLabel: "Not Started",
    IsClosed: false,
    IsDefault: true,
    SortOrder: 1,
  },
  {
    ApiName: "In Progress",
    MasterLabel: "In Progress",
    IsClosed: false,
    IsDefault: false,
    SortOrder: 2,
  },
  {
    ApiName: "Completed",
    MasterLabel: "Completed",
    IsClosed: true,
    IsDefault: false,
    SortOrder: 3,
  },
];

const prefixOf: ReadonlyMap<string, string> = new Map([
  ["Account", "001"],
  ["Contact", "003"],
  ["Opportunity", "006"],
  ["Task", "00T"],
  ["Lead", "00Q"],
  ["User", "005"],
  ["OpportunityContactRole", "00K"],
]);

/** Lookups from one object to another, by the field that holds the id. */
interface Lookup {
  readonly object: string;
  readonly key: string;
}

/** By `<object>.<relationship>`. */
const lookups: ReadonlyMap<string, Lookup> = new Map([
  ["Contact.Account", { object: "Account", key: "AccountId" }],
  ["Opportunity.Account", { object: "Account", key: "AccountId" }],
  ["Opportunity.Owner", { object: "User", key: "OwnerId" }],
  ["Lead.Owner", { object: "User", key: "OwnerId" }],
  ["OpportunityContactRole.Contact", { object: "Contact", key: "ContactId" }],
  [
    "OpportunityContactRole.Opportunity",
    { object: "Opportunity", key: "OpportunityId" },
  ],
]);

type Child =
  | { readonly object: string; readonly key: string }
  | {
      readonly activities: "closed" | "open";
      readonly key: "WhoId" | "WhatId";
    };

/** By `<object>.<child relationship>`. */
const children: ReadonlyMap<string, Child> = new Map<string, Child>([
  [
    "Opportunity.OpportunityContactRoles",
    { object: "OpportunityContactRole", key: "OpportunityId" },
  ],
  ["Opportunity.ActivityHistories", { activities: "closed", key: "WhatId" }],
  ["Opportunity.OpenActivities", { activities: "open", key: "WhatId" }],
  [
    "Contact.OpportunityContactRoles",
    { object: "OpportunityContactRole", key: "ContactId" },
  ],
  ["Contact.ActivityHistories", { activities: "closed", key: "WhoId" }],
  ["Contact.OpenActivities", { activities: "open", key: "WhoId" }],
  ["Account.Contacts", { object: "Contact", key: "AccountId" }],
  ["Account.Opportunities", { object: "Opportunity", key: "AccountId" }],
  ["Account.ActivityHistories", { activities: "closed", key: "WhatId" }],
  ["Account.OpenActivities", { activities: "open", key: "WhatId" }],
]);

interface FieldValue {
  readonly value: Scalar;
  readonly type: string;
}

class SoqlError extends Error {
  constructor(
    readonly errorCode: string,
    message: string
  ) {
    super(message);
  }
}

// ---- SOQL: tokens, a parser for the subset, and an evaluator ----

type Token =
  | { readonly t: "word"; readonly v: string }
  | { readonly t: "str"; readonly v: string }
  | { readonly t: "num"; readonly v: number }
  | { readonly t: "date"; readonly v: string }
  | { readonly t: "punct"; readonly v: string };

const escapes: ReadonlyMap<string, string> = new Map([
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["b", "\b"],
  ["f", "\f"],
  ['"', '"'],
  ["'", "'"],
  ["\\", "\\"],
]);

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < text.length) {
    const char = text[at] ?? "";
    if (/\s/u.test(char)) {
      at += 1;
      continue;
    }
    if (char === "'") {
      let value = "";
      at += 1;
      for (;;) {
        const next = text[at];
        if (next === undefined) {
          throw new SoqlError("MALFORMED_QUERY", "unterminated string");
        }
        if (next === "\\") {
          const escaped = escapes.get(text[at + 1] ?? "");
          if (escaped === undefined) {
            throw new SoqlError(
              "MALFORMED_QUERY",
              "Invalid string literal: bad escape"
            );
          }
          value += escaped;
          at += 2;
          continue;
        }
        if (next === "'") {
          at += 1;
          break;
        }
        value += next;
        at += 1;
      }
      tokens.push({ t: "str", v: value });
      continue;
    }
    const date =
      /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?/u.exec(
        text.slice(at)
      );
    if (date) {
      tokens.push({ t: "date", v: date[0] });
      at += date[0].length;
      continue;
    }
    const number = /^-?\d+(?:\.\d+)?/u.exec(text.slice(at));
    if (number) {
      tokens.push({ t: "num", v: Number(number[0]) });
      at += number[0].length;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_.]*/u.exec(text.slice(at));
    if (word) {
      tokens.push({ t: "word", v: word[0] });
      at += word[0].length;
      continue;
    }
    const punct = /^(?:!=|<=|>=|[(),=<>])/u.exec(text.slice(at));
    if (punct) {
      tokens.push({ t: "punct", v: punct[0] });
      at += punct[0].length;
      continue;
    }
    throw new SoqlError("MALFORMED_QUERY", `unexpected '${char}'`);
  }
  return tokens;
}

type Literal =
  | { readonly kind: "str"; readonly v: string }
  | { readonly kind: "num"; readonly v: number }
  | { readonly kind: "bool"; readonly v: boolean }
  | { readonly kind: "null" }
  | { readonly kind: "date"; readonly v: string };

type Cond =
  | { readonly kind: "and"; readonly parts: readonly Cond[] }
  | { readonly kind: "or"; readonly parts: readonly Cond[] }
  | {
      readonly kind: "cmp";
      readonly path: string;
      readonly op: string;
      readonly value: Literal;
    }
  | { readonly kind: "in"; readonly path: string; readonly values: Literal[] };

type Selected =
  | { readonly kind: "path"; readonly path: string; readonly label: boolean }
  | { readonly kind: "count" }
  | { readonly kind: "sub"; readonly query: Query };

interface Order {
  readonly path: string;
  readonly desc: boolean;
  readonly nullsFirst: boolean;
}

interface Query {
  readonly fields: readonly Selected[];
  readonly from: string;
  /** `USING SCOPE mine`, the one scope this fake knows. */
  readonly scope: string | undefined;
  readonly where: Cond | undefined;
  readonly order: readonly Order[];
  readonly limit: number | undefined;
}

class Parser {
  private at = 0;
  constructor(private readonly tokens: readonly Token[]) {}

  private peek() {
    return this.tokens[this.at];
  }
  private isWord(word: string, token = this.peek()) {
    return token?.t === "word" && token.v.toUpperCase() === word;
  }
  private isPunct(punct: string) {
    const token = this.peek();
    return token?.t === "punct" && token.v === punct;
  }
  private expectWord(word: string) {
    if (!this.isWord(word)) {
      throw new SoqlError("MALFORMED_QUERY", `expected ${word}`);
    }
    this.at += 1;
  }
  private expectPunct(punct: string) {
    if (!this.isPunct(punct)) {
      throw new SoqlError("MALFORMED_QUERY", `expected ${punct}`);
    }
    this.at += 1;
  }
  private path() {
    const token = this.peek();
    if (token?.t !== "word") {
      throw new SoqlError("MALFORMED_QUERY", "expected a field");
    }
    this.at += 1;
    return token.v;
  }

  done() {
    return this.at >= this.tokens.length;
  }

  query(): Query {
    this.expectWord("SELECT");
    const fields: Selected[] = [];
    for (;;) {
      if (this.isPunct("(")) {
        this.at += 1;
        fields.push({ kind: "sub", query: this.query() });
        this.expectPunct(")");
      } else if (this.isWord("TOLABEL")) {
        this.at += 1;
        this.expectPunct("(");
        fields.push({ kind: "path", path: this.path(), label: true });
        this.expectPunct(")");
      } else if (this.isWord("COUNT")) {
        this.at += 1;
        this.expectPunct("(");
        this.expectPunct(")");
        fields.push({ kind: "count" });
      } else {
        fields.push({ kind: "path", path: this.path(), label: false });
      }
      if (!this.isPunct(",")) break;
      this.at += 1;
    }
    this.expectWord("FROM");
    const from = this.path();
    let scope: string | undefined;
    if (this.isWord("USING")) {
      this.at += 1;
      this.expectWord("SCOPE");
      scope = this.path().toLowerCase();
      if (scope !== "mine") {
        throw new SoqlError("MALFORMED_QUERY", `scope ${scope}`);
      }
    }
    let where: Cond | undefined;
    if (this.isWord("WHERE")) {
      this.at += 1;
      where = this.condition();
    }
    const order: Order[] = [];
    if (this.isWord("ORDER")) {
      this.at += 1;
      this.expectWord("BY");
      for (;;) {
        const path = this.path();
        let desc = false;
        if (this.isWord("ASC")) this.at += 1;
        else if (this.isWord("DESC")) {
          desc = true;
          this.at += 1;
        }
        let nullsFirst = !desc;
        if (this.isWord("NULLS")) {
          this.at += 1;
          if (this.isWord("FIRST")) nullsFirst = true;
          else if (this.isWord("LAST")) nullsFirst = false;
          else throw new SoqlError("MALFORMED_QUERY", "NULLS FIRST or LAST");
          this.at += 1;
        }
        order.push({ path, desc, nullsFirst });
        if (!this.isPunct(",")) break;
        this.at += 1;
      }
    }
    let limit: number | undefined;
    if (this.isWord("LIMIT")) {
      this.at += 1;
      const token = this.peek();
      if (token?.t !== "num") {
        throw new SoqlError("MALFORMED_QUERY", "LIMIT takes a number");
      }
      limit = token.v;
      this.at += 1;
    }
    return { fields, from, scope, where, order, limit };
  }

  /** `AND` and `OR` never meet at one level without brackets, as in SOQL. */
  private condition(): Cond {
    const parts = [this.factor()];
    let joiner: "and" | "or" | undefined;
    for (;;) {
      const next = this.isWord("AND")
        ? "and"
        : this.isWord("OR")
          ? "or"
          : undefined;
      if (next === undefined) break;
      if (joiner !== undefined && joiner !== next) {
        throw new SoqlError(
          "MALFORMED_QUERY",
          "unexpected token: AND and OR need brackets"
        );
      }
      joiner = next;
      this.at += 1;
      parts.push(this.factor());
    }
    return joiner === undefined || parts.length === 1
      ? (parts[0] ?? { kind: "and", parts: [] })
      : { kind: joiner, parts };
  }

  private factor(): Cond {
    if (this.isPunct("(")) {
      this.at += 1;
      const inner = this.condition();
      this.expectPunct(")");
      return inner;
    }
    const path = this.path();
    if (this.isWord("IN")) {
      this.at += 1;
      this.expectPunct("(");
      const values = [this.literal()];
      while (this.isPunct(",")) {
        this.at += 1;
        values.push(this.literal());
      }
      this.expectPunct(")");
      return { kind: "in", path, values };
    }
    const token = this.peek();
    if (
      token?.t !== "punct" ||
      !["=", "!=", "<", ">", "<=", ">="].includes(token.v)
    ) {
      throw new SoqlError("MALFORMED_QUERY", "expected an operator");
    }
    this.at += 1;
    return { kind: "cmp", path, op: token.v, value: this.literal() };
  }

  private literal(): Literal {
    const token = this.peek();
    this.at += 1;
    if (token?.t === "str") return { kind: "str", v: token.v };
    if (token?.t === "num") return { kind: "num", v: token.v };
    if (token?.t === "date") return { kind: "date", v: token.v };
    if (this.isWord("NULL", token)) return { kind: "null" };
    if (this.isWord("TRUE", token)) return { kind: "bool", v: true };
    if (this.isWord("FALSE", token)) return { kind: "bool", v: false };
    throw new SoqlError("MALFORMED_QUERY", "expected a value");
  }
}

export function parseSoql(text: string): Query {
  const parser = new Parser(tokenize(text));
  const query = parser.query();
  if (!parser.done()) {
    throw new SoqlError("MALFORMED_QUERY", "unexpected token after the query");
  }
  return query;
}

// ---- the fake ----

export interface FakeSalesforceSeed {
  readonly Account?: readonly Row[];
  readonly Contact?: readonly Row[];
  readonly Opportunity?: readonly Row[];
  /** Tasks with WhoId and WhatId, Status and ActivityDate. */
  readonly Task?: readonly Row[];
  readonly OpportunityContactRole?: readonly Row[];
  readonly Lead?: readonly Row[];
  /** Users beside the connected one, who is always there as "Ana Gomez". */
  readonly User?: readonly Row[];
}

export interface FakeSalesforceWrite {
  readonly method: string;
  readonly path: string;
  readonly body: string;
}

interface WireRequestLike {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const json = (body: JsonValue, status = 200) => Response.json(body, { status });
const sfError = (status: number, errorCode: string, message: string) =>
  json([{ message, errorCode }], status);

function challengeOf(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url");
}

export class FakeSalesforce {
  readonly writes: FakeSalesforceWrite[] = [];
  readonly revoked: string[] = [];
  /** Every request to a host that is neither the login host nor the org's. */
  readonly strayHosts: string[] = [];
  /** Every SOQL text the fake answered, in order. */
  readonly queries: string[] = [];
  introspectFails = false;
  rotateRefresh = false;
  /** A duplicate rule on contacts by email, as an org's admin can set one. */
  duplicateRule = false;
  private readonly tables = new Map<string, Map<string, Row>>();
  private readonly codes = new Map<
    string,
    { readonly challenge: string; readonly redirectUri: string }
  >();
  private readonly accessTokens = new Set<string>();
  private readonly refreshTokens = new Set<string>();
  private planted: { status: number; errorCode: string }[] = [];
  private counter = 0;

  constructor(
    private readonly client: {
      readonly clientId: string;
      readonly clientSecret: string;
    },
    seed: FakeSalesforceSeed = {},
    private readonly clock: () => number = Date.now
  ) {
    for (const object of [
      "Account",
      "Contact",
      "Opportunity",
      "Task",
      "OpportunityContactRole",
      "Lead",
      "User",
    ] as const) {
      const table = new Map<string, Row>();
      const seeded =
        object === "User"
          ? [{ Id: userId, Name: "Ana Gomez" }, ...(seed.User ?? [])]
          : (seed[object] ?? []);
      for (const row of seeded) {
        const id = textOf(row.Id) ?? this.newId(object);
        table.set(id, {
          LastModifiedDate: new Date(this.clock()).toISOString(),
          ...row,
          Id: id,
        });
      }
      this.tables.set(object, table);
    }
  }

  private newId(object: string) {
    this.counter += 1;
    return `${prefixOf.get(object) ?? "a00"}${String(this.counter + 900).padStart(15, "0")}`;
  }

  private table(object: string) {
    const table = this.tables.get(object);
    if (!table) throw new SoqlError("INVALID_TYPE", `sObject type '${object}'`);
    return table;
  }

  /** A row as it stands, with what Salesforce works out itself. */
  row(object: string, id: string): Row | undefined {
    const stored = this.tables.get(object)?.get(id);
    if (!stored) return undefined;
    if (object === "Contact" || object === "Lead") {
      return {
        ...stored,
        Name: [stored.FirstName, stored.LastName].filter(Boolean).join(" "),
      };
    }
    if (object === "Task") {
      return { ...stored, IsClosed: this.closedStatus(stored.Status) };
    }
    if (object === "Opportunity") {
      const closedTasks = [...this.table("Task").values()].filter(
        (task) => task.WhatId === id && this.closedStatus(task.Status)
      );
      const latest = [
        stored.LastActivityDate,
        ...closedTasks.map((task) => task.ActivityDate),
      ]
        .flatMap((value) => textOf(value) ?? [])
        .toSorted()
        .at(-1);
      return {
        ...stored,
        IsClosed: closedStages.has(String(stored.StageName)),
        IsWon: stored.StageName === "Closed Won",
        LastActivityDate: latest ?? null,
      };
    }
    return stored;
  }

  rows(object: string): Row[] {
    return [...this.table(object).keys()].flatMap((id) => {
      const row = this.row(object, id);
      return row === undefined ? [] : [row];
    });
  }

  private closedStatus(status: Scalar | undefined) {
    return taskStatuses.some(
      (one) => one.ApiName === status && one.IsClosed === true
    );
  }

  /** The next data call answers this error, once. */
  failNext(errorCode: string, status: number) {
    this.planted.push({ status, errorCode });
  }

  /** An access token for a session already agreed, for tests of the data API alone. */
  session() {
    return this.issue(false).access;
  }

  /** Every access token stops working, as a session timeout does. */
  expireSessions() {
    this.accessTokens.clear();
  }

  /** What the person agreeing at the authorize link gives back to the redirect. */
  consent(authorizeUrl: string) {
    const url = new URL(authorizeUrl);
    const params = url.searchParams;
    if (
      url.host !== loginHost ||
      url.pathname !== "/services/oauth2/authorize" ||
      params.get("response_type") !== "code" ||
      params.get("client_id") !== this.client.clientId ||
      params.get("code_challenge_method") !== "S256"
    ) {
      throw new Error("The fake refused that authorize link.");
    }
    this.counter += 1;
    const code = `aPrx-fake-code-${String(this.counter)}`;
    this.codes.set(code, {
      challenge: params.get("code_challenge") ?? "",
      redirectUri: params.get("redirect_uri") ?? "",
    });
    return { code, state: params.get("state") ?? "" };
  }

  async handle(request: Request) {
    return this.handleWire({
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body: await request.text(),
    });
  }

  handleWire(request: WireRequestLike): Response {
    const url = new URL(request.url);
    if (url.host !== loginHost && url.host !== instanceHost) {
      this.strayHosts.push(url.host);
      return new Response("not here", { status: 421 });
    }
    if (url.pathname.startsWith("/services/oauth2/")) {
      return this.oauth(url, request);
    }
    if (url.pathname.startsWith("/id/")) return this.identity(request);
    if (url.host !== instanceHost || !url.pathname.startsWith(apiRoot)) {
      return sfError(404, "NOT_FOUND", "The requested resource does not exist");
    }
    const bearer = /^Bearer (\S+)$/u.exec(
      request.headers.authorization ?? ""
    )?.[1];
    if (bearer === undefined || !this.accessTokens.has(bearer)) {
      return sfError(401, "INVALID_SESSION_ID", "Session expired or invalid");
    }
    const planted = this.planted.shift();
    if (planted) {
      return sfError(planted.status, planted.errorCode, "planted");
    }
    try {
      return this.data(url, request);
    } catch (cause) {
      if (cause instanceof SoqlError) {
        return sfError(400, cause.errorCode, cause.message);
      }
      throw cause;
    }
  }

  private oauth(url: URL, request: WireRequestLike): Response {
    const form = new URLSearchParams(request.body);
    const clientOk =
      form.get("client_id") === this.client.clientId &&
      form.get("client_secret") === this.client.clientSecret;
    if (url.pathname === "/services/oauth2/token") {
      if (!clientOk) {
        return json(
          { error: "invalid_client", error_description: "invalid client" },
          400
        );
      }
      if (form.get("grant_type") === "authorization_code") {
        const held = this.codes.get(form.get("code") ?? "");
        this.codes.delete(form.get("code") ?? "");
        if (
          !held ||
          held.redirectUri !== form.get("redirect_uri") ||
          held.challenge !== challengeOf(form.get("code_verifier") ?? "")
        ) {
          return json(
            {
              error: "invalid_grant",
              error_description: "authentication failure",
            },
            400
          );
        }
        return json(this.issue(true).answer);
      }
      if (form.get("grant_type") === "refresh_token") {
        if (!this.refreshTokens.has(form.get("refresh_token") ?? "")) {
          return json(
            {
              error: "invalid_grant",
              error_description: "expired access/refresh token",
            },
            400
          );
        }
        if (this.rotateRefresh) {
          this.refreshTokens.delete(form.get("refresh_token") ?? "");
        }
        return json(this.issue(this.rotateRefresh).answer);
      }
      return json({ error: "unsupported_grant_type" }, 400);
    }
    if (url.pathname === "/services/oauth2/introspect") {
      if (this.introspectFails) return json({ error: "server_error" }, 500);
      if (!clientOk) return json({ error: "invalid_client" }, 401);
      const token = form.get("token") ?? "";
      if (!this.accessTokens.has(token)) return json({ active: false });
      const now = Math.floor(this.clock() / 1000);
      return json({
        active: true,
        scope: "api refresh_token",
        client_id: this.client.clientId,
        token_type: "access_token",
        iat: now,
        exp: now + 7200,
      });
    }
    if (url.pathname === "/services/oauth2/revoke") {
      const token = form.get("token") ?? "";
      if (this.refreshTokens.delete(token) || this.accessTokens.delete(token)) {
        this.revoked.push(token);
        return new Response(null, { status: 200 });
      }
      return json(
        { error: "invalid_token", error_description: "invalid token" },
        400
      );
    }
    return json({ error: "not_found" }, 404);
  }

  private issue(withRefresh: boolean) {
    this.counter += 1;
    const access = `00D5g!AQ-fake-access-${String(this.counter)}`;
    this.accessTokens.add(access);
    const refresh = withRefresh
      ? `5Aep-fake-refresh-${String(this.counter)}`
      : undefined;
    if (refresh !== undefined) this.refreshTokens.add(refresh);
    const answer = new Map([
      ["access_token", access],
      ["signature", "fake-signature"],
      ["scope", "refresh_token api id"],
      ["instance_url", fakeSalesforceInstance],
      ["id", `https://${loginHost}/id/${orgId}/${userId}`],
      ["token_type", "Bearer"],
      ["issued_at", String(this.clock())],
    ]);
    if (refresh !== undefined) answer.set("refresh_token", refresh);
    return { access, answer: Object.fromEntries(answer) };
  }

  private identity(request: WireRequestLike): Response {
    const bearer = /^Bearer (\S+)$/u.exec(
      request.headers.authorization ?? ""
    )?.[1];
    if (bearer === undefined || !this.accessTokens.has(bearer)) {
      return new Response("Bad_OAuth_Token", { status: 403 });
    }
    return json({
      id: `https://${loginHost}/id/${orgId}/${userId}`,
      user_id: userId,
      organization_id: orgId,
      username: "ana@northwind-dev.example",
      display_name: "Ana Gomez",
    });
  }

  private data(url: URL, request: WireRequestLike): Response {
    const path = url.pathname.slice(apiRoot.length);
    if (path === "/query" && request.method === "GET") {
      const text = url.searchParams.get("q") ?? "";
      this.queries.push(text);
      return json(this.run(parseSoql(text)));
    }
    if (path === "/parameterizedSearch" && request.method === "POST") {
      return this.search(request.body);
    }
    const describe = /^\/sobjects\/(\w+)\/describe$/u.exec(path);
    if (describe && request.method === "GET") {
      const fields = describeOf.get(describe[1] ?? "");
      if (!fields) return sfError(404, "NOT_FOUND", "no such object");
      return json({
        name: describe[1] ?? "",
        fields: fields.map((field) => ({
          name: field.name,
          label: field.label,
          type: field.type,
          updateable: field.updateable,
          createable: field.updateable,
          custom: field.custom,
          calculated: field.calculated ?? false,
          nillable: true,
          picklistValues: (field.picklist ?? []).map((value) =>
            Object.assign({ active: true, defaultValue: false }, value)
          ),
        })),
      });
    }
    if (path === "/composite/sobjects" && request.method === "POST") {
      return this.composite(request);
    }
    const one = /^\/sobjects\/(\w+)\/(\w+)$/u.exec(path);
    if (one && request.method === "PATCH") {
      return this.patch(one[1] ?? "", one[2] ?? "", request);
    }
    if (path === "/sobjects/Contact" && request.method === "POST") {
      return this.createContact(request);
    }
    return sfError(404, "NOT_FOUND", "The requested resource does not exist");
  }

  // ---- query evaluation ----

  private typeOf(object: string, field: string): string | undefined {
    const listed = describeOf.get(object)?.find((one) => one.name === field);
    if (listed) return listed.type;
    return pseudoFields.get(object)?.get(field);
  }

  private rowsOf(object: string): Row[] {
    if (object === "TaskStatus") return [...taskStatuses];
    return this.rows(object);
  }

  /** A path's value on a row, following a lookup, with its type for checks. */
  private valueAt(object: string, row: Row, path: string): FieldValue {
    const [head, ...rest] = path.split(".");
    if (rest.length === 0) {
      const type = this.typeOf(object, head ?? "");
      if (type === undefined) {
        throw new SoqlError(
          "INVALID_FIELD",
          `No such column '${head ?? ""}' on entity '${object}'`
        );
      }
      return { value: row[head ?? ""] ?? null, type };
    }
    const lookup = lookups.get(`${object}.${head ?? ""}`);
    if (!lookup) {
      throw new SoqlError(
        "INVALID_FIELD",
        `Didn't understand relationship '${head ?? ""}'`
      );
    }
    const id = row[lookup.key];
    const linked = textOf(id);
    const target =
      linked === undefined ? undefined : this.row(lookup.object, linked);
    const inner = this.valueAt(lookup.object, target ?? {}, rest.join("."));
    return target ? inner : { value: null, type: inner.type };
  }

  private matches(object: string, row: Row, cond: Cond): boolean {
    if (cond.kind === "and" || cond.kind === "or") {
      const each = (part: Cond) => this.matches(object, row, part);
      return cond.kind === "and"
        ? cond.parts.every(each)
        : cond.parts.some(each);
    }
    const { value, type } = this.valueAt(object, row, cond.path);
    if (cond.kind === "in") {
      return cond.values.some((literal) =>
        this.compare(value, type, "=", literal)
      );
    }
    return this.compare(value, type, cond.op, cond.value);
  }

  private compare(value: Scalar, type: string, op: string, literal: Literal) {
    const timed = type === "date" || type === "datetime";
    if (literal.kind === "null") {
      if (op === "=") return value === null;
      if (op === "!=") return value !== null;
      throw new SoqlError("MALFORMED_QUERY", "null takes = or != only");
    }
    if (timed && literal.kind !== "date") {
      throw new SoqlError(
        "MALFORMED_QUERY",
        "value of filter criterion must be of type date and should not be enclosed in quotes"
      );
    }
    if (type === "boolean" && literal.kind !== "bool") {
      throw new SoqlError(
        "MALFORMED_QUERY",
        "a boolean field takes true or false"
      );
    }
    if (value === null) return op === "!=";
    let left: number | string | boolean = value;
    let right: number | string | boolean = literal.v;
    if (timed && literal.kind === "date") {
      if (literal.v.includes("T")) {
        left = Date.parse(String(value));
        right = Date.parse(literal.v);
      } else {
        left = String(value).slice(0, 10);
        right = literal.v;
      }
    }
    // Text compares without case in SOQL, as Salesforce does.
    if (literal.kind === "str" && !timed) {
      left = String(value).toLowerCase();
      right = literal.v.toLowerCase();
    }
    if (op === "=") return left === right;
    if (op === "!=") return left !== right;
    if (op === "<") return left < right;
    if (op === ">") return left > right;
    if (op === "<=") return left <= right;
    return left >= right;
  }

  private sorted(object: string, rows: Row[], order: readonly Order[]) {
    return rows.toSorted((left, right) => {
      for (const key of order) {
        const a = this.valueAt(object, left, key.path).value;
        const b = this.valueAt(object, right, key.path).value;
        if (a === b) continue;
        if (a === null) return key.nullsFirst ? -1 : 1;
        if (b === null) return key.nullsFirst ? 1 : -1;
        const less = a < b ? -1 : 1;
        return key.desc ? -less : less;
      }
      return 0;
    });
  }

  private labelOf(object: string, field: string, value: Scalar) {
    const picklist = describeOf
      .get(object)
      ?.find((one) => one.name === field)?.picklist;
    return picklist?.find((one) => one.value === value)?.label ?? value;
  }

  /** One row as the API answers it: selected fields, lookups nested, children as lists. */
  private answerRow(
    object: string,
    row: Row,
    fields: readonly Selected[]
  ): JsonValue {
    const out = new Map<string, JsonValue>([
      [
        "attributes",
        {
          type: object,
          url: `${apiRoot}/sobjects/${object}/${String(row.Id ?? "")}`,
        },
      ],
    ]);
    const related = new Map<string, Map<string, JsonValue> | null>();
    for (const field of fields) {
      if (field.kind === "count") continue;
      if (field.kind === "sub") {
        out.set(field.query.from, this.child(object, row, field.query));
        continue;
      }
      const parts = field.path.split(".");
      const { value } = this.valueAt(object, row, field.path);
      const shown =
        field.label && parts.length === 1
          ? this.labelOf(object, field.path, value)
          : value;
      if (parts.length === 1) {
        out.set(field.path, shown);
        continue;
      }
      // A lookup: nested under its relationship name, or null when there is none.
      const [relation = "", leaf = ""] = parts;
      const lookup = lookups.get(`${object}.${relation}`);
      if (lookup === undefined || textOf(row[lookup.key]) === undefined) {
        related.set(relation, null);
        continue;
      }
      const nested =
        related.get(relation) ??
        new Map<string, JsonValue>([["attributes", { type: lookup.object }]]);
      nested.set(leaf, shown);
      related.set(relation, nested);
    }
    for (const [relation, nested] of related) {
      out.set(relation, nested === null ? null : Object.fromEntries(nested));
    }
    return Object.fromEntries(out);
  }

  private child(object: string, row: Row, query: Query) {
    const relation = children.get(`${object}.${query.from}`);
    if (!relation) {
      throw new SoqlError(
        "INVALID_TYPE",
        `Didn't understand relationship '${query.from}' in FROM part of query call`
      );
    }
    let rows: Row[];
    let childObject: string;
    if ("activities" in relation) {
      childObject = "Activity";
      rows = this.rows("Task")
        .filter(
          (task) =>
            task[relation.key] === row.Id &&
            this.closedStatus(task.Status) ===
              (relation.activities === "closed")
        )
        .map((task) => ({
          Id: task.Id ?? null,
          Subject: task.Subject ?? null,
          Description: task.Description ?? null,
          ActivityDate: task.ActivityDate ?? null,
          ActivitySubtype: task.TaskSubtype ?? "Task",
          IsTask: true,
          Status: task.Status ?? null,
          LastModifiedDate: task.LastModifiedDate ?? null,
        }));
    } else {
      childObject = relation.object;
      rows = this.rows(relation.object).filter(
        (one) => one[relation.key] === row.Id
      );
    }
    const answer = this.select(childObject, rows, query);
    return answer.records.length === 0 ? null : answer;
  }

  private select(object: string, all: Row[], query: Query) {
    const { where } = query;
    const kept = where
      ? all.filter((row) => this.matches(object, row, where))
      : all;
    const ordered = this.sorted(object, kept, query.order);
    const limited =
      query.limit === undefined ? ordered : ordered.slice(0, query.limit);
    if (query.fields.some((field) => field.kind === "count")) {
      return { totalSize: kept.length, done: true, records: [] };
    }
    return {
      totalSize: limited.length,
      done: true,
      records: limited.map((row) => this.answerRow(object, row, query.fields)),
    };
  }

  private run(query: Query) {
    const rows = this.rowsOf(query.from);
    return this.select(
      query.from,
      query.scope === "mine"
        ? rows.filter((row) => row.OwnerId === userId)
        : rows,
      query
    );
  }

  // ---- search and writes ----

  private search(body: string): Response {
    const said = bodyOf(body, searchBodySchema);
    if (said === undefined) return sfError(400, "JSON_PARSER_ERROR", "body");
    const q = said.q.trim();
    if (q.length < 2) {
      return sfError(
        400,
        "INVALID_SEARCH",
        "search term must be longer than one character"
      );
    }
    const words = q.toLowerCase().split(/\s+/u);
    const found: { attributes: { type: string; url: string }; Id: string }[] =
      [];
    for (const sobject of said.sobjects) {
      const object = sobject.name;
      const hits = this.rows(object)
        .filter((row) => {
          const text = [
            "Name",
            "FirstName",
            "LastName",
            "Email",
            "Website",
            "Title",
          ]
            .map((key) => String(row[key] ?? ""))
            .join(" ")
            .toLowerCase();
          return words.every((word) => text.includes(word));
        })
        .slice(0, sobject.limit ?? 25);
      for (const hit of hits) {
        found.push({
          attributes: {
            type: object,
            url: `${apiRoot}/sobjects/${object}/${String(hit.Id ?? "")}`,
          },
          Id: String(hit.Id ?? ""),
        });
      }
    }
    return json({ searchRecords: found.slice(0, said.overallLimit ?? 200) });
  }

  /** A value checked against the field's type, as Salesforce checks a write. */
  private fieldProblem(object: string, field: string, value: Scalar) {
    const described = describeOf.get(object)?.find((one) => one.name === field);
    if (!described) return "INVALID_FIELD";
    if (!described.updateable) return "INVALID_FIELD_FOR_INSERT_UPDATE";
    if (
      described.picklist &&
      !described.picklist.some((one) => one.value === value)
    ) {
      return "INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST";
    }
    if (
      ["currency", "double", "int", "percent"].includes(described.type) &&
      !z.number().safeParse(value).success
    ) {
      return "JSON_PARSER_ERROR";
    }
    if (
      described.type === "date" &&
      !/^\d{4}-\d{2}-\d{2}$/u.test(String(value))
    ) {
      return "JSON_PARSER_ERROR";
    }
    return undefined;
  }

  private patch(object: string, id: string, request: WireRequestLike) {
    const row = this.tables.get(object)?.get(id);
    if (!row)
      return sfError(
        404,
        "NOT_FOUND",
        "Provided external ID field does not exist or is not accessible"
      );
    const fields = bodyOf(request.body, fieldsSchema);
    if (fields === undefined) {
      return sfError(400, "JSON_PARSER_ERROR", "body");
    }
    for (const [field, value] of Object.entries(fields)) {
      const problem = this.fieldProblem(object, field, value);
      if (problem) return sfError(400, problem, `${field}: ${problem}`);
    }
    this.writes.push({
      method: "PATCH",
      path: `${object}/${id}`,
      body: request.body,
    });
    this.tables.get(object)?.set(id, {
      ...row,
      ...fields,
      LastModifiedDate: new Date(this.clock()).toISOString(),
    });
    return new Response(null, { status: 204 });
  }

  private createContact(request: WireRequestLike) {
    const fields = bodyOf(request.body, fieldsSchema);
    if (fields === undefined) {
      return sfError(400, "JSON_PARSER_ERROR", "body");
    }
    const email = textOf(fields.Email)?.toLowerCase();
    if (!textOf(fields.LastName)) {
      return sfError(
        400,
        "REQUIRED_FIELD_MISSING",
        "Required fields are missing: [LastName]"
      );
    }
    for (const [field, value] of Object.entries(fields)) {
      const problem = this.fieldProblem("Contact", field, value);
      if (problem) return sfError(400, problem, `${field}: ${problem}`);
    }
    // The standard rule's gist: the same email, or the same first and last name.
    const twin = this.rows("Contact").find(
      (row) =>
        (email !== undefined &&
          String(row.Email ?? "").toLowerCase() === email) ||
        (String(row.FirstName ?? "") === String(fields.FirstName ?? "") &&
          String(row.LastName ?? "") === String(fields.LastName ?? ""))
    );
    if (this.duplicateRule && twin) {
      return json(
        [
          {
            duplicateResult: {
              allowSave: false,
              duplicateRule: "Standard_Contact_Duplicate_Rule",
              duplicateRuleEntityType: "Contact",
              errorMessage: "You're creating a duplicate record.",
              matchResults: [
                {
                  entityType: "Contact",
                  matchRecords: [
                    {
                      record: {
                        attributes: { type: "Contact" },
                        Id: twin.Id ?? null,
                      },
                    },
                  ],
                },
              ],
            },
            errorCode: "DUPLICATES_DETECTED",
            message: "You're creating a duplicate record.",
          },
        ],
        400
      );
    }
    const id = this.newId("Contact");
    this.writes.push({ method: "POST", path: "Contact", body: request.body });
    this.table("Contact").set(id, {
      ...fields,
      Id: id,
      LastModifiedDate: new Date(this.clock()).toISOString(),
    });
    return json({ id, success: true, errors: [] }, 201);
  }

  private composite(request: WireRequestLike) {
    const said = bodyOf(request.body, compositeBodySchema);
    if (said === undefined) return sfError(400, "JSON_PARSER_ERROR", "body");
    const { records } = said;
    const problems = records.map((record) => {
      if (record.attributes.type !== "Task") return "INVALID_TYPE";
      if (!taskStatuses.some((one) => one.ApiName === record.Status)) {
        return "INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST";
      }
      const who = record.WhoId;
      const what = record.WhatId;
      if (who !== undefined && !this.tables.get("Contact")?.has(who)) {
        return "INVALID_CROSS_REFERENCE_KEY";
      }
      if (
        what !== undefined &&
        !this.tables.get("Account")?.has(what) &&
        !this.tables.get("Opportunity")?.has(what)
      ) {
        return "INVALID_CROSS_REFERENCE_KEY";
      }
      if (
        record.ActivityDate !== undefined &&
        !/^\d{4}-\d{2}-\d{2}$/u.test(record.ActivityDate)
      ) {
        return "JSON_PARSER_ERROR";
      }
      return undefined;
    });
    if (said.allOrNone && problems.some(Boolean)) {
      return json(
        problems.map((problem) => ({
          id: null,
          success: false,
          errors: [
            {
              statusCode: problem ?? "ALL_OR_NONE_OPERATION_ROLLED_BACK",
              message: problem ?? "Record rolled back",
              fields: [],
            },
          ],
        }))
      );
    }
    this.writes.push({
      method: "POST",
      path: "composite/sobjects",
      body: request.body,
    });
    return json(
      records.map((record, at) => {
        if (problems[at]) {
          return {
            id: null,
            success: false,
            errors: [
              { statusCode: problems[at], message: problems[at], fields: [] },
            ],
          };
        }
        const id = this.newId("Task");
        this.table("Task").set(id, {
          Subject: record.Subject ?? null,
          Description: record.Description ?? null,
          ActivityDate: record.ActivityDate ?? null,
          Status: record.Status ?? null,
          WhoId: record.WhoId ?? null,
          WhatId: record.WhatId ?? null,
          Id: id,
          LastModifiedDate: new Date(this.clock()).toISOString(),
        });
        return { id, success: true, errors: [] };
      })
    );
  }
}
