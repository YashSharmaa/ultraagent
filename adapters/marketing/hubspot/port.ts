/**
 * HubSpot's marketing side over REST, on the same grant as its CRM, read from its reference
 * (retrieved 2026-11-21): lists on `/crm/lists/2026-09` with their size and edit history, marketing
 * emails with their stats, a period's totals from `statistics/list` and a create on
 * `/marketing/emails/2026-09`, campaigns, one campaign's assets a kind at a time and its
 * `reports/metrics` on `/marketing/campaigns/2026-09`, and forms on the legacy `/marketing/v3/forms`
 * with their submissions on `/form-integrations/v1/submissions`. Each call carries the person's own
 * access token and nothing that names them. Nothing read is kept here.
 *
 * "All" is all up to the number asked for, at most `readCap`: HubSpot's pages (its cursor, or a
 * list search's offset) are followed until then, and the answer says when there were more (DMKT2).
 *
 * Every request goes through `allowedRequest` first, a fixed list of methods and paths, because
 * the `content` scope a draft may ride on also reaches website pages and blogs: anything not on it
 * (a publish above all) is refused before it is sent. A draft is made with a name, a subject, the
 * words and the list, and never with `state`, `sendOnPublish` or `publishDate`, so it stays a draft
 * the person sends from HubSpot themselves.
 *
 * HubSpot dedupes nothing a call creates, so a draft is never sent twice: only a 429, which HubSpot
 * answers before it does anything, is waited out and tried again, paced by its `Retry-After`, as
 * the CRM adapter does. A 400 to a draft's body (nothing was made) is tried once more with its
 * words as plain text alone. Every HubSpot path and property name lives here and nowhere else.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";
import type { ConnectorAccess } from "@core/ports/connector";
import type {
  MarketingCampaign,
  MarketingCampaignAsset,
  MarketingEmail,
  MarketingEmailStats,
  MarketingList,
  MarketingPage,
  MarketingPort,
} from "@core/ports/marketing";

const apiRoot = "https://api.hubapi.com";
const callLimitMs = 10_000;
/** A 429 is waited out at most this many times, and never past the call's own limit. */
const rateRetries = 2;
const longestWaitMs = 4000;
/** The most any one read hands back, whatever was asked (DMKT2). */
const readCap = 200;
/** HubSpot's own page sizes: 100 for lists, emails, campaigns, forms and assets, 50 for submissions. */
const pageSize = 100;
const submissionPageSize = 50;
/** Counting a form's submissions for a period stops here, and says so. */
const submissionCountCap = 250;
/** Forms counted for a period at most, so one ask stays inside HubSpot's 110 calls in 10 s. */
const formsCountedCap = 20;
/** A list's size history is cut to this many points: the first, the last and evenly between. */
const historyPoints = 60;
const dayMs = 86_400_000;
/** A period left out is the last 30 days. */
const defaultPeriodDays = 30;

const listsRoot = "/crm/lists/2026-09";
const emailsRoot = "/marketing/emails/2026-09";
const campaignsRoot = "/marketing/campaigns/2026-09";
const formsRoot = "/marketing/v3/forms";
const submissionsRoot = "/form-integrations/v1/submissions/forms";
const accountPath = "/account-info/v3/details";

/** HubSpot's ids: a list's and an email's are numbers, a campaign's and a form's are GUIDs. */
const numericId = /^\d{1,20}$/u;
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** A campaign's asset kind as HubSpot names them (`MARKETING_EMAIL`, `FORM`, `OBJECT_LIST`). */
const assetKind = /^[A-Z][A-Z_]{1,39}$/u;

/**
 * Every request this adapter may send, by method and path. Nothing else leaves: no publish, no
 * website page, no blog, no send, whatever a scope would let through.
 */
