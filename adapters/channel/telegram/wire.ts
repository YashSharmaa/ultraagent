/**
 * The Bot API over HTTP, and the one place its token exists. Every URL has the token in
 * its path, the download link included, so a URL never leaves this file: errors here are
 * built from fixed text and a closed set of kinds, they carry no cause, and they never
 * repeat what the server said, which can quote the request.
 */
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";
import { landingOfThrow } from "@core/ports/channel";
import type { SendLanding } from "@core/ports/channel";
import { PortError } from "@core/ports/common";

const apiOrigin = "https://api.telegram.org";

/** The shape BotFather hands out. Anything else could not be put in a URL safely. */
const tokenPattern = /^\d{1,20}:[\w-]{1,128}$/u;

const failureText = {
  aborted: "The Telegram call was stopped before it finished.",
  bad_request: "Telegram refused this request.",
  conflict: "Another process is reading this bot's updates.",
  forbidden: "Telegram says this person cannot be messaged by the bot.",
  malformed: "Telegram answered with something unreadable.",
  rate_limited: "Telegram asked to slow down.",
  server: "Telegram had a server error.",
  token_invalid: "The bot token is missing or malformed.",
  too_large: "This file is too large for Telegram.",
  unauthorized: "Telegram refused the bot token.",
  unreachable: "Telegram could not be reached.",
} as const;

export type BotApiFailureKind = keyof typeof failureText;

/** What Telegram's words meant, in a closed set, so the words themselves can be dropped. */
export type BotApiRefusal =
  | "not_modified"
  | "cannot_edit"
  | "cannot_delete"
  | "message_missing"
  | "reaction_invalid"
  | "file_too_big"
  | "file_missing"
  | "photo_invalid"
  | "button_invalid"
  /** A message effect it does not have, or will not put here (BD8). */
  | "effect_invalid"
  /** A topic that is gone, or a chat with topics off (BD5). */
  | "thread_missing"
  | "other";

function refusalOf(description: string | undefined): BotApiRefusal {
  const text = description?.toLowerCase() ?? "";
  const matches = (...phrases: readonly string[]) =>
    phrases.some((phrase) => text.includes(phrase));
  if (matches("message is not modified")) return "not_modified";
  if (matches("message can't be edited")) return "cannot_edit";
  if (matches("message can't be deleted")) return "cannot_delete";
  if (matches("message to edit not found", "message to delete not found")) {
    return "message_missing";
  }
  if (matches("message to react not found", "message_id_invalid")) {
    return "message_missing";
  }
  if (matches("reaction_invalid", "reactions_too_many")) {
    return "reaction_invalid";
  }
  if (matches("effect_id_invalid", "message effect")) return "effect_invalid";
  if (
    matches(
      "message thread not found",
      "topic_closed",
      "topic_deleted",
      "topic not found",
      "chat is not a forum",
      "topics are disabled",
      "forum topics"
    )
  ) {
    return "thread_missing";
  }
  if (matches("file is too big")) return "file_too_big";
  if (matches("wrong file_id", "file_id_invalid", "invalid file id")) {
    return "file_missing";
  }
  if (matches("photo_invalid", "photo_save_file_invalid", "image_process")) {
    return "photo_invalid";
  }
  if (
    matches(
      "button_url_invalid",
      "wrong http url",
      "unsupported url",
      // A Mini App button where Telegram allows none: a group, a business chat, plain http.
      "button_type_invalid",
      "web app buttons",
      "webapp_url_invalid",
      "web_app"
    )
  ) {
    return "button_invalid";
  }
  return "other";
}

/**
 * Whether a failure of this kind may have landed (RW1). Telegram answered a refusal or a flood wait
 * itself, so that message never went. A server error, an answer nobody could read, or a call we
 * stopped may each have come after Telegram took it. A failure to reach it at all is read from the
 * cause where it is caught (`landingOfThrow`), and is `unknown` until that says otherwise.
 */
