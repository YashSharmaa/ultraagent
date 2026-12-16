import { z } from "zod";

const messageSchema = z.looseObject({
  id: z.number().optional(),
  method: z.string(),
  params: z
    .looseObject({
      name: z.string().optional(),
      arguments: z
        .looseObject({ meeting_ids: z.array(z.string()).optional() })
        .optional(),
    })
    .optional(),
});

/**
 * Granola's MCP server and its sign-in, in memory (field round 2, B10, decision CDT3): JSON-RPC
 * over streamable HTTP at `/mcp` (`initialize` with an `Mcp-Session-Id`, the `initialized`
 * notification answered 202, `tools/call`, with answers as JSON or as one server-sent event), and
 * OAuth metadata discovery, dynamic client registration and the token endpoint. The tools'
 * result shape (`structuredContent.meetings`) is assumed, since Granola does not document it:
 * a recorded answer from a real account replaces it before the route comes on. Nothing here
 * reaches Granola.
 */

export interface FakeMcpMeeting {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly attendees: readonly {
    readonly name: string | null;
    readonly email: string;
  }[];
  readonly summary: string;
  readonly transcript: string;
}

export class FakeGranolaMcp {
  readonly hits: string[] = [];
  readonly tools: string[] = [];
  readonly registered: unknown[] = [];
  readonly #token: string;
  readonly meetings: FakeMcpMeeting[];
  /** Answer `tools/call` as one server-sent event rather than JSON. */
  eventStream = false;

  constructor(token: string, meetings: readonly FakeMcpMeeting[] = []) {
    this.#token = token;
    this.meetings = [...meetings];
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    this.hits.push(`${request.method} ${url.host}${url.pathname}`);
    if (url.pathname === "/.well-known/oauth-protected-resource") {
      return Response.json({
        resource: "https://mcp.granola.ai/mcp",
        authorization_servers: ["https://mcp-auth.granola.ai"],
      });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return Response.json({
        issuer: "https://mcp-auth.granola.ai",
        authorization_endpoint: "https://mcp-auth.granola.ai/authorize",
        token_endpoint: "https://mcp-auth.granola.ai/token",
        registration_endpoint: "https://mcp-auth.granola.ai/register",
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (url.pathname === "/register") {
      this.registered.push(await request.json());
      return Response.json(
        { client_id: "fake-dcr-client-0001" },
        { status: 201 }
      );
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(await request.text());
      if (form.get("code_verifier") === null || form.get("code") === null) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      return Response.json({ access_token: this.#token, expires_in: 3600 });
    }
    if (url.pathname !== "/mcp" || request.method !== "POST") {
      return new Response("not found", { status: 404 });
    }
    if (request.headers.get("authorization") !== `Bearer ${this.#token}`) {
      return new Response("unauthorized", { status: 401 });
    }
    const message = messageSchema.parse(await request.json());
    if (message.method === "initialize") {
      return Response.json(
        {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "granola", version: "fake" },
          },
        },
        { headers: { "mcp-session-id": "fake-session-0001" } }
      );
    }
    if (request.headers.get("mcp-session-id") !== "fake-session-0001") {
      return new Response("no session", { status: 400 });
    }
    if (message.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (message.method === "tools/call") {
      const name = message.params?.name ?? "";
      this.tools.push(name);
      const wanted = message.params?.arguments?.meeting_ids;
      const shown = this.meetings
        .filter(
          (meeting) =>
            name === "list_meetings" || (wanted ?? []).includes(meeting.id)
        )
        .map((meeting) => {
          // oxlint-disable-next-line anti-slop/no-known-value-widening, anti-slop/no-unsafe-dictionary-type -- The tool answers only the fields asked, so the fake builds an open object.
          const shownMeeting: Record<string, string | object> = {
            id: meeting.id,
            title: meeting.title,
            date: meeting.date,
            attendees: meeting.attendees,
          };
          if (name === "get_meetings") shownMeeting.summary = meeting.summary;
          return shownMeeting;
        });
      const answer = {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          content: [
            { type: "text", text: JSON.stringify({ meetings: shown }) },
          ],
          structuredContent: { meetings: shown },
        },
      };
      if (this.eventStream) {
        return new Response(
          `event: message\ndata: ${JSON.stringify(answer)}\n\n`,
          {
            headers: { "content-type": "text/event-stream" },
          }
        );
      }
      return Response.json(answer);
    }
    return Response.json({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32_601, message: "Method not found" },
    });
  }
}
