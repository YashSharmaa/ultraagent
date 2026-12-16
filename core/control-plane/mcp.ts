/**
 * The gated MCP client surface (workspace round, HX-F; decision HX87; plan 2 "MCP and connectors",
 * `[v1] remote`, `[later] stdio`). Eve can mount a remote MCP server as a connection whose tools the
 * model finds with `eve__search` and calls with `eve__tool`. "A malicious server can exfiltrate
 * sensitive data from anything that enters the model's context", so a server reaches anyone only
 * as an entry here: one the founders vetted and counsel read, its endpoint and data policy declared
 * by its adapter (the layer law: no host outside `adapters/`), and each of its tools listed by name
 * with our own effect class, never the server's own hints alone.
 *
 * Per call, in code: off unless its caller says the market's switch is on (`featureOn`; the
 * `mcpConnections` feature, AGB-p1-p2-1), never in a group, nothing the list does not name, a read
 * runs, and anything else asks every time with its exact input shown. Pure.
 */
import { z } from "zod";
import { canonicalJson } from "../agent-protocols/jcs";
import { toolSlotSchema } from "./types";
import type { JsonObject } from "./types";

const toolName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u);

/** A JSON Schema as a JSON object, as `jsonObjectSchema` in `./types` reads one. */
const jsonObject = z.record(z.string(), z.json());

const mcpToolRowSchema = z.strictObject({
  effectClass: z.enum(["read", "reversible", "irreversible"]),
  /** What each argument is, as `config/tools.ts` says it for ours. */
  slots: z.record(z.string().min(1), toolSlotSchema).default({}),
  /**
   * The tool as the founders vetted it, pinned (the tool-poisoning route): `eve__search` shows the
   * model each listed tool's own description and a signature from its schemas, as the server
   * writes them, under no approval and through no screen. So each is pinned here exactly as read,
   * and `mcpCatalogDrift` holds a server off whenever what it lists differs.
   */
  description: z.string().min(1).max(4000),
  title: z.string().min(1).max(200).optional(),
  inputSchema: jsonObject,
  outputSchema: jsonObject.optional(),
});

export const mcpServerSchema = z.strictObject({
  /** The adapter whose `definition.ts` holds the endpoint and the data-handling declaration. */
  adapter: z.string().min(1).max(80),
  /** What the model reads to choose it. Words about the server, never a vendor's claim. */
  description: z.string().trim().min(1).max(300),
  /** Each person signs in with their own account; no server is reached on one shared key. */
  auth: z.enum(["user", "none"]),
  tools: z.record(toolName, mcpToolRowSchema),
});
export type McpServer = z.infer<typeof mcpServerSchema>;

/**
 * A server prepared for vetting and not vetted (agents round 2, s3; AGR-s3-5): our effect class and
 * slots per tool it would offer, and nothing of its words or schemas, which only its own catalog,
 * read at vetting, can pin. Never mounted, never a row of the tools table, and never offered: it
 * becomes a server entry only through `vetMcpCandidate`, with the catalog the founders read, once
 * counsel has read its data policy and its adapter's declaration lets the gate pass in a market.
 * `alternativeTo` names our own adapter it would stand beside, for the same vendor.
 */
export const mcpCandidateSchema = z.strictObject({
  adapter: z.string().min(1).max(80),
  description: z.string().trim().min(1).max(300),
  auth: z.enum(["user", "none"]),
  alternativeTo: z.string().min(1).max(80).optional(),
  /** What it waits on, in words for the founders. */
  waitsOn: z.string().trim().min(1).max(600),
  tools: z.record(
    toolName,
    z.strictObject({
      effectClass: z.enum(["read", "reversible", "irreversible"]),
      slots: z.record(z.string().min(1), toolSlotSchema).default({}),
    })
  ),
});
export type McpCandidate = z.infer<typeof mcpCandidateSchema>;

/** One tool of a server's `tools/list` answer, as far as anything the model sees is in it. */
const listedToolSchema = z.looseObject({
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  inputSchema: jsonObject,
  outputSchema: jsonObject.optional(),
});

/**
 * Reads a vetted server's catalog, its `tools/list` answer, once per mount (a port its adapter
 * provides). What it returns is the server's and untrusted, so every entry is checked here.
 */
export type McpCatalogReader = (
  signal: AbortSignal
) => Promise<readonly unknown[]>;

const sameJson = (a: JsonObject | undefined, b: JsonObject | undefined) =>
  a === undefined || b === undefined
    ? a === b
    : canonicalJson(a) === canonicalJson(b);

/**
 * The listed tools a server's catalog does not show as vetted: words, title, input or output schema
 * changed, added or dropped (compared in RFC 8785 form, so key order is no change), an entry that
 * is not a tool, or a name listed twice. A tool our entry does not list never reaches the model
 * (`mcpAllowList`) and is not compared; a vetted tool the server no longer lists is simply not
 * offered. Any name returned holds the whole server off. Sorted.
 */
export function mcpCatalogDrift(
  server: McpServer,
  listed: readonly unknown[]
): readonly string[] {
  const seen = new Set<string>();
  const drifted = new Set<string>();
  for (const entry of listed) {
    const named = z.looseObject({ name: z.string() }).safeParse(entry);
    if (!named.success || !Object.hasOwn(server.tools, named.data.name)) {
      continue;
    }
    const { name } = named.data;
    const pin = server.tools[name];
    const tool = listedToolSchema.safeParse(entry);
    if (
      pin === undefined ||
      seen.has(name) ||
      !tool.success ||
      tool.data.description !== pin.description ||
      tool.data.title !== pin.title ||
      !sameJson(tool.data.inputSchema, pin.inputSchema) ||
      !sameJson(tool.data.outputSchema, pin.outputSchema)
    ) {
      drifted.add(name);
    }
    seen.add(name);
  }
  return [...drifted].toSorted();
}

