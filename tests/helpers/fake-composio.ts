/**
 * Composio's REST API v3.1 in its own wire format, in memory, so the real adapter parses real
 * bytes: tool-router sessions (create, read back, delete, execute), tools, auth configs, connected
 * accounts (link, complete_auth, create with a key, read, list, revoke, delete) and tool logs. The
 * shapes are the ones seen live on 2026-11-21 (a made-up owner, no account): a readback that turns
 * `enable` into `enabled`, a strict session body (an unknown key is 10400), 4306 for an account the
 * session's owner does not hold, 4310 for a tool outside the session's list, 4328 for a tool whose
 * hint the session filters out, 4331 for a deleted session, and a log whose `data` holds the
 * request payload and the response body when zero retention is off.
 *
 * Switches let a test turn zero retention on (with the no-content shape it chooses) or off, make
 * an auth config shared, change a tool's hints, plant a status and code on any route, return a
 * staged file or `input_required`, lose a log, and tamper with a readback. The toolkits and tools
 * it serves are made up (`fake-composio-tools.ts`), in the service's wire shape, and a snapshot read
 * from them (`made-up-catalogue.ts`) is what the tests' adapter is given, so the hashes match.
 *
 * A session's proxy route (OLK3) is served as docs.composio.dev/docs/proxy-execute describes it
 * (read 2026-11-27): only on a session with proxy execution on and no tool list or tag filter
 * (otherwise 403 `ToolRouterV2_ProxyExecutionDisabled`), on the session's own pinned, active
 * account, with the endpoint and its query and header parameters rebuilt into one request that
 * goes to `proxyTarget` (a fake Graph) with the account's own sign-in added, as the service adds
 * it; the answer is `result_type`, `status`, `data` and `headers`. `proxied` logs each rebuilt
 * request. Switches answer a refusal (402, 401, an origin the service will not carry), a file
 * (`binary_data`, a staged link, inline bytes) or a blocked call instead.
 * Nothing here reaches Composio.
 */
import { z } from "zod";
import { jsonValueSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { fakeToolkits, fakeTools } from "./fake-composio-tools";

export const fakeComposioHost = "backend.composio.dev";
const root = "/api/v3.1";

const toolRecordSchema = z.looseObject({
  slug: z.string(),
  version: z.string(),
  tags: z.array(z.string()),
  input_parameters: jsonValueSchema.optional(),
  output_parameters: jsonValueSchema.optional(),
});

const toolkitRecordSchema = z.looseObject({ slug: z.string() });

/** The app a tool record belongs to. */
const toolkitOfTool = (tool: JsonObject) =>
  z.looseObject({ slug: z.string() }).safeParse(tool.toolkit).data?.slug;

export interface FakeAccount {
  id: string;
  status: string;
  user_id: string;
  toolkit: { slug: string };
  auth_config: { id: string };
  state: { val: { displayName?: string } };
  /** What a key connection was made with; a test asserts it never leaves this fake. */
  heldFields?: Readonly<Record<string, string>>;
}

export interface FakeAuthConfig {
  id: string;
  status: string;
  is_composio_managed: boolean;
  auth_scheme: string;
  toolkit: { slug: string };
}

interface FakeSession {
  readonly id: string;
  readonly config: JsonObject;
  readonly body: JsonObject;
}

export interface Planted {
  readonly method: string;
  readonly pathPattern: RegExp;
  readonly status: number;
  readonly code?: number;
  readonly retryAfter?: number;
  /** How many times; then it stops. */
  remaining: number;
}

/** One request the proxy route rebuilt and sent on, as the fake Graph behind it received it. */
export interface FakeProxiedRecord {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: JsonValue | undefined;
}

export interface FakeRequestRecord {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly key: string | null;
  readonly body: JsonValue | undefined;
}

const sessionKeys = new Set([
  "user_id",
  "toolkits",
  "connected_accounts",
  "tools",
  "tags",
  "instant",
  "workbench",
  "search",
  "execute",
  "manage_connections",
  "multi_account",
  "proxy_execute",
  "preload",
  "hooks",
  "toolkit_versions",
]);

function json(status: number, body: JsonValue) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-ratelimit-limit": "2000",
      "x-ratelimit-remaining": "1999",
    },
  });
}