export const allowedRequests: readonly {
  readonly method: "GET" | "POST";
  readonly path: RegExp;
}[] = [
  { method: "GET", path: /^\/account-info\/v3\/details$/u },
  { method: "POST", path: /^\/crm\/lists\/2026-09\/search$/u },
  { method: "GET", path: /^\/crm\/lists\/2026-09\/\d{1,20}$/u },
  {
    method: "GET",
    path: /^\/crm\/lists\/2026-09\/\d{1,20}\/size-and-edits-history\/between$/u,
  },
  { method: "GET", path: /^\/marketing\/emails\/2026-09$/u },
  { method: "GET", path: /^\/marketing\/emails\/2026-09\/statistics\/list$/u },
  { method: "POST", path: /^\/marketing\/emails\/2026-09$/u },
  { method: "GET", path: /^\/marketing\/campaigns\/2026-09$/u },
  {
    method: "GET",
    path: /^\/marketing\/campaigns\/2026-09\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/reports\/metrics|\/assets\/[A-Z][A-Z_]{1,39})?$/u,
  },
  { method: "GET", path: /^\/marketing\/v3\/forms$/u },
  {
    method: "GET",
    path: /^\/form-integrations\/v1\/submissions\/forms\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
  },
];

/** Whether this method and path are on the list above. */
export function allowedRequest(method: string, path: string) {
  return allowedRequests.some(
    (allowed) => allowed.method === method && allowed.path.test(path)
  );
}

/** Which part of Marketing Hub a call is on, for saying plainly what a plan lacks. */
type PlanPart = "campaigns" | "emails";

const planNeeds: Readonly<Record<PlanPart, string>> = {
  campaigns:
    "Your HubSpot plan, or this connection, doesn't include campaigns: they need Marketing Hub Professional or Enterprise.",
  emails:
    "Your HubSpot plan, or this connection, doesn't include marketing emails: they need Marketing Hub or Content Hub Professional or Enterprise.",
};