/**
 * A candidate made a server entry from the catalog the founders read at vetting: each tool it names
 * pinned exactly as that catalog lists it, with our effect class and slots. Refused, with the
 * names, where any tool it names is missing, listed twice, or not a tool with a description and an
 * input schema: a candidate is vetted whole or not at all. The words are the server's, and the
 * founders read them before the entry is written into `config/mcp.ts`.
 */
export function vetMcpCandidate(
  candidate: McpCandidate,
  listed: readonly unknown[]
):
  | { readonly ok: true; readonly server: McpServer }
  | { readonly ok: false; readonly unvetted: readonly string[] } {
  const found = new Map<string, z.infer<typeof listedToolSchema>>();
  const twice = new Set<string>();
  for (const entry of listed) {
    const tool = listedToolSchema.safeParse(entry);
    if (!tool.success) continue;
    if (found.has(tool.data.name)) twice.add(tool.data.name);
    found.set(tool.data.name, tool.data);
  }
  const unvetted = Object.keys(candidate.tools).filter((name) => {
    const tool = found.get(name);
    return (
      tool === undefined ||
      twice.has(name) ||
      tool.description === undefined ||
      tool.description.trim() === ""
    );
  });
  if (unvetted.length > 0) {
    return { ok: false, unvetted: unvetted.toSorted() };
  }
  const tools = Object.fromEntries(
    Object.entries(candidate.tools).map(([name, row]) => {
      const tool = found.get(name);
      // A title or an output schema the catalog leaves out stays out (undefined reads as absent).
      return [
        name,
        {
          effectClass: row.effectClass,
          slots: row.slots,
          description: tool?.description ?? "",
          title: tool?.title,
          inputSchema: tool?.inputSchema ?? {},
          outputSchema: tool?.outputSchema,
        },
      ];
    })
  );
  const server = mcpServerSchema.safeParse({
    adapter: candidate.adapter,
    description: candidate.description,
    auth: candidate.auth,
    tools,
  });
  return server.success
    ? { ok: true, server: server.data }
    : { ok: false, unvetted: Object.keys(candidate.tools).toSorted() };
}

/** The names the model may see on a server: those its entry lists, and no others. */
export function mcpAllowList(server: McpServer) {
  return Object.keys(server.tools).toSorted();
}

type McpRefusal = "off" | "group" | "unlisted" | "other_server";

export type McpCallDecision =
  | { readonly decision: "not-applicable" }
  | { readonly decision: "user-approval" }
  | { readonly decision: "denied"; readonly why: McpRefusal };

/**
 * One call, decided in code before it reaches the server. `toolName` is Eve's qualified name,
 * `<server>__<tool>`; a name from another server, or one the entry does not list, is refused.
 */
export function mcpCallDecision(input: {
  readonly serverName: string;
  readonly server: McpServer;
  readonly toolName: string;
  readonly featureOn: boolean;
  readonly inGroup: boolean;
}): McpCallDecision {
  if (!input.featureOn) return { decision: "denied", why: "off" };
  if (input.inGroup) return { decision: "denied", why: "group" };
  const prefix = `${input.serverName}__`;
  if (!input.toolName.startsWith(prefix)) {
    return { decision: "denied", why: "other_server" };
  }
  const row = input.server.tools[input.toolName.slice(prefix.length)];
  if (row === undefined) return { decision: "denied", why: "unlisted" };
  return row.effectClass === "read"
    ? { decision: "not-applicable" }
    : { decision: "user-approval" };
}

/** The feature every vetted server's tools sit behind (AGB-p1-p2-1). */
export const mcpFeature = "mcpConnections";

/**
 * Each vetted server's tools as rows of the tools table (WX2), named as Eve names them,
 * `<server>__<tool>`: our own effect class and slots, behind `mcpConnections`, and read as words
 * from outside (screen coverage's `reads`), so a tool a server adds is never a row and never runs.
 */
export function mcpToolRows(servers: Readonly<Record<string, McpServer>>) {
  return Object.fromEntries(
    Object.entries(servers).flatMap(([serverName, server]) =>
      Object.entries(server.tools).map(([tool, row]) => [
        `${serverName}__${tool}`,
        {
          effectClass: row.effectClass,
          feature: mcpFeature,
          reads: "outside" as const,
          screenAs: "tool_result" as const,
          slots: row.slots,
        },
      ])
    )
  );
}

/**
 * What one call's approval policy answers, as Eve takes it (AGB-p1-p2-1). The gate above decides,
 * with one hold of its own: an irreversible tool reached through `eve__tool` is refused, since the
 * intent row the gate writes for every irreversible call is keyed on the name the model called, and
 * here that name is `eve__tool`. It comes back once such a call writes its own row.
 */
export function mcpApprovalStatus(
  input: Parameters<typeof mcpCallDecision>[0]
): "not-applicable" | "user-approval" | "denied" {
  const decision = mcpCallDecision(input);
  if (decision.decision === "denied") return "denied";
  const row =
    input.server.tools[input.toolName.slice(input.serverName.length + 2)];
  if (row?.effectClass === "irreversible") return "denied";
  return decision.decision;
}