function error(
  status: number,
  code: number,
  slug: string,
  extra: Record<string, string> = {}
) {
  return new Response(
    JSON.stringify({
      error: {
        message: slug,
        code,
        slug,
        status,
        request_id: "req_fake",
        suggested_fix: "",
      },
    }),
    { status, headers: { "content-type": "application/json", ...extra } }
  );
}

const objectOf = (value: JsonValue | undefined): JsonObject =>
  z.record(z.string(), jsonValueSchema).safeParse(value).data ?? {};
const listOf = (value: JsonValue | undefined): readonly JsonValue[] =>
  z.array(jsonValueSchema).safeParse(value).data ?? [];
const textOf = (value: JsonValue | undefined) =>
  z.union([z.string(), z.number().transform(String)]).safeParse(value).data ??
  "";
const stringsOf = (value: JsonValue | undefined) =>
  listOf(value).flatMap((item) => z.string().safeParse(item).data ?? []);

/** `enable` and `disable` as the readback writes them. */
function renamed(value: JsonValue | undefined): JsonObject {
  const source = objectOf(value);
  const out: JsonObject = {};
  if (source.enable !== undefined) out.enabled = source.enable;
  if (source.disable !== undefined) out.disabled = source.disable;
  return out;
}

export class FakeComposio {
  readonly requests: FakeRequestRecord[] = [];
  readonly executions: {
    session: string;
    tool: string;
    arguments: JsonValue;
  }[] = [];
  readonly tools = new Map<string, JsonObject>();
  /** The made-up toolkits, by slug, as `GET /toolkits/{slug}` answers them. */
  readonly toolkits = new Map<string, JsonObject>();
  readonly authConfigs = new Map<string, FakeAuthConfig>();
  readonly accounts = new Map<string, FakeAccount>();
  readonly sessions = new Map<string, FakeSession>();
  readonly logs = new Map<string, JsonObject>();
  readonly deleted: { id: string; revokeOnDelete: boolean }[] = [];
  readonly revoked: string[] = [];
  readonly planted: Planted[] = [];
  /** Zero retention on the main project: logs hold `noContentData` and nothing else. */
  zdr = false;
  /** The control project keeps content, as one with zero retention off does; false breaks that. */
  controlKeeps = true;
  /** Hooks are a paid feature: on the free plan a session asking for one is refused (4300). */
  paidPlan = false;
  /** What `data` is in a log under zero retention: a test chooses the recorded shape. */
  noContentData: JsonValue | undefined = { success: true };
  /** Logs that are never written (a 404 on read). */
  loseLogs = false;
  /** What execute answers per tool; the default echoes a small record. */
  answer: (
    tool: string,
    args: JsonValue
  ) => {
    data: JsonValue;
    result_type?: string;
    error?: string | null;
  } = (tool) => {
    const data: JsonValue =
      tool === "HACKERNEWS_GET_USER"
        ? { about: "A made-up profile line.", karma: 4242, username: "pg" }
        : { records: [{ id: "recFAKE0001", fields: { Name: "Northwind" } }] };
    return { data };
  };
  /** Changes a readback before it is sent. */
  tamper: ((config: JsonObject) => JsonObject) | undefined;
  /** What revoke answers. */
  revokeStatus = 200;
  /** What delete answers. */
  deleteStatus = 200;
  /** A list that ignores its owner filter, so a caller's own check is what stands. */
  listIgnoresOwner = false;
  /** Every request the proxy route rebuilt and sent on (OLK3). */
  readonly proxied: FakeProxiedRecord[] = [];
  /** The app behind the proxy route: a fake Graph, by default one that has nothing. */
  proxyTarget: (request: Request) => Response | Promise<Response> = () =>
    Response.json({ error: { code: "ErrorItemNotFound" } }, { status: 404 });
  /** A refusal the proxy route answers instead of relaying: a status and the service's name. */
  proxyRefusal: { status: number; slug: string } | undefined;
  /** An answer of the service's own instead of the app's: a file, or a blocked call. */
  proxyAnswer: "binary" | "staged" | "inline" | "blocked" | undefined;
  private counter = 0;

