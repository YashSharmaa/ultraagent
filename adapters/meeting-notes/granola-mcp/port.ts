/**
 * Granola's MCP server (`https://mcp.granola.ai/mcp`, streamable HTTP), the route that works on
 * Granola's free plan with 30 days of notes (field round 2, B10, decision CDT3). A person signs
 * in at Granola through OAuth with dynamic client registration (`oauth.ts`), and their bearer
 * token reaches only this server. Each call opens a session (`initialize`, then
 * `notifications/initialized`) and calls one read tool: `list_meetings` for the list and
 * `get_meetings` for one meeting. Nothing that changes a note or a folder is ever called, nor
 * `get_meeting_transcript`, so the words said never cross.
 *
 * The tools' result shapes are not in Granola's documentation, so they are read as structured
 * content (or a JSON text block) in the shape the fixture assumes, and anything else fails
 * closed as unreadable. The route stays off (`granolaMcpConnector`, on in no market) until the
 * founders add its redirect URI and a recorded answer from a real account replaces the assumed
 * fixture. Granola says about 100 calls a minute across its tools, so 90 are kept here.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import { RateWindow } from "@core/ports/pacing";
import type { MeetingNote, MeetingNotesPort } from "@core/ports/work-apps";

export const granolaMcpEndpoint = "https://mcp.granola.ai/mcp";
const protocolVersion = "2025-06-18";
const callLimitMs = 15_000;
const pace = { limit: 90, windowMs: 60_000 } as const;
/** The read tools this adapter may call, and no other. */
const readTools = ["list_meetings", "get_meetings"] as const;

const attendeeSchema = z.union([
  z.string().transform((name) => ({ name })),
  z.looseObject({ name: z.string().nullish() }),
]);
const meetingSchema = z.looseObject({
  id: z.string().min(1).max(100),
  title: z.string().nullish(),
  date: z.string().nullish(),
  attendees: z.array(attendeeSchema).nullish(),
  url: z.string().nullish(),
  summary: z.string().nullish(),
});
const meetingsSchema = z.looseObject({ meetings: z.array(meetingSchema) });

const rpcSchema = z.looseObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string()]).optional(),
  result: z
    .looseObject({
      isError: z.boolean().optional(),
      structuredContent: z.unknown().optional(),
      content: z
        .array(z.looseObject({ type: z.string(), text: z.string().optional() }))
        .optional(),
    })
    .optional(),
  error: z.looseObject({ code: z.number(), message: z.string() }).optional(),
});

const idPattern = /^[A-Za-z0-9_-]{1,100}$/u;
const actionHeading =
  /^#{1,6}\s*(?:\*\*)?\s*(?:action items?|next steps?|to-?dos?|follow[- ]ups?)\b/iu;

function actionItemsOf(markdown: string) {
  const items: string[] = [];
  let inside = false;
  for (const line of markdown.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (/^#{1,6}\s/u.test(trimmed)) {
      inside = actionHeading.test(trimmed);
      continue;
    }
    if (!inside) continue;
    const bullet = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/u.exec(trimmed);
    if (bullet?.[1]) items.push(bullet[1].trim().slice(0, 500));
  }
  return items.slice(0, 50);
}

function statusError(status: number) {
  if (status === 401) {
    return new PortError(
      "connector.unauthorized",
      "Granola needs signing in again."
    );
  }
  if (status === 403) {
    return new PortError(
      "connector.forbidden",
      "That sign-in does not reach this."
    );
  }
  return new PortError(
    "connector.status",
    `Granola answered ${String(status)}.`,
    {
      retryable: status === 429 || status >= 500,
    }
  );
}

type RpcMessage = z.infer<typeof rpcSchema>;

/** One JSON-RPC answer from a JSON body or the first `data:` event that carries one. */
function messageOf(contentType: string, text: string): RpcMessage | undefined {
  const bodies = contentType.includes("text/event-stream")
    ? text.split(/\r?\n\r?\n/u).map((block) =>
        block
          .split(/\r?\n/u)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n")
      )
    : [text];
  for (const body of bodies) {
    if (body === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      continue;
    }
    const parsed = rpcSchema.safeParse(value);
    if (
      parsed.success &&
      (parsed.data.result !== undefined || parsed.data.error !== undefined)
    ) {
      return parsed.data;
    }
  }
  return undefined;
}

/** What a tool is called with: one meeting's id, or nothing. */
interface ToolArguments {
  readonly meeting_ids?: readonly string[];
}

type RpcCall =
  | {
      readonly method: "initialize";
      readonly params: {
        readonly protocolVersion: string;
        readonly capabilities: Readonly<Record<string, never>>;
        readonly clientInfo: {
          readonly name: string;
          readonly version: string;
        };
      };
    }
  | {
      readonly method: "tools/call";
      readonly params: {
        readonly name: (typeof readTools)[number];
        readonly arguments: ToolArguments;
      };
    };

