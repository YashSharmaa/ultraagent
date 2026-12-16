/**
 * What the payment processor fakes share: a fetch that routes to a handler, records every request,
 * and can drop an answer after the work is done (the lost-response case idempotency exists for).
 * Each fake follows its processor's documented API and idempotency rules, and counts the money it
 * actually moved, so a test can show a retry never moved it twice.
 */
import { z } from "zod";

export interface FakeRequest {
  readonly method: string;
  readonly url: URL;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type Handler = (request: FakeRequest) => Response | Promise<Response>;

/** A processor's answer body, as its API reference shows it. */
type FakeField =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly FakeField[]
  | FakeBody;
export interface FakeBody {
  readonly [field: string]: FakeField;
}

export function json(status: number, body: FakeBody) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A JSON request body, read loosely: each fake parses the fields its route takes. */
const jsonBody = z.record(z.string(), z.json()).catch({});

/** A field a fake reads as text or as a number, whatever JSON type the client sent it as. */
export const textField = z
  .union([z.string(), z.number(), z.boolean()])
  .transform(String)
  .catch("");
export const numberField = z.coerce.number().catch(0);

export function readJson(body: string) {
  try {
    return jsonBody.parse(JSON.parse(body));
  } catch {
    return {};
  }
}

export class FakeWire {
  readonly requests: FakeRequest[] = [];
  /** The next this-many answers are lost after the processor has done the work. */
  dropAnswers = 0;
  readonly #handler: Handler;

  constructor(handler: Handler) {
    this.#handler = handler;
  }

  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const request: FakeRequest = {
      method: init?.method ?? "GET",
      url,
      headers,
      body: init?.body ? await new Response(init.body).text() : "",
    };
    this.requests.push(request);
    const response = await this.#handler(request);
    if (this.dropAnswers > 0 && request.method === "POST") {
      this.dropAnswers -= 1;
      throw new TypeError(
        "fetch failed: the connection closed before the answer arrived"
      );
    }
    return response;
  };
}

export function formOf(body: string) {
  return Object.fromEntries(new URLSearchParams(body));
}