  constructor(
    private readonly keys: { readonly main: string; readonly control?: string }
  ) {
    for (const raw of fakeTools) {
      const tool = toolRecordSchema.parse(raw);
      this.tools.set(tool.slug, objectOf(jsonValueSchema.parse(raw)));
    }
    for (const raw of fakeToolkits) {
      const toolkit = toolkitRecordSchema.parse(raw);
      this.toolkits.set(toolkit.slug, objectOf(jsonValueSchema.parse(raw)));
    }
  }

  private next(prefix: string) {
    this.counter += 1;
    return `${prefix}_fake${String(this.counter).padStart(6, "0")}`;
  }

  /** Change one tool's hints, as Composio may between our snapshot and a call. */
  setTags(slug: string, tags: readonly string[]) {
    const tool = this.tools.get(slug);
    if (tool) this.tools.set(slug, { ...tool, tags: [...tags] });
  }

  addAuthConfig(
    config: Partial<FakeAuthConfig> & { toolkit: { slug: string } }
  ) {
    const made: FakeAuthConfig = {
      id: config.id ?? this.next("ac"),
      status: config.status ?? "ENABLED",
      is_composio_managed: config.is_composio_managed ?? false,
      auth_scheme: config.auth_scheme ?? "API_KEY",
      toolkit: config.toolkit,
    };
    this.authConfigs.set(made.id, made);
    return made;
  }

  addAccount(account: {
    user_id: string;
    app: string;
    authConfig: string;
    status?: string;
    displayName?: string;
  }) {
    const made: FakeAccount = {
      id: this.next("ca"),
      status: account.status ?? "ACTIVE",
      user_id: account.user_id,
      toolkit: { slug: account.app },
      auth_config: { id: account.authConfig },
      state: { val: {} },
    };
    if (account.displayName !== undefined)
      made.state.val.displayName = account.displayName;
    this.accounts.set(made.id, made);
    return made;
  }

  plant(planted: Omit<Planted, "remaining"> & { remaining?: number }) {
    this.planted.push({ ...planted, remaining: planted.remaining ?? 1 });
  }