function landingOfKind(kind: BotApiFailureKind): SendLanding {
  switch (kind) {
    case "bad_request":
    case "conflict":
    case "forbidden":
    case "rate_limited":
    case "token_invalid":
    case "too_large":
    case "unauthorized":
      return "not_sent";
    default:
      return "unknown";
  }
}

export class BotApiError extends PortError {
  readonly kind: BotApiFailureKind;
  readonly refusal: BotApiRefusal;
  readonly retryAfterMs: number | undefined;
  /** Whether the message this was may have reached the person (RW1). */
  readonly landing: SendLanding;

  constructor(
    kind: BotApiFailureKind,
    details: {
      readonly refusal?: BotApiRefusal;
      readonly retryAfterMs?: number;
      readonly landing?: SendLanding;
    } = {}
  ) {
    super(`telegram.${kind}`, failureText[kind], {
      retryable: kind === "server" || kind === "unreachable",
    });
    this.name = "BotApiError";
    this.kind = kind;
    this.refusal = details.refusal ?? "other";
    this.retryAfterMs = details.retryAfterMs;
    this.landing = details.landing ?? landingOfKind(kind);
  }
}

const envelopeSchema = z.looseObject({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error_code: z.number().optional(),
  description: z.string().optional(),
  parameters: z.looseObject({ retry_after: z.number().optional() }).optional(),
});

function failureFromStatus(
  status: number,
  description: string | undefined,
  retryAfterSeconds: number | undefined
) {
  switch (status) {
    case 400:
      return new BotApiError("bad_request", {
        refusal: refusalOf(description),
      });
    case 401:
    case 404:
      return new BotApiError("unauthorized");
    case 403:
      return new BotApiError("forbidden");
    case 409:
      return new BotApiError("conflict");
    case 413:
      return new BotApiError("too_large");
    case 429:
      return new BotApiError("rate_limited", {
        retryAfterMs: Math.max(1, retryAfterSeconds ?? 1) * 1000,
      });
    default:
      return new BotApiError(status >= 500 ? "server" : "malformed");
  }
}

async function bodyText(response: Response, signal: AbortSignal) {
  try {
    return await response.text();
  } catch {
    throw new BotApiError(signal.aborted ? "aborted" : "unreachable");
  }
}

async function readResult<T>(
  response: Response,
  schema: z.ZodType<T>,
  signal: AbortSignal
): Promise<T> {
  const text = await bodyText(response, signal);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw failureFromStatus(
      response.ok ? 0 : response.status,
      undefined,
      undefined
    );
  }
  const envelope = envelopeSchema.safeParse(json);
  if (!envelope.success) throw new BotApiError("malformed");
  const { ok, result, error_code, description, parameters } = envelope.data;
  if (!ok) {
    throw failureFromStatus(
      error_code ?? response.status,
      description,
      parameters?.retry_after
    );
  }
  const parsed = schema.safeParse(result);
  if (!parsed.success) throw new BotApiError("malformed");
  return parsed.data;
}

