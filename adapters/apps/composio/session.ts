/**
 * A tool-router session as we create it, and the check of its readback (apps plan 1.1 and 1.3,
 * with the cold review's session finding). Every default is set on the wire, none left to the
 * project: Instant off (omitting it turns it on), the workbench, tool search, multi-execute,
 * connection management, multi-account and proxy execution off, and nothing preloaded. A read
 * session filters to `readOnlyHint` so the service refuses a changed hint itself (4328); a write
 * session holds one slug. The readback is compared before every use, owner and pinned account
 * included, so one person's call can never run on a session made for another.
 *
 * The readback's shape was seen live on 2026-11-21 (made-up owner, no account): `config.toolkits`
 * and `config.tools.<app>` and `config.tags` use `enabled`/`disabled`, and `config.workbench`
 * always shows `tool_execution_enabled` and `proxy_execution_enabled` as true beside `enable:
 * false`, which concern the workbench and are not compared. How a pinned account reads back was
 * not seen (it needs a connected account): an account given as a list of one or as the bare id is
 * accepted, and anything else, a missing one included, is a mismatch.
 *
 * A relay session (OLK3) is the one kind with proxy execution on: one app, the one pinned account,
 * no tool list and no tags, since the service refuses proxy execution on a filtered session (403
 * `ToolRouterV2_ProxyExecutionDisabled`, docs.composio.dev/docs/proxy-execute, read 2026-11-27).
 * Its readback must show proxy on and no tool or tag; every other kind's must show proxy off. Its
 * id never leaves the relay, and is never used to execute a tool.
 */
import { z } from "zod";
import type { JsonObject, JsonValue } from "@core/control-plane/types";

export interface SessionSpec {
  readonly owner: string;
  readonly app: string;
  /** The one connected account the session may use. Absent only for a no-auth canary. */
  readonly accountId?: string | undefined;
  /** The exact slugs it may run; absent means the toolkit under the hint filter. */
  readonly tools?: readonly string[] | undefined;
  readonly readOnly: boolean;
  /** CMB9's result check, on only where the settings file turns it on. */
  readonly injectionCheck: boolean;
  /** A relay session (OLK3): proxy execution on, and no tools or tags, whatever else says. */
  readonly relay?: true | undefined;
}

const readHints = {
  enable: ["readOnlyHint"],
  disable: ["createHint", "updateHint", "destructiveHint"],
} as const;

/** The id our one result hook carries. */
const injectionHookId = "results-injection";

export function sessionBody(spec: SessionSpec): JsonObject {
  const body: JsonObject = {
    user_id: spec.owner,
    toolkits: { enable: [spec.app] },
    instant: false,
    workbench: { enable: false },
    search: { enable: false },
    execute: { enable_multi_execute: false },
    manage_connections: { enable: false, enable_connection_removal: false },
    multi_account: { enable: false },
    proxy_execute: { enable: spec.relay === true },
  };
  if (spec.accountId !== undefined) {
    body.connected_accounts = { [spec.app]: [spec.accountId] };
  }
  if (spec.tools !== undefined && spec.relay !== true) {
    body.tools = { [spec.app]: { enable: [...spec.tools] } };
  }
  if (spec.readOnly && spec.relay !== true) {
    body.tags = {
      enable: [...readHints.enable],
      disable: [...readHints.disable],
    };
  }
  if (spec.injectionCheck) {
    body.hooks = [
      {
        id: injectionHookId,
        type: "after_execute",
        applies_to: "all",
        handler: { type: "prompt_injection_check", action: "block" },
      },
    ];
  }
  return body;
}

/** What the cache keys a session by: owner, account, app, its kind and the policy it was made under. */
export function sessionKey(spec: SessionSpec) {
  return [
    spec.owner,
    spec.accountId ?? "",
    spec.app,
    spec.relay === true ? "relay" : spec.readOnly ? "read" : "write",
    (spec.tools ?? []).join(","),
    spec.injectionCheck ? "hook" : "",
  ].join("\n");
}

