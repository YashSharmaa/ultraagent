/**
 * The answer golden's record (plan A, step M0): one JSON object
 * per case, of what the real job answer path put on the wire and in the transcript. Text bytes go
 * as they were sent, with no trimming or Unicode normalising; only identifiers a run mints are
 * replaced, each by a placeholder numbered in the order it first appears, so the record still shows
 * which id went where. Test code only.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { jsonObjectSchema, jsonValueSchema } from "@core/control-plane/types";
import type { JsonValue } from "@core/control-plane/types";

/** A file a form carried, as the golden keeps it: its name, type, size and digest. */
interface WireFile {
  readonly field: string;
  readonly name: string;
  readonly type: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** One call our adapters made to a fake vendor, as it was sent. */
export interface WireCall {
  readonly to: "telegram" | "linq";
  readonly method: string;
  readonly path: string;
  /** The JSON body, or a form's fields; null for a call with no body. */
  readonly body: JsonValue;
  /** A form's files, in the order the form holds them. */
  readonly files: readonly WireFile[];
}

const formBody = z.instanceof(FormData);
const rawBody = z.instanceof(Uint8Array);
const textBody = z.string();
const blobBody = z.instanceof(Blob);

function digestOf(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A form's fields and files, in its own order. */
async function formParts(form: FormData) {
  const fields: Record<string, string> = {};
  const files: WireFile[] = [];
  for (const [field, value] of form.entries()) {
    const words = textBody.safeParse(value);
    if (words.success) {
      fields[field] = words.data;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- One part at a time, in the form's order.
    const bytes = new Uint8Array(await new Response(value).arrayBuffer());
    files.push({
      field,
      name: z.instanceof(File).parse(value).name,
      type: z.instanceof(File).parse(value).type,
      bytes: bytes.byteLength,
      sha256: digestOf(bytes),
    });
  }
  return { body: jsonObjectSchema.parse(fields), files };
}

/** A request's body as the fake vendor would read it: JSON, a form's fields and files, or nothing. */
export async function wireBody(
  init: RequestInit | undefined
): Promise<{ readonly body: JsonValue; readonly files: readonly WireFile[] }> {
  const body = init?.body ?? undefined;
  if (body === undefined) return { body: null, files: [] };
  const words = textBody.safeParse(body);
  if (words.success) {
    return {
      body:
        words.data === ""
          ? null
          : jsonValueSchema.parse(JSON.parse(words.data)),
      files: [],
    };
  }
  const form = formBody.safeParse(body);
  if (form.success) return formParts(form.data);
  const raw = rawBody.safeParse(body);
  if (raw.success) {
    const type = new Headers(init?.headers).get("content-type") ?? "";
    if (type.startsWith("multipart/form-data")) {
      // A form the adapter wrote out itself: read back as the vendor reads it.
      return formParts(
        await new Response(raw.data, {
          headers: { "content-type": type },
        }).formData()
      );
    }
    return {
      body: { bytes: raw.data.byteLength, sha256: digestOf(raw.data) },
      files: [],
    };
  }
  const blob = blobBody.safeParse(body);
  if (blob.success) {
    // A file the iMessage adapter uploads as itself: its bytes, as the Uint8Array branch keeps them.
    const bytes = new Uint8Array(await blob.data.arrayBuffer());
    return {
      body: { bytes: bytes.byteLength, sha256: digestOf(bytes) },
      files: [],
    };
  }
  // A body the record cannot read fails its case, never a placeholder that no change would move.
  throw new Error(
    "The answer golden cannot read this request body: teach record.ts its type."
  );
}

const uuidPattern =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu;
const wholeUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** A whole value that is a uuid with its dashes taken out, as a trace id or a key is written. */
const bareUuid = /^[0-9a-f]{32}$/iu;
/** Fields that carry a Telegram message id: the Bot API's own, and our rows' and attempts'. */
const messageIdKey =
  /(?:^|_)message_ids?$|^(?:providerMessageId|laterProviderMessageIds|landedIds)$/u;
/** Fields whose whole value is a key the run mints, never words a person reads. */
const mintedKey = /^(?:idempotency_key|idempotencyKey|dedupeKey)$/u;
const digits = /^\d+$/u;
/** A made file's link token, where it sits: after `/files/` in a link (madeFileUrl). */
const fileLinkPattern = /(\/files\/)([A-Za-z0-9_-]{20,})/gu;
/** A run of key-shaped characters, inside a field that carries a minted key. */
const runPattern = /[A-Za-z0-9_-]{20,}/gu;
const hexOnly = /^[0-9a-f]+$/u;
/** The harness's own digest of a file's bytes: kept, since it is what sees a file change. */
const fileDigestKey = "sha256";
/**
 * Bot API fields a form writes as JSON text (a file's send): read through, so a message id inside
 * one is named as it would be in a JSON body, and written back as text.
 */
const jsonFieldKey =
  /^(?:reply_markup|reply_parameters|link_preview_options|media|entities|caption_entities|reaction)$/u;

/** The request's path: the one place besides an id field where the chat's own id is written. */
const pathKey = "path";

/**
 * A run's shape, kept in its placeholder so a key of another form or length still differs: hex, or
 * any other key alphabet as b64url, so which characters a random token drew never moves it.
 */
function keyFormOf(run: string) {
  const kind = hexOnly.test(run) ? "hex" : "b64url";
  return `${kind}${String(run.length)}`;
}

/** The placeholder a minted value goes by, the next one numbered where it is new. */
function placeholder(map: Map<string, string>, tag: string, value: string) {
  const known = map.get(value);
  if (known !== undefined) return known;
  const made = `<${tag}-${String(map.size + 1)}>`;
  map.set(value, made);
  return made;
}

/**
 * The run as one JSON value, its minted identifiers numbered by first appearance, and nothing a
 * person reads touched. The person's chat and their ids go by name (`<chat>`, `<root>`): a named
 * uuid wherever it is written, any other name only as a whole value, in the request's path, or as a
 * message id (`<asked>` for the message a reply answers), a number keeping its JSON type as
 * `<name:number>`. Every other uuid is `<id-n>` (a whole 32-hex value `<hex-n>`), every other
 * Telegram message id `<msg-n>`, a made file's link token (after `/files/`) and a field that holds a
 * minted key (an idempotency key) `<tok FORM-n>`, its form (hex or b64url) and length kept, so a key
 * of another form, length or count still moves the record. No key-shaped value is left for a secret
 * scanner to read as one; the files' own sha256 digests, which the harness computes from the bytes
 * sent, stay. Words, codes, slugs and file names a person reads stay byte for byte.
 */
export function recordOf(
  run: JsonValue,
  named: Readonly<Record<string, string>>
): JsonValue {
  const ids = new Map<string, string>();
  const messageIds = new Map<string, string>();
  const tokens = new Map<string, string>();
  // Longest first, so a name inside another is never replaced in part.
  const names = Object.entries(named)
    .filter(([, id]) => id !== "")
    .toSorted(([, a], [, b]) => b.length - a.length);
  const uuidNames = names.filter(([, id]) => wholeUuid.test(id));
  const nameOf = (value: string) => names.find(([, id]) => id === value)?.[0];
  const token = (key: string) =>
    placeholder(tokens, `tok ${keyFormOf(key)}`, key);
  const text = (value: string, key: string) => {
    const whole = nameOf(value);
    if (whole !== undefined) return `<${whole}>`;
    let out = value;
    for (const [name, id] of key === pathKey ? names : uuidNames) {
      out = out.replaceAll(id, `<${name}>`);
    }
    if (bareUuid.test(out)) return placeholder(ids, "hex", out.toLowerCase());
    out = out
      .replaceAll(uuidPattern, (id) => placeholder(ids, "id", id.toLowerCase()))
      .replaceAll(
        fileLinkPattern,
        (_found, prefix: string, link: string) => `${prefix}${token(link)}`
      );
    return mintedKey.test(key) ? out.replaceAll(runPattern, token) : out;
  };
  const messageId = (value: string) => {
    const whole = nameOf(value);
    return whole === undefined
      ? placeholder(messageIds, "msg", value)
      : `<${whole}>`;
  };
  const walk = (value: JsonValue, key: string): JsonValue => {
    const words = z.string().safeParse(value);
    if (words.success) {
      if (key === fileDigestKey) return words.data;
      if (jsonFieldKey.test(key)) {
        const inner = jsonText(words.data);
        if (inner !== undefined) return JSON.stringify(walk(inner, key));
      }
      // A form writes a message id as words.
      return messageIdKey.test(key) && digits.test(words.data)
        ? messageId(words.data)
        : text(words.data, key);
    }
    const number = z.number().safeParse(value);
    if (number.success) {
      const written = String(number.data);
      if (messageIdKey.test(key)) return messageId(written);
      const whole = nameOf(written);
      return whole === undefined ? number.data : `<${whole}:number>`;
    }
    const list = z.array(jsonValueSchema).safeParse(value);
    if (list.success) return list.data.map((item) => walk(item, key));
    const object = jsonObjectSchema.safeParse(value);
    if (object.success) {
      return Object.fromEntries(
        Object.entries(object.data).map(([field, inner]) => [
          field,
          walk(inner, field),
        ])
      );
    }
    return value;
  };
  return walk(run, "");
}

/** A form field's JSON text as its value, or undefined where it is not JSON. */
function jsonText(words: string): JsonValue | undefined {
  try {
    const parsed = jsonValueSchema.safeParse(JSON.parse(words));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The golden's text for a record: two-space JSON and a final newline. */
export function goldenText(record: JsonValue) {
  return `${JSON.stringify(record, null, 2)}\n`;
}