  /** The fetch the adapter is given. */
  readonly fetch: typeof fetch = async (input, init) =>
    this.handle(new Request(input, init));

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const text =
      request.method === "GET" || request.method === "DELETE"
        ? ""
        : await request.text();
    let body: JsonValue | undefined;
    try {
      body = text === "" ? undefined : jsonValueSchema.parse(JSON.parse(text));
    } catch {
      return error(400, 10_400, "HTTP_BadRequest");
    }
    const key = request.headers.get("x-api-key");
    this.requests.push({
      method: request.method,
      path: url.pathname,
      query: url.search,
      key,
      body,
    });
    if (url.host !== fakeComposioHost || !url.pathname.startsWith(root)) {
      return error(404, 404, "NotFound");
    }
    const control =
      this.keys.control !== undefined && key === this.keys.control;
    if (key !== this.keys.main && !control)
      return error(401, 401, "Unauthorized");
    const path = url.pathname.slice(root.length);
    const planted = this.planted.find(
      (entry) =>
        entry.remaining > 0 &&
        entry.method === request.method &&
        entry.pathPattern.test(path)
    );
    if (planted) {
      planted.remaining -= 1;
      const extra: Record<string, string> = {};
      if (planted.retryAfter !== undefined)
        extra["retry-after"] = String(planted.retryAfter);
      return error(
        planted.status,
        planted.code ?? planted.status,
        "Planted",
        extra
      );
    }
    return this.route(request.method, path, url.searchParams, body, control);
  }

  private route(
    method: string,
    path: string,
    query: URLSearchParams,
    body: JsonValue | undefined,
    control: boolean
  ): Response | Promise<Response> {
    let match: RegExpExecArray | null;
    if (method === "POST" && path === "/tool_router/session")
      return this.createSession(body);
    if (
      (match = /^\/tool_router\/session\/([^/]+)\/proxy_execute$/u.exec(
        path
      )) &&
      method === "POST"
    ) {
      return this.proxyExecute(decodeURIComponent(match[1] ?? ""), body);
    }
    if ((match = /^\/tool_router\/session\/([^/]+)$/u.exec(path))) {
      const session = this.sessions.get(decodeURIComponent(match[1] ?? ""));
      if (!session) return error(404, 4331, "ToolRouterV2_SessionNotFound");
      if (method === "DELETE") {
        this.sessions.delete(session.id);
        return json(200, { session_id: session.id, deleted: true });
      }
      const config = this.tamper ? this.tamper(session.config) : session.config;
      return json(200, {
        session_id: session.id,
        config,
        config_version: 1,
        warnings: [],
      });
    }
    if (
      (match = /^\/tool_router\/session\/([^/]+)\/execute$/u.exec(path)) &&
      method === "POST"
    ) {
      return this.execute(decodeURIComponent(match[1] ?? ""), body, control);
    }
    if ((match = /^\/toolkits\/([^/]+)$/u.exec(path)) && method === "GET") {
      const toolkit = this.toolkits.get(decodeURIComponent(match[1] ?? ""));
      return toolkit ? json(200, toolkit) : error(404, 404, "ToolkitNotFound");
    }
    if (path === "/tools" && method === "GET") {
      const app = query.get("toolkit_slug");
      const items = [...this.tools.values()].filter(
        (tool) => app !== null && toolkitOfTool(tool) === app
      );
      return json(200, { items, next_cursor: null });
    }
    if ((match = /^\/tools\/([^/]+)$/u.exec(path)) && method === "GET") {
      const tool = this.tools.get(decodeURIComponent(match[1] ?? ""));
      return tool ? json(200, tool) : error(404, 404, "ToolNotFound");
    }
    if (
      (match = /^\/logs\/tool_execution\/([^/]+)$/u.exec(path)) &&
      method === "GET"
    ) {
      const log = this.loseLogs
        ? undefined
        : this.logs.get(decodeURIComponent(match[1] ?? ""));
      return log ? json(200, log) : error(404, 404, "LogNotFound");
    }
    if (path === "/auth_configs" && method === "GET") {
      const app = query.get("toolkit_slug");
      const items = [...this.authConfigs.values()].filter(
        (config) => app === null || config.toolkit.slug === app
      );
      return json(200, {
        items: items.map((item) => jsonValueSchema.parse(item)),
        next_cursor: null,
      });
    }
    if ((match = /^\/auth_configs\/([^/]+)$/u.exec(path)) && method === "GET") {
      const config = this.authConfigs.get(decodeURIComponent(match[1] ?? ""));
      return config
        ? json(200, { ...config })
        : error(404, 404, "AuthConfigNotFound");
    }
    if (path === "/connected_accounts/link" && method === "POST") {
      const sent = objectOf(body);
      const config = this.authConfigs.get(textOf(sent.auth_config_id));
      const linkOwner = textOf(sent.user_id);
      if (!config || linkOwner === "") return error(400, 400, "BadRequest");
      const account = this.addAccount({
        user_id: linkOwner,
        app: config.toolkit.slug,
        authConfig: config.id,
        status: "INITIATED",
      });
      return json(201, {
        redirect_url: `https://connect.composio.dev/link/${account.id}`,
        connected_account_id: account.id,
        expires_at: "2026-11-21T03:10:00.000Z",
      });
    }
    if (path === "/connected_accounts/complete_auth" && method === "POST") {
      const sent = objectOf(body);
      const id = /^session:(.+)$/u.exec(textOf(sent.session_uri))?.[1];
      const account = id === undefined ? undefined : this.accounts.get(id);
      if (!account || account.user_id !== sent.user_id)
        return error(400, 400, "BadRequest");
      account.status = "ACTIVE";
      return json(200, {
        connected_account_id: account.id,
        toolkit_slug: account.toolkit.slug,
      });
    }
    if (path === "/connected_accounts" && method === "POST") {
      const sent = objectOf(body);
      const config = this.authConfigs.get(
        textOf(objectOf(sent.auth_config).id)
      );
      const connection = objectOf(sent.connection);
      const keyOwner = textOf(connection.user_id);
      if (!config || keyOwner === "") return error(400, 400, "BadRequest");
      const fields = objectOf(objectOf(connection.state).val);
      const account = this.addAccount({
        user_id: keyOwner,
        app: config.toolkit.slug,
        authConfig: config.id,
      });
      account.heldFields = Object.fromEntries(
        Object.entries(fields).map(([name, value]) => [name, textOf(value)])
      );
      return json(201, { id: account.id, status: account.status });
    }
    if (path === "/connected_accounts" && method === "GET") {
      const owners = (query.get("user_ids") ?? "").split(",").filter(Boolean);
      const statuses = (query.get("statuses") ?? "").split(",").filter(Boolean);
      const limit = Number(query.get("limit") ?? "20");
      const start = Number(query.get("cursor") ?? "0");
      const all = [...this.accounts.values()].filter(
        (account) =>
          (this.listIgnoresOwner ||
            owners.length === 0 ||
            owners.includes(account.user_id)) &&
          (statuses.length === 0 || statuses.includes(account.status))
      );
      const page = all.slice(start, start + limit);
      const next = start + limit < all.length ? String(start + limit) : null;
      return json(200, {
        items: page.map(({ heldFields: _held, ...item }) => item),
        next_cursor: next,
      });
    }
    if (
      (match = /^\/connected_accounts\/([^/]+)\/revoke$/u.exec(path)) &&
      method === "POST"
    ) {
      const id = decodeURIComponent(match[1] ?? "");
      if (!this.accounts.has(id)) return error(404, 404, "NotFound");
      if (this.revokeStatus !== 200)
        return error(this.revokeStatus, this.revokeStatus, "RevokeRefused");
      this.revoked.push(id);
      return json(200, { revoked_tokens: 1 });
    }
    if ((match = /^\/connected_accounts\/([^/]+)$/u.exec(path))) {
      const id = decodeURIComponent(match[1] ?? "");
      const account = this.accounts.get(id);
      if (method === "GET") {
        if (!account) return error(404, 404, "NotFound");
        const { heldFields: _held, ...shown } = account;
        return json(200, shown);
      }
      if (method === "DELETE") {
        if (this.deleteStatus !== 200)
          return error(this.deleteStatus, this.deleteStatus, "DeleteFailed");
        if (!account) return error(404, 404, "NotFound");
        this.accounts.delete(id);
        this.deleted.push({
          id,
          revokeOnDelete: query.get("revoke_on_delete") === "true",
        });
        return json(200, { success: true, revoke_job_id: "job_fake" });
      }
    }
    return error(404, 404, "NotFound");
  }

  private createSession(body: JsonValue | undefined): Response {
    const sent = objectOf(body);
    if (Object.keys(sent).some((key) => !sessionKeys.has(key))) {
      return error(400, 10_400, "HTTP_BadRequest");
    }
    if (listOf(sent.hooks).length > 0 && !this.paidPlan) {
      return error(400, 4300, "ToolRouterV2_BadRequest");
    }
    const owner = textOf(sent.user_id);
    const pinned = objectOf(sent.connected_accounts);
    for (const ids of Object.values(pinned)) {
      for (const id of stringsOf(ids)) {
        if (this.accounts.get(id)?.user_id !== owner) {
          return error(400, 4306, "ToolRouterV2_InvalidConnectedAccountIds");
        }
      }
    }
    const tools: JsonObject = {};
    for (const [app, entry] of Object.entries(objectOf(sent.tools)))
      tools[app] = renamed(entry);
    const manage = objectOf(sent.manage_connections);
    const config: JsonObject = {
      user_id: owner,
      toolkits: renamed(sent.toolkits),
      instant: sent.instant === undefined ? true : sent.instant,
      manage_connections: {
        enabled: manage.enable === undefined ? true : manage.enable,
        enable_wait_for_connections: false,
        enable_connection_removal: manage.enable_connection_removal ?? true,
      },
      tools,
      tags: renamed(sent.tags),
      workbench: {
        enable: objectOf(sent.workbench).enable ?? true,
        tool_execution_enabled: true,
        proxy_execution_enabled: true,
        sandbox_size: "standard",
      },
      multi_account: {
        enable: objectOf(sent.multi_account).enable ?? false,
        require_explicit_selection: false,
      },
      preload: { tools: [] },
      search: { enable: objectOf(sent.search).enable ?? true },
      execute: {
        enable_multi_execute:
          objectOf(sent.execute).enable_multi_execute ?? true,
      },
    };
    if (Object.keys(pinned).length > 0) config.connected_accounts = pinned;
    if (sent.proxy_execute !== undefined)
      config.proxy_execute = objectOf(sent.proxy_execute);
    if (sent.hooks !== undefined) config.hooks = sent.hooks;
    const id = this.next("trs");
    this.sessions.set(id, { id, config, body: sent });
    return json(201, {
      session_id: id,
      config,
      config_version: 1,
      warnings: [],
    });
  }

  private async proxyExecute(
    sessionId: string,
    body: JsonValue | undefined
  ): Promise<Response> {
    const session = this.sessions.get(sessionId);
    if (!session) return error(404, 4331, "ToolRouterV2_SessionNotFound");
    const config = session.config;
    const app = stringsOf(objectOf(config.toolkits).enabled)[0] ?? "";
    const filtered =
      Object.values(objectOf(config.tools)).some(
        (entry) => Object.keys(objectOf(entry)).length > 0
      ) || Object.keys(objectOf(config.tags)).length > 0;
    if (objectOf(config.proxy_execute).enable !== true || filtered) {
      return error(403, 4320, "ToolRouterV2_ProxyExecutionDisabled");
    }
    if (this.proxyRefusal !== undefined) {
      return error(
        this.proxyRefusal.status,
        this.proxyRefusal.status,
        this.proxyRefusal.slug
      );
    }
    const sent = objectOf(body);
    if (textOf(sent.toolkit_slug) !== app) {
      return error(400, 400, "ToolRouterV2_BadRequest");
    }
    const accountId = stringsOf(objectOf(config.connected_accounts)[app])[0];
    const account =
      accountId === undefined ? undefined : this.accounts.get(accountId);
    if (account?.status !== "ACTIVE") {
      return error(400, 400, "ToolRouterV2_MissingAuthContext");
    }
    let url: URL;
    try {
      url = new URL(textOf(sent.endpoint));
    } catch {
      return error(400, 400, "ToolRouterV2_OriginMismatch");
    }
    const headers: Record<string, string> = {};
    for (const parameter of listOf(sent.parameters)) {
      const entry = objectOf(parameter);
      const name = textOf(entry.name);
      const value = textOf(entry.value);
      if (entry.type === "query") url.searchParams.append(name, value);
      else if (entry.type === "header") headers[name.toLowerCase()] = value;
      else return error(400, 400, "ToolRouterV2_BadRequest");
    }
    const method = textOf(sent.method);
    this.proxied.push({
      method,
      url: url.href,
      headers: { ...headers },
      body: sent.body,
    });
    const completed = (data: JsonValue, extra: JsonObject = {}) =>
      json(200, {
        result_type: "completed",
        status: 200,
        data,
        headers: { "content-type": "application/json" },
        ...extra,
      });
    switch (this.proxyAnswer) {
      case "binary":
        return completed(null, {
          binary_data: {
            url: "https://temp.composio.dev/files/fake.pdf",
            content_type: "application/pdf",
            size: 12,
            expires_at: "2026-11-28T03:00:00.000Z",
          },
        });
      case "staged":
        return completed({ s3url: "https://temp.composio.dev/files/fake.pdf" });
      case "inline":
        return completed({
          value: [{ id: "att1", name: "menu.pdf", contentBytes: "JVBERi0x" }],
        });
      case "blocked":
        return json(200, {
          result_type: "blocked",
          message: "Blocked.",
          block_reason: { type: "request_blocked" },
        });
      case undefined:
        break;
    }
    // The service adds the account's own sign-in, and a JSON body's type.
    const onward = new Headers(headers);
    onward.set("authorization", `Bearer held-by-the-service-${account.id}`);
    if (sent.body !== undefined) onward.set("content-type", "application/json");
    const answer = await this.proxyTarget(
      new Request(url, {
        method,
        headers: onward,
        body: sent.body === undefined ? undefined : JSON.stringify(sent.body),
      })
    );
    const text = await answer.text();
    let data: JsonValue | undefined;
    try {
      data = text === "" ? undefined : jsonValueSchema.parse(JSON.parse(text));
    } catch {
      data = text;
    }
    const answered: JsonObject = {};
    for (const [name, value] of answer.headers) answered[name] = value;
    const out: JsonObject = {
      result_type: "completed",
      status: answer.status,
      headers: answered,
    };
    if (data !== undefined) out.data = data;
    return json(200, out);
  }

  private execute(
    sessionId: string,
    body: JsonValue | undefined,
    control: boolean
  ): Response {
    const session = this.sessions.get(sessionId);
    if (!session) return error(404, 4331, "ToolRouterV2_SessionNotFound");
    const sent = objectOf(body);
    const slug = textOf(sent.tool_slug);
    const tool = this.tools.get(slug);
    if (!tool) return error(404, 404, "ToolNotFound");
    const config = session.config;
    const app = stringsOf(objectOf(config.toolkits).enabled)[0] ?? "";
    const allowed = stringsOf(objectOf(objectOf(config.tools)[app]).enabled);
    if (allowed.length > 0 && !allowed.includes(slug)) {
      return error(400, 4310, "ToolRouterV2_ToolNotInEnabledList");
    }
    const tags = stringsOf(tool.tags);
    const filter = objectOf(config.tags);
    const needs = stringsOf(filter.enabled);
    const bars = stringsOf(filter.disabled);
    if (
      needs.some((tag) => !tags.includes(tag)) ||
      bars.some((tag) => tags.includes(tag))
    ) {
      return error(400, 4328, "ToolRouterV2_ToolTagNotAllowed");
    }
    const args = sent.arguments ?? {};
    this.executions.push({ session: sessionId, tool: slug, arguments: args });
    const answered = this.answer(slug, args);
    const logId = this.next("log");
    const kept = control ? this.controlKeeps : !this.zdr;
    const log: JsonObject = {
      id: logId,
      timestamp: "2026-11-21T03:00:00.000Z",
      type: "tool.execution",
      status:
        answered.result_type === undefined ||
        answered.result_type === "completed"
          ? "success"
          : "error",
      level: "info",
      metadata: {
        user_id: textOf(config.user_id),
        connected_account_id: "",
        credential_source: "no_auth",
        toolkit: { slug: app },
        tool: { slug, version: textOf(tool.version), is_deprecated: false },
      },
      context: { session_id: sessionId, request_id: "req_fake" },
    };
    if (kept) {
      log.data = {
        success: true,
        request: { payload: args },
        response: {
          status_code: null,
          body: { successful: true, error: null, data: answered.data },
        },
        logs: [],
      };
    } else if (this.noContentData !== undefined) {
      log.data = this.noContentData;
    }
    this.logs.set(logId, log);
    return json(200, {
      data: answered.data,
      error: answered.error ?? null,
      log_id: logId,
      result_type: answered.result_type ?? "completed",
    });
  }
}