const listSchema = z.array(z.string());
const switchSchema = z.looseObject({ enable: z.boolean() });
const enabledSchema = z.looseObject({ enabled: z.boolean() });

const readbackSchema = z.looseObject({
  session_id: z.string(),
  config: z.looseObject({
    user_id: z.string(),
    toolkits: z.looseObject({ enabled: listSchema }),
    connected_accounts: z.record(z.string(), z.json()).optional(),
    tools: z
      .record(z.string(), z.looseObject({ enabled: listSchema.optional() }))
      .optional(),
    tags: z
      .looseObject({
        enabled: listSchema.optional(),
        disabled: listSchema.optional(),
      })
      .optional(),
    instant: z.boolean(),
    workbench: switchSchema,
    search: switchSchema,
    execute: z.looseObject({ enable_multi_execute: z.boolean() }),
    manage_connections: enabledSchema,
    multi_account: switchSchema,
    proxy_execute: switchSchema.optional(),
    preload: z.looseObject({ tools: listSchema.optional() }).optional(),
    hooks: z.array(z.json()).optional(),
  }),
});

const sameList = (a: readonly string[] | undefined, b: readonly string[]) =>
  a !== undefined &&
  a.length === b.length &&
  [...a].toSorted().every((item, index) => item === [...b].toSorted()[index]);

function accountMatches(value: JsonValue | undefined, accountId: string) {
  if (value === accountId) return true;
  return Array.isArray(value) && value.length === 1 && value[0] === accountId;
}

/** Why a readback differs from what we asked for, or undefined when every field matches. */
export function readbackMismatch(
  spec: SessionSpec,
  sessionId: string,
  body: JsonValue | undefined
): string | undefined {
  const parsed = readbackSchema.safeParse(body);
  if (!parsed.success) return "shape";
  const { config } = parsed.data;
  if (parsed.data.session_id !== sessionId) return "session_id";
  if (config.user_id !== spec.owner) return "user_id";
  if (!sameList(config.toolkits.enabled, [spec.app])) return "toolkits";
  const accounts = config.connected_accounts ?? {};
  if (spec.accountId === undefined) {
    if (Object.keys(accounts).length > 0) return "connected_accounts";
  } else if (
    Object.keys(accounts).length !== 1 ||
    !accountMatches(accounts[spec.app], spec.accountId)
  ) {
    return "connected_accounts";
  }
  const tools = config.tools ?? {};
  if (spec.relay === true) {
    // No tool list and no tag of any kind: the service carries proxy calls only unfiltered.
    if (Object.values(tools).some((entry) => Object.keys(entry).length > 0)) {
      return "tools";
    }
  } else if (spec.tools === undefined) {
    if (
      Object.values(tools).some((entry) => (entry.enabled ?? []).length > 0)
    ) {
      return "tools";
    }
  } else if (
    Object.keys(tools).length !== 1 ||
    !sameList(tools[spec.app]?.enabled, spec.tools)
  ) {
    return "tools";
  }
  if (spec.readOnly && spec.relay !== true) {
    if (
      !sameList(config.tags?.enabled, readHints.enable) ||
      !sameList(config.tags?.disabled, readHints.disable)
    ) {
      return "tags";
    }
  } else if (
    (config.tags?.enabled ?? []).length > 0 ||
    (config.tags?.disabled ?? []).length > 0
  ) {
    return "tags";
  }
  if (config.instant) return "instant";
  if (config.workbench.enable) return "workbench";
  if (config.search.enable) return "search";
  if (config.execute.enable_multi_execute) return "multi_execute";
  if (config.manage_connections.enabled) return "manage_connections";
  if (config.multi_account.enable) return "multi_account";
  if (spec.relay === true) {
    if (config.proxy_execute?.enable !== true) return "proxy_execute";
  } else if (config.proxy_execute?.enable !== false) return "proxy_execute";
  if ((config.preload?.tools ?? []).length > 0) return "preload";
  const hooks = config.hooks ?? [];
  if (spec.injectionCheck ? hooks.length !== 1 : hooks.length > 0) {
    return "hooks";
  }
  return undefined;
}