/** What a status means to the caller, in closed codes. A 401 is worth one refresh. */
function errorOf(status: number, part: PlanPart | undefined) {
  if (status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  if (status === 403) {
    return part === undefined
      ? new PortError(
          "connector.forbidden",
          "The account has not allowed this."
        )
      : new PortError("connector.plan", planNeeds[part]);
  }
  if (status === 404) {
    return new PortError("connector.not_found", "Nothing by that id.");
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

/** One call on the allowlist, with a 429 waited out. Anything else is the caller's. */
async function send(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl,
  init: { readonly method?: "GET" | "POST"; readonly body?: JsonObject } = {}
): Promise<Raw> {
  const method = init.method ?? "GET";
  const url = new URL(`${apiRoot}${path}`);
  if (url.origin !== apiRoot || !allowedRequest(method, url.pathname)) {
    throw new PortError(
      "connector.unsupported",
      "That HubSpot call is not one this adapter makes."
    );
  }
  const signal = AbortSignal.any([
    ctl.signal,
    AbortSignal.timeout(callLimitMs),
  ]);
  /* oxlint-disable eslint/no-await-in-loop -- A 429 is waited out before the same call goes again. */
  for (let attempt = 0; ; attempt += 1) {
    const response = await deps
      .fetch(url.toString(), {
        method,
        headers: headersFor(access, init.body !== undefined),
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal,
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "connector.unreachable",
          "HubSpot did not answer.",
          { cause, retryable: method === "GET" }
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
    const text = await response.text();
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
  options: {
    readonly method?: "GET" | "POST";
    readonly body?: JsonObject;
    readonly part?: PlanPart;
  } = {}
): Promise<T> {
  const raw = await send(deps, access, path, ctl, options);
  if (raw.status < 200 || raw.status >= 300) {
    throw errorOf(raw.status, options.part);
  }
  const result = schema.safeParse(raw.body);
  if (!result.success) {
    throw new PortError(
      "connector.unreadable",
      "HubSpot's answer did not parse."
    );
  }
  return result.data;
}

const text = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((value) =>
    value === null || value === undefined || value === ""
      ? undefined
      : String(value)
  );

const count = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((value) => {
    const n = Number(value);
    return value === null || value === undefined || !Number.isFinite(n)
      ? undefined
      : n;
  });

const listSchema = z.looseObject({
  listId: z.coerce.string(),
  name: z.string(),
  processingType: z.string().optional(),
  updatedAt: text,
  additionalProperties: z
    .looseObject({
      hs_list_size: count,
      hs_last_record_added_at: text,
      hs_last_record_removed_at: text,
    })
    .nullish(),
  size: count,
});

/** A list search: `lists` (or `results`), whether there are more, and where the next starts. */
const listsSchema = z
  .looseObject({
    lists: z.array(listSchema).optional(),
    results: z.array(listSchema).optional(),
    hasMore: z.boolean().optional(),
    offset: z.coerce.number().optional(),
  })
  .transform((answer) => ({
    lists: answer.lists ?? answer.results ?? [],
    hasMore: answer.hasMore === true,
    offset: answer.offset,
  }));

/** One list's answer: wrapped in `list` as v3 was, or bare. */
const oneListSchema = z.union([
  z.looseObject({ list: listSchema }).transform((answer) => answer.list),
  listSchema,
]);

/** `size-and-edits-history/between`: sizes with a time (ms or RFC 3339), and edit times. */
const historySchema = z.looseObject({
  sizeHistory: z
    .array(z.looseObject({ size: count, timestamp: text }))
    .default([]),
  editHistory: z.array(text).default([]),
});

/** HubSpot's cursor to the next page, wherever an answer carries one. */
const pagingSchema = z
  .looseObject({
    next: z.looseObject({ after: text }).nullish(),
  })
  .nullish()
  .transform((paging) => paging?.next?.after);

const statsSchema = z
  .looseObject({
    counters: z.record(z.string(), count).nullish(),
  })
  .nullish();

const emailSchema = z.looseObject({
  id: z.coerce.string(),
  name: z.string().default(""),
  subject: text,
  state: text,
  publishedAt: text,
  updatedAt: text,
  stats: statsSchema,
});

const emailsSchema = z.looseObject({
  results: z.array(emailSchema).default([]),
  paging: pagingSchema,
});

/** `statistics/list`: the period's counters summed, and the ids of the emails sent in it. */
const periodSchema = z.looseObject({
  aggregate: statsSchema,
  emails: z.array(z.unknown()).default([]),
});

const createdEmailSchema = z.looseObject({
  id: z.coerce.string(),
  state: text,
});

const campaignSchema = z.looseObject({
  id: z.string(),
  properties: z
    .looseObject({
      hs_name: text,
      hs_campaign_status: text,
      hs_start_date: text,
      hs_end_date: text,
    })
    .default({
      hs_name: undefined,
      hs_campaign_status: undefined,
      hs_start_date: undefined,
      hs_end_date: undefined,
    }),
});

const campaignsSchema = z.looseObject({
  results: z.array(campaignSchema).default([]),
  paging: pagingSchema,
});

const assetSchema = z.looseObject({
  id: z.coerce.string(),
  name: text,
  metrics: z.record(z.string(), count).nullish(),
});

/** Assets of one kind: `results` with its cursor, or both inside `paging`, as HubSpot's pages show. */
const assetPageSchema = z
  .looseObject({
    results: z.array(assetSchema).optional(),
    paging: z
      .looseObject({
        results: z.array(assetSchema).optional(),
        next: z.looseObject({ after: text }).nullish(),
      })
      .nullish(),
  })
  .transform((group) => ({
    results: group.results ?? group.paging?.results ?? [],
    after: group.paging?.next?.after,
  }));

const campaignDetailSchema = campaignSchema.extend({
  assets: z.record(z.string(), assetPageSchema).nullish(),
});

const campaignResultsSchema = z.looseObject({
  sessions: count,
  newContactsFirstTouch: count,
  newContactsLastTouch: count,
  influencedContacts: count,
});

const formsSchema = z.looseObject({
  results: z
    .array(
      z.looseObject({
        id: z.string(),
        name: z.string().default(""),
        updatedAt: text,
        archived: z.boolean().optional(),
      })
    )
    .default([]),
  paging: pagingSchema,
});

const submissionsSchema = z.looseObject({
  results: z
    .array(
      z.looseObject({
        submittedAt: z.coerce.number(),
        values: z
          .array(z.looseObject({ name: z.string(), value: text }))
          .default([]),
        pageUrl: text,
      })
    )
    .default([]),
  paging: pagingSchema,
});

const accountSchema = z.looseObject({
  portalId: z.coerce.number().optional(),
  uiDomain: z.string().optional(),
});

interface Account {
  readonly portalId: number;
  readonly uiDomain: string;
}

/** Only HubSpot's own app hosts make a link: anything else in the answer is dropped. */
const uiHost = /^app(?:-[a-z0-9]{2,8})?\.hubspot\.com$/u;

function instantOf(value: string | undefined) {
  if (value === undefined) return undefined;
  const at = /^\d{10,}$/u.test(value)
    ? new Date(Number(value))
    : new Date(value);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

function dayOf(value: string | undefined) {
  return value && /^\d{4}-\d{2}-\d{2}/u.test(value)
    ? value.slice(0, 10)
    : undefined;
}

/** How many a read may hand back: what was asked, held to 1 to `readCap`. */
function capOf(maxResults: number) {
  return Math.min(Math.max(Math.trunc(maxResults), 1), readCap);
}

/**
 * HubSpot's pages followed until `cap` items or the last page. `page` gets the cursor (undefined
 * first) and how many are still wanted, and answers with its items and the next cursor, if any.
 * A page that hands back nothing new ends it, so a cursor that never moves cannot loop.
 */
async function collect<T>(
  cap: number,
  page: (
    cursor: string | undefined,
    room: number
  ) => Promise<{
    readonly items: readonly T[];
    readonly next: string | undefined;
  }>
): Promise<MarketingPage<T>> {
  const items: T[] = [];
  let cursor: string | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- Each page needs the cursor the last one gave. */
  for (;;) {
    const answer = await page(cursor, cap - items.length);
    items.push(...answer.items);
    if (items.length >= cap) {
      return {
        items: items.slice(0, cap),
        more: items.length > cap || answer.next !== undefined,
      };
    }
    if (
      answer.next === undefined ||
      answer.next === cursor ||
      answer.items.length === 0
    ) {
      return { items, more: false };
    }
    cursor = answer.next;
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

/** A query string from the values that are set, each encoded. */
function queryOf(values: Readonly<Record<string, string | undefined>>) {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined) query.set(name, value);
  }
  return query.toString();
}

/** A period as two instants, `since` and `until` or the `days` before now, oldest first. */
function periodOf(
  now: number,
  since: string | undefined,
  until: string | undefined,
  days: number
) {
  const to = until === undefined ? now : Date.parse(until);
  const from = since === undefined ? to - days * dayMs : Date.parse(since);
  if (Number.isNaN(from) || Number.isNaN(to) || from >= to) {
    throw new PortError(
      "connector.period",
      "That period ends before it starts, or a date in it did not read."
    );
  }
  return { from, to };
}

/** An RFC 3339 instant in ms, or undefined when there is none or it does not read. */
function msOf(value: string | undefined) {
  const at = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(at) ? undefined : at;
}

/** Evenly spaced points from oldest to newest, the first and the last always kept. */
function thinned<T>(points: readonly T[], most: number) {
  if (points.length <= most) return points;
  const step = (points.length - 1) / (most - 1);
  return Array.from(
    { length: most },
    (_, index) => points[Math.round(index * step)]
  ).filter((point): point is T => point !== undefined);
}

function listOf(raw: z.infer<typeof listSchema>): MarketingList {
  const size = raw.additionalProperties?.hs_list_size ?? raw.size;
  return {
    id: raw.listId,
    name: raw.name,
    size,
    kind:
      raw.processingType === "DYNAMIC"
        ? "rule"
        : raw.processingType === "MANUAL" || raw.processingType === "SNAPSHOT"
          ? "fixed"
          : undefined,
    updatedAt: instantOf(raw.updatedAt),
    lastAddedAt: instantOf(raw.additionalProperties?.hs_last_record_added_at),
    lastRemovedAt: instantOf(
      raw.additionalProperties?.hs_last_record_removed_at
    ),
  };
}

/** HubSpot's counter names, in ours. */
function statsOf(
  counters: Readonly<Record<string, number | undefined>>
): MarketingEmailStats {
  return {
    sent: counters.sent,
    delivered: counters.delivered,
    opened: counters.open,
    clicked: counters.click,
    bounced: counters.bounce,
    unsubscribed: counters.unsubscribed,
  };
}

/** The words as HubSpot's rich text: each paragraph its own, with nothing in it read as markup. */
function htmlOf(body: string) {
  const escaped = body
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
  return escaped
    .split(/\n{2,}/u)
    .map((paragraph) => `<p>${paragraph.replaceAll("\n", "<br>")}</p>`)
    .join("");
}

/** The drag-and-drop plain template, with the words in its main rich text module. */
const draftTemplatePath = "@hubspot/email/dnd/plain_text.html";
const draftWidget = "primary_rich_text_module";

/** Where they open an email in their own HubSpot to change or send it. */
function emailLink(account: Account | undefined, id: string) {
  return account === undefined
    ? undefined
    : `https://${account.uiDomain}/email/${String(account.portalId)}/edit/${encodeURIComponent(id)}/content`;
}

function campaignLink(account: Account | undefined, id: string) {
  return account === undefined
    ? undefined
    : `https://${account.uiDomain}/marketing/${String(account.portalId)}/campaigns/details/${encodeURIComponent(id)}`;
}

function campaignOf(
  raw: z.infer<typeof campaignSchema>,
  account: Account | undefined
): MarketingCampaign {
  return {
    id: raw.id,
    name: raw.properties.hs_name ?? "",
    status: raw.properties.hs_campaign_status,
    startDate: dayOf(raw.properties.hs_start_date),
    endDate: dayOf(raw.properties.hs_end_date),
    url: campaignLink(account, raw.id),
  };
}

function emailOf(
  raw: z.infer<typeof emailSchema>,
  account: Account | undefined
): MarketingEmail {
  return {
    id: raw.id,
    name: raw.name,
    subject: raw.subject,
    state: raw.state,
    publishedAt: instantOf(raw.publishedAt),
    updatedAt: instantOf(raw.updatedAt),
    stats: raw.stats?.counters ? statsOf(raw.stats.counters) : undefined,
    url: emailLink(account, raw.id),
  };
}

function assetOf(
  kind: string,
  raw: z.infer<typeof assetSchema>
): MarketingCampaignAsset {
  return {
    kind,
    id: raw.id,
    name: raw.name,
    metrics: Object.fromEntries(
      Object.entries(raw.metrics ?? {}).flatMap(([name, value]) =>
        value === undefined ? [] : [[name, value] as const]
      )
    ),
  };
}

const campaignProperties =
  "properties=hs_name,hs_campaign_status,hs_start_date,hs_end_date";

export function createHubspotMarketingPort(deps: AdapterDeps): MarketingPort {
  const accountOf = async (
    access: ConnectorAccess,
    ctl: Ctl
  ): Promise<Account | undefined> => {
    const answer = await call(
      deps,
      access,
      accountPath,
      ctl,
      accountSchema
    ).catch(() => undefined);
    const uiDomain = answer?.uiDomain ?? "app.hubspot.com";
    return answer?.portalId === undefined || !uiHost.test(uiDomain)
      ? undefined
      : { portalId: answer.portalId, uiDomain };
  };
  const readList = async (
    access: ConnectorAccess,
    listId: string,
    ctl: Ctl
  ) => {
    if (!numericId.test(listId)) {
      throw new PortError("connector.not_found", "Nothing by that id.");
    }
    return listOf(
      await call(deps, access, `${listsRoot}/${listId}`, ctl, oneListSchema)
    );
  };
  /** One period's totals from `statistics/list`. */
  const periodTotals = async (
    access: ConnectorAccess,
    from: number,
    to: number,
    ctl: Ctl
  ) => {
    const answer = await call(
      deps,
      access,
      `${emailsRoot}/statistics/list?${queryOf({
        startTimestamp: new Date(from).toISOString(),
        endTimestamp: new Date(to).toISOString(),
      })}`,
      ctl,
      periodSchema,
      { part: "emails" }
    );
    return {
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      emailsSent: answer.emails.length,
      totals: statsOf(answer.aggregate?.counters ?? {}),
    };
  };
  /** One form's submissions, newest first, from `since` to `until`, up to `cap`. */
  const submitted = (
    access: ConnectorAccess,
    formId: string,
    window: {
      readonly since?: number | undefined;
      readonly until?: number | undefined;
    },
    cap: number,
    ctl: Ctl
  ) =>
    collect(cap, async (cursor, room) => {
      const answer = await call(
        deps,
        access,
        `${submissionsRoot}/${formId.toLowerCase()}?${queryOf({
          limit: String(Math.min(room, submissionPageSize)),
          after: cursor,
        })}`,
        ctl,
        submissionsSchema
      );
      const entries = answer.results.toSorted(
        (left, right) => right.submittedAt - left.submittedAt
      );
      const oldest = entries.at(-1)?.submittedAt;
      // Newest first, so a page that reaches past `since` is the last one worth reading.
      const ended =
        window.since !== undefined &&
        oldest !== undefined &&
        oldest < window.since;
      return {
        items: entries.filter(
          (entry) =>
            (window.since === undefined || entry.submittedAt >= window.since) &&
            (window.until === undefined || entry.submittedAt <= window.until)
        ),
        next: ended ? undefined : answer.paging,
      };
    });

  return {
    async lists(request, ctl) {
      const cap = capOf(request.maxResults);
      const found = await collect(cap, async (cursor, room) => {
        const body: JsonObject = {
          count: Math.min(room, pageSize),
          offset: cursor === undefined ? 0 : Number(cursor),
          additionalProperties: [
            "hs_list_size",
            "hs_last_record_added_at",
            "hs_last_record_removed_at",
          ],
        };
        if (request.query) body.query = request.query;
        const answer = await call(
          deps,
          request.access,
          `${listsRoot}/search`,
          ctl,
          listsSchema,
          { method: "POST", body }
        );
        return {
          items: answer.lists.map(listOf),
          next:
            answer.hasMore && answer.offset !== undefined
              ? String(answer.offset)
              : undefined,
        };
      });
      return found;
    },
    list: (request, ctl) => readList(request.access, request.listId, ctl),
    async listHistory(request, ctl) {
      const { from, to } = periodOf(
        deps.now(),
        request.since,
        request.until,
        defaultPeriodDays
      );
      const list = await readList(request.access, request.listId, ctl);
      const answer = await call(
        deps,
        request.access,
        `${listsRoot}/${request.listId}/size-and-edits-history/between?${queryOf(
          {
            startDate: new Date(from).toISOString(),
            endDate: new Date(to).toISOString(),
          }
        )}`,
        ctl,
        historySchema
      );
      const sizes = answer.sizeHistory
        .flatMap((point) => {
          const at = instantOf(point.timestamp);
          return at === undefined || point.size === undefined
            ? []
            : [{ at, size: point.size }];
        })
        .toSorted((left, right) => Date.parse(left.at) - Date.parse(right.at));
      return {
        list,
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
        sizes: thinned(sizes, historyPoints),
        edits: answer.editHistory
          .flatMap((at) => instantOf(at) ?? [])
          .toSorted(),
      };
    },
    async emails(request, ctl) {
      const cap = capOf(request.maxResults);
      const since =
        request.since === undefined ? undefined : Date.parse(request.since);
      const after =
        since === undefined || Number.isNaN(since)
          ? undefined
          : new Date(since).toISOString();
      const [found, account] = await Promise.all([
        collect(cap, async (cursor, room) => {
          const answer = await call(
            deps,
            request.access,
            `${emailsRoot}?${queryOf({
              limit: String(Math.min(room, pageSize)),
              includeStats: "true",
              updatedAfter: after,
              after: cursor,
            })}`,
            ctl,
            emailsSchema,
            { part: "emails" }
          );
          return {
            items: answer.results.filter(
              (raw) =>
                since === undefined ||
                Number.isNaN(since) ||
                raw.updatedAt === undefined ||
                Date.parse(instantOf(raw.updatedAt) ?? "") >= since
            ),
            next: answer.paging,
          };
        }),
        accountOf(request.access, ctl),
      ]);
      return {
        items: found.items.map((raw) => emailOf(raw, account)),
        more: found.more,
      };
    },
    async performance(request, ctl) {
      const { from, to } = periodOf(
        deps.now(),
        request.since,
        request.until,
        defaultPeriodDays
      );
      const cap = capOf(request.maxResults);
      const [now, before, sent, account] = await Promise.all([
        periodTotals(request.access, from, to, ctl),
        periodTotals(request.access, from - (to - from), from, ctl),
        collect(cap, async (cursor, room) => {
          const answer = await call(
            deps,
            request.access,
            `${emailsRoot}?${queryOf({
              limit: String(Math.min(room, pageSize)),
              includeStats: "true",
              publishedAfter: new Date(from).toISOString(),
              publishedBefore: new Date(to).toISOString(),
              after: cursor,
            })}`,
            ctl,
            emailsSchema,
            { part: "emails" }
          );
          return { items: answer.results, next: answer.paging };
        }),
        accountOf(request.access, ctl),
      ]);
      return {
        ...now,
        before,
        emails: {
          items: sent.items.map((raw) => emailOf(raw, account)),
          more: sent.more,
        },
      };
    },
    async campaigns(request, ctl) {
      const cap = capOf(request.maxResults);
      const [found, account] = await Promise.all([
        collect(cap, async (cursor, room) => {
          const answer = await call(
            deps,
            request.access,
            `${campaignsRoot}?${queryOf({
              limit: String(Math.min(room, pageSize)),
              sort: "-updatedAt",
              name: request.query,
              after: cursor,
            })}&${campaignProperties}`,
            ctl,
            campaignsSchema,
            { part: "campaigns" }
          );
          return { items: answer.results, next: answer.paging };
        }),
        accountOf(request.access, ctl),
      ]);
      return {
        items: found.items.map((raw) => campaignOf(raw, account)),
        more: found.more,
      };
    },
    async campaign(request, ctl) {
      if (!guid.test(request.campaignId)) {
        throw new PortError("connector.not_found", "Nothing by that id.");
      }
      const root = `${campaignsRoot}/${request.campaignId.toLowerCase()}`;
      const [raw, account] = await Promise.all([
        call(
          deps,
          request.access,
          `${root}?${campaignProperties}`,
          ctl,
          campaignDetailSchema,
          { part: "campaigns" }
        ),
        accountOf(request.access, ctl),
      ]);
      const campaign = campaignOf(raw, account);
      // Left out, the campaign's own dates, never past today.
      const today = new Date(deps.now()).toISOString().slice(0, 10);
      const from =
        dayOf(request.since) ??
        (campaign.startDate !== undefined && campaign.startDate <= today
          ? campaign.startDate
          : new Date(deps.now() - defaultPeriodDays * dayMs)
              .toISOString()
              .slice(0, 10));
      const end = dayOf(request.until) ?? campaign.endDate ?? today;
      const to = end < today ? end : today;
      const dates = queryOf({ startDate: from, endDate: to });
      const cap = capOf(request.maxResults ?? readCap);
      const kinds = Object.keys(raw.assets ?? {}).filter((kind) =>
        assetKind.test(kind)
      );
      const [results, ...groups] = await Promise.all([
        call(
          deps,
          request.access,
          `${root}/reports/metrics?${dates}`,
          ctl,
          campaignResultsSchema,
          { part: "campaigns" }
        ).catch(() => undefined),
        ...kinds.map((kind) =>
          collect(cap, async (cursor, room) => {
            const answer = await call(
              deps,
              request.access,
              `${root}/assets/${kind}?${queryOf({
                limit: String(Math.min(room, pageSize)),
                after: cursor,
              })}&${dates}`,
              ctl,
              assetPageSchema,
              { part: "campaigns" }
            );
            return {
              items: answer.results.map((asset) => assetOf(kind, asset)),
              next: answer.after,
            };
          }).catch(() => ({
            // A kind HubSpot will not page is shown as the campaign listed it, without counts.
            items: (raw.assets?.[kind]?.results ?? []).map((asset) =>
              assetOf(kind, { ...asset, metrics: undefined })
            ),
            more: raw.assets?.[kind]?.after !== undefined,
          }))
        ),
      ]);
      const assets = groups.flatMap((group) => group.items);
      return {
        ...campaign,
        period: { from, to },
        results:
          results === undefined
            ? undefined
            : {
                sessions: results.sessions,
                newContactsFirstTouch: results.newContactsFirstTouch,
                newContactsLastTouch: results.newContactsLastTouch,
                influencedContacts: results.influencedContacts,
              },
        assets: assets.slice(0, cap),
        more: assets.length > cap || groups.some((group) => group.more),
      };
    },
    async forms(request, ctl) {
      const cap = capOf(request.maxResults);
      const found = await collect(cap, async (cursor, room) => {
        const answer = await call(
          deps,
          request.access,
          `${formsRoot}?${queryOf({
            limit: String(Math.min(room, pageSize)),
            after: cursor,
          })}`,
          ctl,
          formsSchema
        );
        return {
          items: answer.results.filter((form) => form.archived !== true),
          next: answer.paging,
        };
      });
      const forms = found.items.map((form) => ({
        id: form.id,
        name: form.name,
        updatedAt: instantOf(form.updatedAt),
      }));
      if (request.since === undefined)
        return { items: forms, more: found.more };
      const since = Date.parse(request.since);
      if (Number.isNaN(since)) return { items: forms, more: found.more };
      // The first `formsCountedCap` forms are counted, five at a time, to stay inside the rate.
      const counted: (typeof forms)[number][] = [];
      /* oxlint-disable eslint/no-await-in-loop -- Five forms at a time keep inside HubSpot's rate. */
      for (let start = 0; start < forms.length; start += 5) {
        const batch = forms.slice(start, start + 5);
        counted.push(
          ...(await Promise.all(
            batch.map(async (form) => {
              if (start >= formsCountedCap || !guid.test(form.id)) return form;
              const page = await submitted(
                request.access,
                form.id,
                { since },
                submissionCountCap,
                ctl
              );
              return {
                id: form.id,
                name: form.name,
                updatedAt: form.updatedAt,
                submitted: { count: page.items.length, more: page.more },
              };
            })
          ))
        );
      }
      /* oxlint-enable eslint/no-await-in-loop */
      return { items: counted, more: found.more };
    },
    async submissions(request, ctl) {
      if (!guid.test(request.formId)) {
        throw new PortError("connector.not_found", "Nothing by that id.");
      }
      const page = await submitted(
        request.access,
        request.formId,
        { since: msOf(request.since), until: msOf(request.until) },
        capOf(request.maxResults),
        ctl
      );
      return {
        items: page.items.map((entry) => ({
          at: new Date(entry.submittedAt).toISOString(),
          values: entry.values.map((value) => ({
            field: value.name,
            value: value.value ?? "",
          })),
          page: entry.pageUrl,
        })),
        more: page.more,
      };
    },
    async createEmailDraft(request, ctl) {
      // The list is read first with their own token: one their HubSpot does not have makes
      // nothing (fail closed), whatever id was handed in.
      if (request.listId !== undefined) {
        await readList(request.access, request.listId, ctl);
      }
      // Never `state`, `sendOnPublish` or `publishDate`: a draft, sent only by them, in HubSpot.
      const base: JsonObject = {
        name: request.name,
        subject: request.subject,
      };
      if (request.listId !== undefined) {
        base.to = { contactIlsLists: { include: [request.listId] } };
      }
      const withBody: JsonObject = {
        ...base,
        content: {
          templatePath: draftTemplatePath,
          plainTextVersion: request.body,
          widgets: {
            [draftWidget]: { body: { html: htmlOf(request.body) } },
          },
        },
      };
      const first = await send(deps, request.access, emailsRoot, ctl, {
        method: "POST",
        body: withBody,
      });
      // A 400 made nothing, so the words alone, as plain text, are tried once more.
      const raw =
        first.status === 400
          ? await send(deps, request.access, emailsRoot, ctl, {
              method: "POST",
              body: { ...base, content: { plainTextVersion: request.body } },
            })
          : first;
      if (raw.status < 200 || raw.status >= 300) {
        throw errorOf(raw.status, "emails");
      }
      const made = createdEmailSchema.safeParse(raw.body);
      if (!made.success) {
        throw new PortError(
          "connector.unreadable",
          "HubSpot's answer did not parse."
        );
      }
      const account = await accountOf(request.access, ctl);
      return {
        id: made.data.id,
        editUrl: emailLink(account, made.data.id),
        state: made.data.state,
      };
    },
  };
}