type RpcBody =
  | (RpcCall & { readonly jsonrpc: "2.0"; readonly id: number })
  | { readonly jsonrpc: "2.0"; readonly method: "notifications/initialized" };

function noteOf(meeting: z.infer<typeof meetingSchema>): MeetingNote {
  return {
    id: meeting.id,
    title: meeting.title ?? "Untitled meeting",
    startedAt: meeting.date ?? undefined,
    attendees: (meeting.attendees ?? []).flatMap((attendee) => {
      const { name } = attendee;
      // A name, never an address: anything with an @ is left out.
      return name && !name.includes("@") ? [name] : [];
    }),
    url: meeting.url ?? undefined,
  };
}

export function createGranolaMcpPort(deps: AdapterDeps): MeetingNotesPort {
  const limiter = new RateWindow(pace, deps.now);

  async function post(
    access: ConnectorAccess,
    session: string | undefined,
    body: RpcBody,
    ctl: Ctl
  ) {
    await limiter.take(access.accessToken, ctl.signal);
    const headers = new Headers({
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: `Bearer ${access.accessToken}`,
      "mcp-protocol-version": protocolVersion,
    });
    if (session !== undefined) headers.set("mcp-session-id", session);
    const response = await deps
      .fetch(granolaMcpEndpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "connector.unreachable",
          "Granola did not answer.",
          {
            cause,
            retryable: true,
          }
        );
      });
    if (!response.ok) {
      await response.body?.cancel();
      throw statusError(response.status);
    }
    return response;
  }

  async function rpc(
    access: ConnectorAccess,
    session: string | undefined,
    id: number,
    call: RpcCall,
    ctl: Ctl
  ) {
    const response = await post(
      access,
      session,
      { jsonrpc: "2.0", id, ...call },
      ctl
    );
    const message = messageOf(
      response.headers.get("content-type") ?? "",
      await response.text()
    );
    if (message === undefined) {
      throw new PortError(
        "connector.unreadable",
        "Granola's answer did not parse."
      );
    }
    if (message.error) {
      const slow = message.error.code === -32_429;
      throw new PortError(
        "connector.status",
        slow ? "Granola asked us to slow down." : "Granola refused that call.",
        { retryable: slow }
      );
    }
    return {
      result: message.result,
      session: response.headers.get("mcp-session-id"),
    };
  }

  /** The tool's meetings, from its structured content or, failing that, its one JSON text block. */
  function meetingsOf(result: NonNullable<RpcMessage["result"]>) {
    const structured = meetingsSchema.safeParse(result.structuredContent);
    if (structured.success) return structured.data.meetings;
    const text = result.content?.find((part) => part.type === "text")?.text;
    if (text !== undefined) {
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        value = undefined;
      }
      const fromText = meetingsSchema.safeParse(value);
      if (fromText.success) return fromText.data.meetings;
    }
    throw new PortError(
      "connector.unreadable",
      "Granola's answer did not parse."
    );
  }

  async function callTool(
    access: ConnectorAccess,
    tool: (typeof readTools)[number],
    args: ToolArguments,
    ctl: Ctl
  ) {
    const opened = await rpc(
      access,
      undefined,
      1,
      {
        method: "initialize",
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: "meeting-notes", version: "1" },
        },
      },
      ctl
    );
    const session = opened.session ?? undefined;
    const ready = await post(
      access,
      session,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      ctl
    );
    await ready.body?.cancel();
    const called = await rpc(
      access,
      session,
      2,
      { method: "tools/call", params: { name: tool, arguments: args } },
      ctl
    );
    if (called.result === undefined || called.result.isError === true) {
      throw new PortError("connector.status", "Granola refused that call.");
    }
    return meetingsOf(called.result);
  }

  return {
    async list(request, ctl) {
      const meetings = await callTool(request.access, "list_meetings", {}, ctl);
      const since = Date.parse(request.since);
      return meetings
        .filter((meeting) => {
          const at = Date.parse(meeting.date ?? "");
          return Number.isNaN(since) || Number.isNaN(at) || at >= since;
        })
        .slice(0, Math.min(Math.max(request.maxResults, 1), 100))
        .map(noteOf);
    },
    async read(request, ctl) {
      if (!idPattern.test(request.noteId)) {
        throw new PortError("connector.not_found", "No note by that id.");
      }
      const meetings = await callTool(
        request.access,
        "get_meetings",
        { meeting_ids: [request.noteId] },
        ctl
      );
      const meeting = meetings.find(
        (candidate) => candidate.id === request.noteId
      );
      if (meeting === undefined) {
        throw new PortError("connector.not_found", "No note by that id.");
      }
      const summary = (meeting.summary ?? "").slice(0, 20_000);
      return {
        note: noteOf(meeting),
        summary,
        actionItems: actionItemsOf(summary),
      };
    },
  };
}
