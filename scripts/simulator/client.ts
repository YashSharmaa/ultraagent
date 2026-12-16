/**
 * The other end of the simulator: what a phone would be. It talks to the server over
 * HTTP in both directions and shares nothing else with it, so it behaves the same
 * whichever process, or module instance, ends up doing the work.
 */
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { z } from "zod";

const serverEventSchema = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  id: z.string().optional(),
  state: z.string().optional(),
  emoji: z.string().optional(),
  tone: z.string().optional(),
  conversationId: z.string().optional(),
  messageId: z.string().optional(),
});

export type ClientEvent = z.infer<typeof serverEventSchema> & {
  /** When this client received it, on its own clock. */
  readonly receivedAt: number;
};

export interface SentMessage {
  readonly eventId: string;
  readonly messageId: string;
  readonly status: number;
  readonly sentAt: number;
  readonly ackedAt: number;
}

export interface OutgoingMessage {
  readonly conversationId: string;
  readonly senderId: string;
  readonly text: string;
  readonly eventId?: string;
  readonly verifiedPhone?: string | undefined;
  readonly timezone?: string | undefined;
  readonly transport?: "simulator" | "sms" | undefined;
}

const turnTraceSchema = z.object({
  turnKey: z.string(),
  market: z.string(),
  stages: z.record(z.string(), z.number()),
  tags: z.record(z.string(), z.string()),
  outcome: z.string().nullable(),
  errorCode: z.string().nullable(),
});
export type TurnTrace = z.infer<typeof turnTraceSchema>;

function signWebhook(secret: string, timestamp: string, body: string) {
  return createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(body)
    .digest("hex");
}

export class SimulatorClient {
  readonly events: ClientEvent[] = [];
  /** Make the next send fail on purpose, the way a provider outage would. */
  failBubbles = 0;
  readonly #baseUrl: string;
  readonly #secret: string;
  /** The `host:port` the server is told to call back on, where it is not this machine (HS6). */
  readonly #callbackHost: string | undefined;
  #server: Server | undefined;
  #callbackUrl = "";
  #localCallbackUrl = "";
  #waiters = new Set<() => void>();

  constructor(options: {
    readonly baseUrl: string;
    readonly secret: string;
    /**
     * A stack in containers calls back on a harness's name, which the harness's trace proxy hands
     * to `localCallbackUrl` (decision HS6). Unset, the server calls this machine's loopback.
     */
    readonly callbackHost?: string | undefined;
  }) {
    this.#baseUrl = options.baseUrl.replace(/\/$/u, "");
    this.#secret = options.secret;
    this.#callbackHost = options.callbackHost;
  }

  async start() {
    this.#server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const receivedAt = Date.now();
        const event = serverEventSchema.parse(
          JSON.parse(Buffer.concat(chunks).toString("utf8"))
        );
        if (event.type === "bubble" && this.failBubbles > 0) {
          this.failBubbles -= 1;
          response.writeHead(500);
          response.end();
          return;
        }
        this.events.push({ ...event, receivedAt });
        for (const wake of this.#waiters) wake();
        response.writeHead(204);
        response.end();
      });
    });
    const server = this.#server;
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = z.object({ port: z.number() }).parse(server.address());
    this.#localCallbackUrl = `http://127.0.0.1:${String(port)}/callback`;
    this.#callbackUrl =
      this.#callbackHost === undefined
        ? this.#localCallbackUrl
        : `http://${this.#callbackHost}/callback`;
  }

  async send(message: OutgoingMessage): Promise<SentMessage> {
    const eventId = message.eventId ?? randomUUID();
    const messageId = randomUUID();
    const body = JSON.stringify({
      eventId,
      messageId,
      conversationId: message.conversationId,
      senderId: message.senderId,
      text: message.text,
      callbackUrl: this.#callbackUrl,
      occurredAt: new Date().toISOString(),
      // Left out of the JSON when undefined.
      verifiedPhone: message.verifiedPhone,
      timezone: message.timezone,
      transport: message.transport,
    });
    return this.sendRaw(body, { eventId, messageId });
  }

  /** Post exact bytes, signed or not. What a retrying or hostile sender would do. */
  async sendRaw(
    body: string,
    ids: { readonly eventId: string; readonly messageId: string },
    options: { readonly secret?: string } = {}
  ): Promise<SentMessage> {
    const timestamp = String(Date.now());
    const sentAt = Date.now();
    const response = await fetch(`${this.#baseUrl}/webhooks/simulator`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-simulator-timestamp": timestamp,
        "x-simulator-signature": signWebhook(
          options.secret ?? this.#secret,
          timestamp,
          body
        ),
      },
      body,
    });
    await response.arrayBuffer();
    return { ...ids, status: response.status, sentAt, ackedAt: Date.now() };
  }

  get callbackUrl() {
    return this.#callbackUrl;
  }

  /** Where this client listens, for a relay that takes the server's calls on `callbackHost`. */
  get localCallbackUrl() {
    return this.#localCallbackUrl;
  }

  /** Resolve with the first event that matches, or undefined at the timeout. */
  async waitFor(
    matches: (event: ClientEvent) => boolean,
    timeoutMs: number
  ): Promise<ClientEvent | undefined> {
    const found = this.events.find(matches);
    if (found) return found;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#waiters.delete(wake);
        resolve(undefined);
      }, timeoutMs);
      const wake = () => {
        const event = this.events.find(matches);
        if (!event) return;
        clearTimeout(timer);
        this.#waiters.delete(wake);
        resolve(event);
      };
      this.#waiters.add(wake);
    });
  }

  /** The stage times of one turn. Holds no content, and is refused in production. */
  async readTurn(turnKey: string): Promise<TurnTrace | undefined> {
    const response = await fetch(
      `${this.#baseUrl}/webhooks/simulator/turns/${encodeURIComponent(turnKey)}`
    );
    return response.ok
      ? turnTraceSchema.parse(await response.json())
      : undefined;
  }

  async close() {
    const server = this.#server;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}

/** A bubble's id starts with the key of the turn that sent it. */
export function turnKeyOf(event: ClientEvent) {
  return event.id?.split(":")[0];
}

/** What a turn's stages mean, in milliseconds from the webhook arriving. */
export function stageSummary(trace: TurnTrace) {
  const { stages } = trace;
  const from = (stage: string, origin = "webhook") => {
    const at = stages[stage];
    const start = stages[origin];
    return at === undefined || start === undefined ? undefined : at - start;
  };
  return {
    typing: from("typing"),
    triage: from("triage_done", "triage_started"),
    reaction: from("reaction"),
    burstClosed: from("burst_closed"),
    dispatched: from("dispatched"),
    sendToEveFirstRequest: from("model_request", "dispatched"),
    modelFirstTextFromRequest: from("model_first_text", "model_request"),
    modelFinishedFromRequest: from("model_finished", "model_request"),
    modelFirstText: from("model_first_text"),
    delivered: from("delivered"),
    finishedToDelivered: from("delivered", "model_finished"),
    settled: from("settled"),
  };
}
