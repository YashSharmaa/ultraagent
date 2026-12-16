/**
 * ONDC answers asynchronously (Beckn): a request to a seller app (BPP) or the gateway is only
 * acknowledged, and the answer arrives later as a signed `on_<action>` call to our own callback
 * address (decision GRQ11). This inbox is that address's other half: the composition root is to
 * mount `receive` on the callback route (request GR-4, not built yet) and own one instance per process.
 *
 * - Only an answer we are waiting for is kept: an unknown transaction, message or action is NACKed
 *   and dropped, so nobody can fill memory with unsolicited calls.
 * - Every answer's signature is checked against the key ONDC's registry holds for the signer, and
 *   the signer must be the seller app the context names. A bad one is NACKed and never read.
 * - `collect` waits for the window and returns what came: every seller's catalogue for a search,
 *   the first answer for anything else.
 */
import { z } from "zod";
import { publicKeyOf, parseAuthorization, verifies } from "./signing";
import type { KeyObject } from "node:crypto";

const contextSchema = z.looseObject({
  context: z.looseObject({
    action: z.string(),
    transaction_id: z.string(),
    message_id: z.string(),
    bpp_id: z.string().optional(),
    bpp_uri: z.string().optional(),
  }),
});

export type CallbackBody = z.infer<typeof contextSchema>;

/** The registry's signing key for a subscriber and key id, or null. */
export type KeyLookup = (
  subscriberId: string,
  uniqueKeyId: string
) => Promise<string | null>;

interface Waiting {
  readonly items: CallbackBody[];
  wake?: (() => void) | undefined;
  readonly until: number;
}

const ack = { message: { ack: { status: "ACK" } } } as const;
const nack = (code: string) => ({
  message: { ack: { status: "NACK" } },
  error: { type: "CONTEXT-ERROR", code },
});

const keyOf = (transactionId: string, messageId: string, action: string) =>
  `${transactionId}|${messageId}|${action}`;

export class OndcInbox {
  readonly #waiting = new Map<string, Waiting>();
  readonly #keys = new Map<string, { key: KeyObject; until: number }>();
  readonly #lookup: KeyLookup;
  readonly #now: () => number;

  constructor(options: {
    readonly lookup: KeyLookup;
    readonly now: () => number;
  }) {
    this.#lookup = options.lookup;
    this.#now = options.now;
  }

  /** Before a request goes: answers to it may now be kept, until `windowMs` past now. */
  expect(
    transactionId: string,
    messageId: string,
    action: string,
    windowMs: number
  ) {
    this.#waiting.set(keyOf(transactionId, messageId, action), {
      items: [],
      until: this.#now() + windowMs + 30_000,
    });
  }

  async #keyFor(subscriberId: string, uniqueKeyId: string) {
    const cached = this.#keys.get(`${subscriberId}|${uniqueKeyId}`);
    if (cached && cached.until > this.#now()) return cached.key;
    const base64 = await this.#lookup(subscriberId, uniqueKeyId);
    if (!base64) return null;
    try {
      const key = publicKeyOf(base64);
      this.#keys.set(`${subscriberId}|${uniqueKeyId}`, {
        key,
        until: this.#now() + 60 * 60_000,
      });
      return key;
    } catch {
      return null;
    }
  }

  /** One callback as it arrived: its raw body and its Authorization header. The route answers with the result. */
  async receive(
    raw: string,
    authorization: string | null
  ): Promise<{ readonly status: number; readonly body: unknown }> {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return { status: 400, body: nack("10000") };
    }
    const parsed = contextSchema.safeParse(json);
    if (!parsed.success) return { status: 400, body: nack("10000") };
    const { context } = parsed.data;
    const waiting = this.#waiting.get(
      keyOf(context.transaction_id, context.message_id, context.action)
    );
    if (!waiting || waiting.until < this.#now())
      return { status: 400, body: nack("20000") };
    const header = authorization ? parseAuthorization(authorization) : null;
    if (!header || header.subscriberId !== context.bpp_id)
      return { status: 401, body: nack("10001") };
    const key = await this.#keyFor(header.subscriberId, header.uniqueKeyId);
    if (!key || !verifies(header, raw, key, Math.floor(this.#now() / 1000)))
      return { status: 401, body: nack("10001") };
    waiting.items.push(parsed.data);
    waiting.wake?.();
    return { status: 200, body: ack };
  }

  /**
   * What came for this request: every answer inside the window, or the first one when `first`.
   * Stops early when the caller's signal aborts. The wait is forgotten afterwards.
   */
  async collect(
    transactionId: string,
    messageId: string,
    action: string,
    options: {
      readonly windowMs: number;
      readonly first: boolean;
      readonly signal: AbortSignal;
    }
  ): Promise<readonly CallbackBody[]> {
    const key = keyOf(transactionId, messageId, action);
    const waiting = this.#waiting.get(key);
    if (!waiting) return [];
    try {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          options.signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, options.windowMs);
        options.signal.addEventListener("abort", done, { once: true });
        if (options.first) {
          if (waiting.items.length > 0) done();
          else waiting.wake = done;
        }
      });
      return [...waiting.items];
    } finally {
      this.#waiting.delete(key);
    }
  }
}
