/**
 * Swiggy's own Food MCP server, as the person themselves (decision FDL2), from Swiggy's builder
 * reference (mcp.swiggy.com/builders, read 2026-11-14): streamable HTTP, JSON-RPC 2.0, OAuth 2.1
 * with PKCE and dynamic client registration, the person signing in with their own number and a
 * one-time code. The token is theirs and comes from the connector for each call, never from the
 * environment. A session per call: initialize, say so, one tool; nothing is kept between calls.
 *
 * Failures, as Swiggy documents them: HTTP 401 or JSON-RPC -32001 is a lapsed sign-in; a domain
 * failure is HTTP 200 with `isError` or `success: false` and a message, read here into a refusal
 * where its words are plain (closed, out of stock, unserviceable, payment); 502, 503 and 504 may
 * be retried, but never a place, which Swiggy does not de-duplicate.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { OrderRefusedError } from "@core/ports/booking/on-demand";
import type { JsonObject } from "@core/control-plane/types";

const swiggyFoodEndpoint = "https://mcp.swiggy.com/food";
const protocolVersion = "2025-06-18";
const limitMs = 15_000;

export interface SwiggyMcpDeps {
  readonly fetch: typeof fetch;
  /** The person's own Swiggy access token, from the connector. Throws when they have none. */
  readonly token: (ctl: Ctl) => Promise<string>;
}

const rpcSchema = z.looseObject({
  result: z
    .looseObject({
      isError: z.boolean().optional(),
      structuredContent: z
        .looseObject({
          success: z.boolean().optional(),
          data: z.unknown().optional(),
          error: z.looseObject({ message: z.string().optional() }).optional(),
        })
        .optional(),
      content: z
        .array(z.looseObject({ type: z.string(), text: z.string().optional() }))
        .optional(),
    })
    .optional(),
  error: z
    .looseObject({
      code: z.number().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

/** A domain failure's words as the refusal it is, or undefined where they say nothing plain. */
function refusalOf(words: string) {
  if (/\b(?:closed|not accepting|offline|opens at)\b/iu.test(words))
    return "store_closed" as const;
  if (
    /\b(?:out of stock|sold out|unavailable|not available|in_stock)\b/iu.test(
      words
    )
  )
    return "item_unavailable" as const;
  if (
    /\b(?:unserviceable|not serviceable|serviceability|does not deliver|too far)\b/iu.test(
      words
    )
  )
    return "out_of_range" as const;
  if (/\b(?:payment|insufficient|debit|declined|balance)\b/iu.test(words))
    return "payment_declined" as const;
  if (/\bnot found\b/iu.test(words)) return "not_found" as const;
  return undefined;
}

function statusFault(status: number) {
  if (status === 401 || status === 403) {
    return new PortError(
      "on_demand.signed_out",
      "Their Swiggy sign-in has lapsed.",
      { retryable: false }
    );
  }
  return new PortError(
    "on_demand.transport",
    `Swiggy answered ${String(status)}.`,
    {
      retryable: status === 502 || status === 503 || status === 504,
    }
  );
}

export function createSwiggyMcp(deps: SwiggyMcpDeps) {
  async function post(
    body: JsonObject,
    headers: Record<string, string>,
    ctl: Ctl
  ) {
    return deps
      .fetch(swiggyFoodEndpoint, {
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

  /** One JSON-RPC answer, from a JSON body or the last data line of an event stream. */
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

  /** Calls one tool and returns its `data` read by `schema`, or throws the refusal or fault it is. */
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
    if (!opened.ok) throw statusFault(opened.status);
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
    if (!called.ok) throw statusFault(called.status);
    const answer = await answerOf(called);
    if (answer.error) {
      if (answer.error.code === -32001) throw statusFault(401);
      throw new PortError("on_demand.tool_error", "Swiggy refused the call.", {
        retryable: false,
      });
    }
    const content = answer.result?.structuredContent;
    const failed =
      answer.result?.isError === true || content?.success === false;
    if (failed) {
      const words = [
        content?.error?.message ?? "",
        ...(answer.result?.content ?? []).map((part) => part.text ?? ""),
      ].join(" ");
      const refusal = refusalOf(words);
      if (refusal) throw new OrderRefusedError(refusal, `Swiggy: ${refusal}`);
      throw new PortError("on_demand.tool_error", "Swiggy's tool said no.", {
        retryable: false,
      });
    }
    const read = schema.safeParse(content?.data);
    if (!read.success)
      throw new PortError(
        "on_demand.shape",
        `Swiggy's ${name} answer was unreadable.`,
        { retryable: false }
      );
    return read.data;
  };
}
