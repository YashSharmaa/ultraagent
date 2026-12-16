/**
 * A real HTTP server that answers like Meta's Cloud API, and refuses what the real one
 * refuses: an adapter that sends a fourth button or a 21-character title finds out here.
 * The payload shapes and limits come from Meta's documentation, read on 2026-11-04.
 * It has never been compared with the live API, because no live call has been made.
 *
 * Webhooks are signed here with its own HMAC and not the adapter's, so a test of a forged
 * signature cannot pass by the adapter agreeing with itself.
 */
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { z } from "zod";
import { jsonObjectSchema } from "@core/control-plane/types";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import type { InboundWebhook } from "@core/ports/channel";

export const fakeCloudEnv = {
  WHATSAPP_ACCESS_TOKEN: "test-access-token",
  WHATSAPP_APP_SECRET: "test-app-secret",
  WHATSAPP_PHONE_NUMBER_ID: "106540352242922",
  WHATSAPP_VERIFY_TOKEN: "test-verify-token",
};

/** One of those by name, for an environment reader. */
export function fakeCloudEnvValue(name: string) {
  return new Map(Object.entries(fakeCloudEnv)).get(name);
}

const apiPrefix = "/v26.0";
const downloadPath = "/whatsapp_business/attachments/";

interface MetaError {
  readonly status: number;
  readonly code: number;
}

const notValid: MetaError = { status: 400, code: 131_009 };

interface FakeCall {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  /** The bearer token that went with it, if any. */
  readonly token: string | undefined;
}

interface FakeMedia {
  readonly id: string;
  readonly mediaType: string;
  readonly name: string | undefined;
  readonly bytes: Uint8Array;
  readonly declaredType: string | undefined;
}

export interface FakeCloudApi {
  /** Answers whatever host the adapter named, and notes which host that was. */
  readonly fetch: typeof fetch;
  readonly calls: FakeCall[];
  /** Everything that would have reached a phone. */
  readonly sent: JsonObject[];
  /** Mark-as-read and typing requests. */
  readonly marks: JsonObject[];
  readonly uploads: FakeMedia[];
  /** The next call to the messages endpoint gets this instead. */
  failNext(error: MetaError): void;
  /** From now on a free-form message to this person gets Meta's own refusal. */
  closeWindowOf(recipient: string): void;
  storage: JsonObject | undefined;
  /** What a media lookup says, for a test of what we do with a hostile answer. */
  mediaLinkOverride: string | undefined;
  /** Something a person sent us, for the media API to hand back. */
  holdMedia(id: string, mediaType: string, bytes: Uint8Array): void;
  close(): Promise<void>;
}

const nonEmpty = (value: JsonValue | undefined, max: number) =>
  z.string().min(1).max(max).safeParse(value).success;