interface BotApiFile {
  readonly field: string;
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

/** An undefined value is left off the wire. */
export type BotApiParams = Readonly<Record<string, JsonValue | undefined>>;

export interface BotApi {
  call<T>(
    method: string,
    params: BotApiParams,
    schema: z.ZodType<T>,
    signal: AbortSignal
  ): Promise<T>;
  /** One file, or several for an album, each under its own field. */
  upload<T>(
    method: string,
    params: BotApiParams,
    file: BotApiFile | readonly BotApiFile[],
    schema: z.ZodType<T>,
    signal: AbortSignal
  ): Promise<T>;
  /** The bytes behind a path from `getFile`. The link itself never comes back out. */
  download(
    filePath: string,
    maxBytes: number,
    signal: AbortSignal
  ): Promise<Uint8Array>;
}

function formValue(value: JsonValue) {
  const text = z.string().safeParse(value);
  return text.success ? text.data : JSON.stringify(value);
}

/**
 * The form as multipart bytes, and the type that names its boundary. Node 24's fetch (undici 7)
 * writes a form body from a task of its own, and when a stop or a time limit closes the request
 * first, that task writes into the closed stream and throws where no caller can catch it, which
 * ends the process. Bytes are written in one piece before the request starts, so a stopped call
 * just fails. The same as the voice adapter's (decision CI3), because adapters share no code. The
 * body is read before the type: a built server's host puts its own `Response` on `globalThis`
 * (Nitro's, since Eve 1.0.0-rc.3), whose headers name the boundary only once the body exists, and
 * a form sent with no boundary is one the vendor cannot read (decision HX13).
 */
async function formBytes(form: FormData) {
  const encoded = new Response(form);
  const bytes = new Uint8Array(await encoded.arrayBuffer());
  return { contentType: encoded.headers.get("content-type") ?? "", bytes };
}

async function collect(
  response: Response,
  maxBytes: number,
  signal: AbortSignal
) {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of response.body ?? []) {
      total += chunk.byteLength;
      if (total > maxBytes) throw new BotApiError("too_large");
      chunks.push(chunk);
    }
  } catch (cause) {
    if (cause instanceof BotApiError) throw cause;
    throw new BotApiError(signal.aborted ? "aborted" : "unreachable");
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * A limit spent before a call starts, such as one that ran out while the send waited for its chat's
 * lane behind a slow one, writes nothing: the fetch would fail at once, and read as a try that may
 * have landed. It never went, so it may go again (RW1, decision OWN42).
 */
function refuseSpent(signal: AbortSignal) {
  if (signal.aborted) {
    throw new BotApiError("aborted", { landing: "not_sent" });
  }
}

export function createBotApi(input: {
  readonly token: string | undefined;
  readonly fetch: typeof fetch;
}): BotApi {
  const { token, fetch: send } = input;

  function url(prefix: "" | "file/", path: string) {
    if (!token || !tokenPattern.test(token)) {
      throw new BotApiError("token_invalid");
    }
    return `${apiOrigin}/${prefix}bot${token}/${path}`;
  }

  async function request(
    target: string,
    init: RequestInit,
    signal: AbortSignal
  ) {
    refuseSpent(signal);
    try {
      // A redirect would carry the token somewhere it was never meant to go.
      return await send(target, { ...init, signal, redirect: "error" });
    } catch (cause) {
      // What was caught can quote the URL, so it goes no further than this line: only whether the
      // request was ever written is read off it (RW1).
      const landing = landingOfThrow(cause);
      throw new BotApiError(signal.aborted ? "aborted" : "unreachable", {
        landing,
      });
    }
  }

  return {
    async call(method, params, schema, signal) {
      const response = await request(
        url("", method),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(params),
        },
        signal
      );
      return readResult(response, schema, signal);
    },

    async upload(method, params, file, schema, signal) {
      const form = new FormData();
      for (const [name, value] of Object.entries(params)) {
        if (value !== undefined) form.append(name, formValue(value));
      }
      const files: readonly BotApiFile[] = "field" in file ? [file] : file;
      for (const one of files) {
        form.append(
          one.field,
          new Blob([one.bytes.slice()], { type: one.mediaType }),
          one.name
        );
      }
      const upload = await formBytes(form);
      const response = await request(
        url("", method),
        {
          method: "POST",
          headers: { "content-type": upload.contentType },
          body: upload.bytes,
        },
        signal
      );
      return readResult(response, schema, signal);
    },

    async download(filePath, maxBytes, signal) {
      if (!/^[\w./-]+$/u.test(filePath) || filePath.includes("..")) {
        throw new BotApiError("malformed");
      }
      const response = await request(
        url("file/", filePath),
        { method: "GET" },
        signal
      );
      if (!response.ok) {
        // A body would say nothing we can use, and this link can expire.
        await response.body?.cancel().catch(() => undefined);
        throw response.status === 404
          ? new BotApiError("bad_request", { refusal: "file_missing" })
          : failureFromStatus(response.status, undefined, undefined);
      }
      return collect(response, maxBytes, signal);
    },
  };
}
