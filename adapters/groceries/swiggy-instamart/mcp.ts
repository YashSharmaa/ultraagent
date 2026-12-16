/**
 * Swiggy's Instamart MCP server (`POST mcp.swiggy.com/im`, Model Context Protocol over streamable
 * HTTP), one tool call per session: initialize, say so, call, read `structuredContent`. The token is
 * the person's own Swiggy sign-in (OAuth 2.1 with PKCE), from the connector for each call; nothing
 * is kept between calls. The same mechanics as the Dineout partner (`adapters/reservations/
 * swiggy-dineout/partner.ts`), kept here because an adapter never imports another.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { JsonObject } from "@core/control-plane/types";

const instamartEndpoint = "https://mcp.swiggy.com/im";
const protocolVersion = "2025-06-18";
const limitMs = 15_000;

const rpcSchema = z.looseObject({
  result: z
    .looseObject({
      isError: z.boolean().optional(),
      structuredContent: z
        .looseObject({
          success: z.boolean().optional(),
          data: z.unknown().optional(),
          message: z.string().optional(),
          error: z.looseObject({ message: z.string().optional() }).optional(),
        })
        .optional(),
      content: z
        .array(z.looseObject({ type: z.string(), text: z.string().optional() }))
        .optional(),
    })
    .optional(),
  error: z.looseObject({ message: z.string().optional() }).optional(),
});

/** A tool that said no, with its words, for the port to read as a refusal. */
export class ToolRefusal extends Error {
  readonly words: string;
  constructor(words: string) {
    super("Swiggy's tool said no.");
    this.name = "ToolRefusal";
    this.words = words;
  }
}

export interface McpDeps {
  readonly fetch: typeof fetch;
  readonly token: (ctl: Ctl) => Promise<string>;
}

function statusError(status: number) {
  if (status === 401 || status === 403) {
    return new PortError(
      "on_demand.signed_out",
      "Their Swiggy sign-in has lapsed.",
      { retryable: false }
    );
  }
  return new PortError(
    "on_demand.status",
    `Swiggy answered ${String(status)}.`,
    { retryable: status >= 500 }
  );
}

export function mcpClient(deps: McpDeps) {
  async function post(
    body: JsonObject,
    headers: Record<string, string>,
    ctl: Ctl
  ) {
    return deps
      .fetch(instamartEndpoint, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
          "mcp-protocol-version": protocolVersion,
          ...headers,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(limitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError("on_demand.unreachable", "Swiggy did not answer.", {
          retryable: true,
          cause,
        });
      });
  }

  async function answerOf(response: Response) {
    const text = await response.text();
    const type = response.headers.get("content-type") ?? "";
    const json = type.includes("text/event-stream")
      ? text
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .at(-1)
      : text;
    try {
      return rpcSchema.parse(JSON.parse(json ?? ""));
    } catch {
      throw new PortError(
        "on_demand.shape",
        "Swiggy's answer was unreadable.",
        { retryable: false }
      );
    }
  }

  /** One tool's `data`, read by `schema`. A tool's own no is a `ToolRefusal`; a fault a `PortError`. */
  return async function tool<TSchema extends z.ZodType>(
    name: string,
    args: JsonObject,
    schema: TSchema,
    ctl: Ctl
  ): Promise<z.infer<TSchema>> {
    const token = await deps.token(ctl);
    const auth = { authorization: `Bearer ${token}` };
    const opened = await post(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: "agent", version: "1" },
        },
      },
      auth,
      ctl
    );
    if (!opened.ok) throw statusError(opened.status);
    await answerOf(opened);
    const session = opened.headers.get("mcp-session-id");
    const withSession = session ? { ...auth, "mcp-session-id": session } : auth;
    await post(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      withSession,
      ctl
    );
    const called = await post(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name, arguments: args },
      },
      withSession,
      ctl
    );
    ctl.account?.({ kind: "search", calls: 1, state: "finished" });
    if (!called.ok) throw statusError(called.status);
    const answer = await answerOf(called);
    if (answer.error)
      throw new PortError("on_demand.tool_error", "Swiggy refused the call.", {
        retryable: false,
      });
    const content = answer.result?.structuredContent;
    const words = [
      content?.message,
      content?.error?.message,
      ...(answer.result?.content ?? []).map((part) => part.text),
    ]
      .filter(Boolean)
      .join(" ");
    if (answer.result?.isError || content?.success === false)
      throw new ToolRefusal(words);
    const parsed = schema.safeParse(content?.data);
    if (!parsed.success)
      throw new PortError("on_demand.shape", "Swiggy's answer did not parse.", {
        retryable: false,
      });
    return parsed.data;
  };
}