const objectOf = (value: JsonValue | undefined) => {
  const parsed = jsonObjectSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

const listOf = (value: JsonValue | undefined) => {
  const parsed = z.array(z.json()).safeParse(value);
  return parsed.success ? parsed.data : [];
};

const stringOf = (value: JsonValue | undefined) => {
  const parsed = z.string().safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

/** Meta's documented limits for each interactive form. */
function interactiveIsValid(interactive: JsonObject | undefined) {
  if (!interactive) return false;
  const action = objectOf(interactive.action);
  const body = stringOf(objectOf(interactive.body)?.text);
  switch (interactive.type) {
    case "button": {
      const buttons = listOf(action?.buttons).map(
        (button) => objectOf(objectOf(button)?.reply) ?? {}
      );
      return (
        nonEmpty(body, 1024) &&
        buttons.length >= 1 &&
        buttons.length <= 3 &&
        new Set(buttons.map((button) => button.title)).size ===
          buttons.length &&
        buttons.every(
          (button) => nonEmpty(button.id, 256) && nonEmpty(button.title, 20)
        )
      );
    }
    case "list": {
      const sections = listOf(action?.sections).map(
        (section) => objectOf(section) ?? {}
      );
      const rows = sections.flatMap((section) =>
        listOf(section.rows).map((row) => objectOf(row) ?? {})
      );
      return (
        nonEmpty(body, 4096) &&
        nonEmpty(action?.button, 20) &&
        sections.length >= 1 &&
        sections.length <= 10 &&
        sections.every((section) => nonEmpty(section.title, 24)) &&
        rows.length >= 1 &&
        rows.length <= 10 &&
        rows.every(
          (row) =>
            nonEmpty(row.id, 200) &&
            nonEmpty(row.title, 24) &&
            (row.description === undefined || nonEmpty(row.description, 72))
        )
      );
    }
    case "cta_url": {
      const parameters = objectOf(action?.parameters);
      return (
        nonEmpty(body, 1024) &&
        action?.name === "cta_url" &&
        nonEmpty(parameters?.display_text, 20) &&
        URL.canParse(stringOf(parameters?.url) ?? "")
      );
    }
    case "request_contact_info":
      return nonEmpty(body, 1024) && action?.name === "request_contact_info";
    default:
      return false;
  }
}

const mediaTypes = new Set(["image", "video", "audio", "document", "sticker"]);

function messageProblem(
  body: JsonObject,
  uploads: readonly FakeMedia[]
): MetaError | undefined {
  const type = stringOf(body.type);
  if (body.messaging_product !== "whatsapp" || !type) {
    return { status: 400, code: 100 };
  }
  // Meta lets a number win when both are set. That would quietly change who a thread
  // belongs to, so a request here that sets both is one the adapter should not make.
  if ((body.to === undefined) === (body.recipient === undefined)) {
    return notValid;
  }
  if (
    body.recipient !== undefined &&
    !/^[A-Z]{2}\.(?:ENT\.)?[A-Za-z0-9]{1,128}$/u.test(
      stringOf(body.recipient) ?? ""
    )
  ) {
    return notValid;
  }
  if (
    body.to !== undefined &&
    !/^\+[1-9]\d{6,14}$/u.test(stringOf(body.to) ?? "")
  ) {
    return notValid;
  }
  const content = objectOf(body[type]);
  if (!content) return notValid;
  if (type === "text") {
    return nonEmpty(content.body, 4096) ? undefined : notValid;
  }
  if (type === "reaction") {
    return nonEmpty(content.message_id, 512) &&
      z.string().safeParse(content.emoji).success
      ? undefined
      : notValid;
  }
  if (type === "interactive") {
    return interactiveIsValid(content) ? undefined : notValid;
  }
  if (type === "template") {
    return nonEmpty(content.name, 512) &&
      nonEmpty(objectOf(content.language)?.code, 16)
      ? undefined
      : { status: 404, code: 132_001 };
  }
  if (mediaTypes.has(type)) {
    const uploaded = uploads.find((media) => media.id === content.id);
    if (!uploaded) return notValid;
    if (content.voice === true && uploaded.mediaType !== "audio/ogg") {
      return { status: 400, code: 131_053 };
    }
    return undefined;
  }
  return { status: 400, code: 131_051 };
}

const uploadLimits: ReadonlyMap<string, number> = new Map([
  ["image", 5 * 1024 * 1024],
  ["video", 16 * 1024 * 1024],
  ["audio", 16 * 1024 * 1024],
  ["application", 100 * 1024 * 1024],
  ["text", 100 * 1024 * 1024],
]);

function readBody(request: IncomingMessage) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    request.on("error", reject);
  });
}

function reply(response: ServerResponse, status: number, body: JsonValue) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function refuse(response: ServerResponse, { status, code }: MetaError) {
  reply(response, status, {
    error: {
      // Meta's words can quote what was sent, so an adapter must not repeat them.
      message: `(#${String(code)}) words that must not reach a log`,
      type: "OAuthException",
      code,
      error_data: { messaging_product: "whatsapp", details: "details" },
      fbtrace_id: "fake-trace",
    },
  });
}

export async function startFakeWhatsappCloud(
  options: { readonly token?: string; readonly numberId?: string } = {}
): Promise<FakeCloudApi> {
  const token = options.token ?? fakeCloudEnv.WHATSAPP_ACCESS_TOKEN;
  const numberId = options.numberId ?? fakeCloudEnv.WHATSAPP_PHONE_NUMBER_ID;
  const calls: FakeCall[] = [];
  const sent: JsonObject[] = [];
  const marks: JsonObject[] = [];
  const uploads: FakeMedia[] = [];
  const held = new Map<string, FakeMedia>();
  const closedWindows = new Set<string>();
  const failures: MetaError[] = [];
  let nextId = 0;
  const wamid = () => {
    nextId += 1;
    return `wamid.OUT${String(nextId)}`;
  };

  async function onMessages(
    request: IncomingMessage,
    response: ServerResponse
  ) {
    const body = jsonObjectSchema.parse(
      JSON.parse((await readBody(request)).toString("utf8"))
    );
    const failure = failures.shift();
    if (failure) {
      refuse(response, failure);
      return;
    }
    if (body.status === "read") {
      if (
        body.messaging_product !== "whatsapp" ||
        !nonEmpty(body.message_id, 512)
      ) {
        refuse(response, notValid);
        return;
      }
      marks.push(body);
      reply(response, 200, { success: true });
      return;
    }
    const problem = messageProblem(body, uploads);
    if (problem) {
      refuse(response, problem);
      return;
    }
    const recipient = stringOf(body.recipient) ?? stringOf(body.to) ?? "";
    if (body.type !== "template" && closedWindows.has(recipient)) {
      refuse(response, { status: 400, code: 131_047 });
      return;
    }
    sent.push(body);
    reply(response, 200, {
      messaging_product: "whatsapp",
      contacts: [
        body.recipient === undefined
          ? { input: recipient, wa_id: recipient.replace("+", "") }
          : { input: recipient, user_id: recipient },
      ],
      messages: [{ id: wamid() }],
    });
  }

  async function onUpload(request: IncomingMessage, response: ServerResponse) {
    const raw = await readBody(request);
    const form = await new Request("http://fake/", {
      method: "POST",
      headers: { "content-type": request.headers["content-type"] ?? "" },
      body: Uint8Array.from(raw),
    }).formData();
    const file = form.get("file");
    if (
      form.get("messaging_product") !== "whatsapp" ||
      !(file instanceof File)
    ) {
      refuse(response, { status: 400, code: 100 });
      return;
    }
    const family = file.type.split("/")[0] ?? "";
    const limit = uploadLimits.get(family);
    if (limit === undefined || file.size > limit) {
      refuse(response, { status: 400, code: 131_053 });
      return;
    }
    const media: FakeMedia = {
      id: `media-${String(uploads.length + 1)}`,
      mediaType: file.type,
      name: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
      declaredType: z.string().safeParse(form.get("type")).data,
    };
    uploads.push(media);
    reply(response, 200, { id: media.id });
  }

  const api: FakeCloudApi = {
    calls,
    sent,
    marks,
    uploads,
    storage: undefined,
    mediaLinkOverride: undefined,
    failNext(error) {
      failures.push(error);
    },
    closeWindowOf(recipient) {
      closedWindows.add(recipient);
    },
    holdMedia(id, mediaType, bytes) {
      held.set(id, {
        id,
        mediaType,
        bytes,
        name: undefined,
        declaredType: undefined,
      });
    },
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      calls.push({
        method: init?.method ?? "GET",
        host: url.host,
        path: url.pathname,
        token: new Headers(init?.headers).get("authorization") ?? undefined,
      });
      return fetch(`${origin}${url.pathname}${url.search}`, init);
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };

  function route(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", "http://fake");
    if (request.headers.authorization !== `Bearer ${token}`) {
      refuse(response, { status: 401, code: 190 });
      return Promise.resolve();
    }
    if (url.pathname === downloadPath) {
      const media = held.get(url.searchParams.get("mid") ?? "");
      if (!media) {
        response.writeHead(404);
        response.end();
        return Promise.resolve();
      }
      response.writeHead(200, { "content-type": media.mediaType });
      response.end(Buffer.from(media.bytes));
      return Promise.resolve();
    }
    if (request.method === "POST") {
      if (url.pathname === `${apiPrefix}/${numberId}/messages`) {
        return onMessages(request, response);
      }
      if (url.pathname === `${apiPrefix}/${numberId}/media`) {
        return onUpload(request, response);
      }
    }
    if (request.method === "GET") {
      if (url.pathname === `${apiPrefix}/${numberId}/settings`) {
        reply(
          response,
          200,
          api.storage ? { storage_configuration: api.storage } : {}
        );
        return Promise.resolve();
      }
      const media = held.get(url.pathname.slice(apiPrefix.length + 1));
      if (media && url.searchParams.get("phone_number_id") === numberId) {
        reply(response, 200, {
          messaging_product: "whatsapp",
          url:
            api.mediaLinkOverride ??
            `https://lookaside.fbsbx.com${downloadPath}?mid=${media.id}`,
          mime_type: media.mediaType,
          sha256: "fake",
          file_size: String(media.bytes.byteLength),
          id: media.id,
        });
        return Promise.resolve();
      }
    }
    refuse(response, { status: 404, code: 100 });
    return Promise.resolve();
  }

  const server: Server = createServer((request, response) => {
    void route(request, response);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || !(address instanceof Object)) {
    throw new Error("The fake Cloud API has no port.");
  }
  const origin = `http://127.0.0.1:${String(address.port)}`;
  return api;
}

// Webhooks ------------------------------------------------------------------------

/** What Meta would send for the `messages` field, with a real envelope around it. */
export function cloudEnvelope(
  value: JsonObject,
  field = "messages",
  numberId = fakeCloudEnv.WHATSAPP_PHONE_NUMBER_ID
): JsonObject {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "102290129340398",
        changes: [
          {
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15550783881",
                phone_number_id: numberId,
              },
              ...value,
            },
            field,
          },
        ],
      },
    ],
  };
}

/** One message from a person, as Meta writes it: what it cannot share, it leaves out. */
export function cloudMessage(
  message: JsonObject,
  options: { readonly numberId?: string } = {}
) {
  const contact: JsonObject = { profile: { name: "A Person" } };
  if (message.from !== undefined) contact.wa_id = message.from;
  if (message.from_user_id !== undefined) {
    contact.user_id = message.from_user_id;
  }
  return cloudEnvelope(
    { contacts: [contact], messages: [message] },
    "messages",
    options.numberId
  );
}

/** A signature computed here and not by the adapter. */
export function signCloudBody(secret: string, body: Uint8Array) {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export function signedCloudWebhook(
  payload: JsonValue,
  options: { readonly secret?: string } = {}
): InboundWebhook {
  const body = new TextEncoder().encode(JSON.stringify(payload));
  return {
    method: "POST",
    url: "https://agent.example/webhooks/whatsapp",
    headers: {
      "x-hub-signature-256": signCloudBody(
        options.secret ?? fakeCloudEnv.WHATSAPP_APP_SECRET,
        body
      ),
    },
    body,
  };
}
