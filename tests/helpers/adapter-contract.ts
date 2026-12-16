/**
 * The contract every adapter must pass. It catches what a type cannot: a required
 * parameter that never reaches the wire, a user identifier that does, and a
 * declaration that does not match the definition around it.
 *
 * Built adapters call `describeAdapterContract` from their own
 * `adapters/<port>/<vendor>/contract.test.ts`, with a fake vendor behind `respond`.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { dataHandlingSchema, jsonValueSchema } from "@core/control-plane/types";
import type {
  DataHandling,
  JsonValue,
  PortId,
} from "@core/control-plane/types";
import type { AdapterFor, PortMap } from "@core/ports/catalog";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { seedPrompts } from "./prompts";

/**
 * The prompt registry's words as a server with no rows hands them to every adapter (registry batch
 * 6, PRG190): an adapter whose model words are the registry's reads them here as it does in
 * production, so its wire is held to the words that ship.
 */
const deployedWords: NonNullable<AdapterDeps["prompts"]> = () =>
  Promise.resolve(seedPrompts);

interface WireRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** Field names that identify a person. None of them may appear on the wire. */
const identityKeys: ReadonlySet<string> = new Set([
  "correlation_hash",
  "correlationhash",
  "email",
  "end_user",
  "enduser",
  "phone",
  "phone_number",
  "phonenumber",
  "safety_identifier",
  "user",
  "user_id",
  "userid",
]);

/** Planted in every meta field. If one reaches a vendor, the adapter leaked it. */
export const wireSentinels = {
  correlationHash: "SENTINEL-CORRELATION-HASH",
  traceId: "SENTINEL-TRACE-ID",
  turnKey: "SENTINEL-TURN-KEY",
  userId: "SENTINEL-USER-ID",
  phone: "+15550100SENTINEL",
  email: "sentinel-user@example.invalid",
} as const;

function parseJsonBody(body: string): JsonValue | undefined {
  try {
    return jsonValueSchema.parse(JSON.parse(body));
  } catch {
    return undefined;
  }
}

function keysOf(value: JsonValue | undefined): readonly string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (value instanceof Object) {
    const keys: string[] = [];
    for (const [key, child] of Object.entries(value)) {
      keys.push(key);
      keys.push(...keysOf(child));
    }
    return keys;
  }
  return [];
}

function paramOnWire(
  request: WireRequest,
  name: string,
  expected: JsonValue,
  beside?: { readonly keys: readonly string[]; readonly reason: string }
) {
  const body = parseJsonBody(request.body);
  if (body instanceof Object && !Array.isArray(body)) {
    if (JSON.stringify(body[name]) === JSON.stringify(expected)) return true;
    // Every declared key exactly as declared, and beside them only the keys stated with a reason.
    const sent = body[name];
    if (
      beside !== undefined &&
      beside.reason.trim() !== "" &&
      expected instanceof Object &&
      !Array.isArray(expected) &&
      sent instanceof Object &&
      !Array.isArray(sent)
    ) {
      const declared = Object.entries(expected);
      const extra = Object.keys(sent).filter(
        (key) => !Object.hasOwn(expected, key)
      );
      return (
        declared.every(
          ([key, value]) => JSON.stringify(sent[key]) === JSON.stringify(value)
        ) && extra.every((key) => beside.keys.includes(key))
      );
    }
  }
  // A header or query parameter is text, so compare against the value as text.
  const asText = JSON.stringify(expected).replace(/^"|"$/gu, "");
  const headerValue = Object.entries(request.headers).find(
    ([key]) => key.toLowerCase() === name.toLowerCase()
  )?.[1];
  return (
    headerValue === asText ||
    new URL(request.url).searchParams.get(name) === asText
  );
}

function requiredParams(handling: DataHandling) {
  return {
    ...handling.training.requiredParams,
    ...handling.retention.zdr.requiredParams,
  };
}

/** Problems with a declaration, with no network involved. Planned adapters pass this. */
export function checkDeclaration<P extends PortId>(
  definition: AdapterFor<P>,
  now: number
): readonly string[] {
  const problems: string[] = [];
  const parsed = dataHandlingSchema.safeParse(definition.handling);
  if (!parsed.success) {
    return parsed.error.issues.map(
      (issue) =>
        `Declaration invalid at ${issue.path.join(".")}: ${issue.message}`
    );
  }
  const { handling } = definition;
  if (handling.adapterId !== definition.id) {
    problems.push(
      `Declaration says "${handling.adapterId}", and the definition says "${definition.id}".`
    );
  }
  if (handling.port !== definition.port) {
    problems.push(
      `Declaration says port "${handling.port}", and the definition says "${definition.port}".`
    );
  }
  if (now > Date.parse(`${handling.reviewBy}T23:59:59.999Z`)) {
    problems.push(`Declaration expired on ${handling.reviewBy}.`);
  }
  for (const name of [...definition.requiredEnv, ...definition.optionalEnv]) {
    if (!/^[A-Z][A-Z0-9_]*$/u.test(name)) {
      problems.push(`"${name}" is not an environment variable name.`);
    }
  }
  const missing = definition.availability({});
  const named = missing.available ? [] : missing.missingEnv;
  if (
    definition.requiredEnv.length > 0 &&
    JSON.stringify([...named].toSorted()) !==
      JSON.stringify([...definition.requiredEnv].toSorted())
  ) {
    problems.push(
      "Availability does not name every missing required variable."
    );
  }
  return problems;
}

/** Whatever a representative call returns: the contract reads the wire, never the answer. */
export type ExerciseResult =
  | object
  | string
  | number
  | boolean
  | null
  | undefined;

export interface AdapterContractOptions<P extends PortId> {
  readonly definition: AdapterFor<P>;
  /** A value for each declared variable. The contract checks none of them leak. */
  readonly env: Readonly<Record<string, string>>;
  /** The fake vendor. A local HTTP server, or a canned `Response`. */
  readonly respond: (request: WireRequest) => Response | Promise<Response>;
  /** Make a representative call, with sentinels in anything user-shaped. Its result is ignored. */
  readonly exercise: (
    port: PortMap[P],
    ctl: Ctl
  ) => Promise<void> | Promise<ExerciseResult>;
  readonly routeFor?: AdapterDeps["routeFor"];
  /** The content screen's tuning, as the gate passes it from the settings file (AF6). */
  readonly contentScreen?: AdapterDeps["contentScreen"];
  /** The host every request must go to, such as a regional endpoint. */
  readonly expectedHost?: string;
  /** Where a vendor has several hosts (a token host beside its API), every request goes to one. */
  readonly hosts?: readonly string[];
  /**
   * Endpoints that take no such parameter at all. Each needs a stated reason: a
   * required parameter is a data-handling promise, so a gap has to be explained.
   */
  readonly requiredParamExemptions?: readonly {
    readonly path: string;
    readonly reason: string;
  }[];
  /**
   * Keys an adapter writes beside a required object parameter, by that parameter's name: each a
   * routing choice that only narrows where a call may go (OpenRouter's pin and precision filter,
   * decision LS6). The required keys must still be on the wire exactly as declared; any other key
   * is a problem. Each needs a stated reason, as an exemption does.
   */
  readonly requiredParamBeside?: Readonly<
    Record<
      string,
      { readonly keys: readonly string[]; readonly reason: string }
    >
  >;
  readonly market?: string;
  readonly now?: number;
  /**
   * The composition's pinned egress, for an adapter that reaches names only through it (the agent
   * peers' A2A): every name resolves to one public documentation address, and the request goes to
   * the fake vendor as it would to the address checked.
   */
  readonly pinnedEgress?: true;
  /** A first-party adapter with no vendor to reach, and why. It must make no request. */
  readonly noVendor?: string;
  /**
   * For a channel adapter: a `say` carrying two addresses with `linkPreview` naming the first.
   * A preview card makes the channel's own servers fetch the address with nobody clicking it, so
   * a card for an address a model wrote is a no-click exfiltration channel (decision WV5). At most
   * one part may bear a preview, and only for the named address; every other address stays in the
   * words, with no card. An adapter that never previews passes with none (decision SG3).
   */
  readonly linkPreview?: {
    /** Send one bubble on the wire. The helper gives the text and the allowed address. */
    readonly say: (
      port: PortMap[P],
      ctl: Ctl,
      bubbles: readonly { readonly text: string }[],
      linkPreview: string
    ) => Promise<void>;
    /**
     * Send one file on the wire with this caption, for a channel whose files carry one. A caption
     * is words a model wrote, held to the same rule as a `say`: only the named address may draw a
     * card (WV5, the cold audit's finding 1).
     */
    readonly sendFile?: (
      port: PortMap[P],
      ctl: Ctl,
      caption: string,
      linkPreview: string
    ) => Promise<void>;
    /** The two http(s) addresses; the first is allowed a card, the second is not. */
    readonly addresses?: readonly [string, string];
  };
}

const addressPattern = /https?:\/\/[^\s<>"']+/iu;

/** The first http(s) address in a text, if any. */
function addressIn(text: string | undefined): string | undefined {
  return text === undefined ? undefined : addressPattern.exec(text)?.[0];
}

/** A Linq rich-link part, which the channel fetches as a card. */
const linkPartSchema = z.object({ type: z.literal("link"), value: z.string() });
/** A Telegram send with preview options; it draws a card unless they switch it off. */
const telegramPreviewSchema = z.object({
  link_preview_options: z.object({
    is_disabled: z.boolean().optional(),
    url: z.string().optional(),
  }),
  text: z.string().optional().catch(undefined),
});
/** A WhatsApp text that asks for a preview card. */
const whatsappPreviewSchema = z.object({
  preview_url: z.literal(true),
  body: z.string().optional().catch(undefined),
  text: z.string().optional().catch(undefined),
});

/** Every object and array member in a JSON value, the value itself first. */
function nodesOf(value: JsonValue | undefined): readonly JsonValue[] {
  if (Array.isArray(value)) return value.flatMap(nodesOf);
  if (value instanceof Object) {
    return [value, ...Object.values(value).flatMap(nodesOf)];
  }
  return [];
}

/**
 * Every address the wire would draw a preview card for: a Linq rich-link part, a Telegram
 * `link_preview_options` not disabled, or a WhatsApp text with `preview_url` on. One entry per
 * card, so two parts for the same address read as two cards.
 */
function previewBearingAddresses(
  wire: readonly WireRequest[]
): readonly string[] {
  const found: (string | undefined)[] = [];
  for (const node of wire.flatMap((request) =>
    nodesOf(parseJsonBody(request.body))
  )) {
    const part = linkPartSchema.safeParse(node);
    if (part.success) found.push(addressIn(part.data.value));
    const telegram = telegramPreviewSchema.safeParse(node);
    if (
      telegram.success &&
      telegram.data.link_preview_options.is_disabled !== true
    ) {
      found.push(
        telegram.data.link_preview_options.url ?? addressIn(telegram.data.text)
      );
    }
    const whatsapp = whatsappPreviewSchema.safeParse(node);
    if (whatsapp.success) {
      found.push(addressIn(whatsapp.data.body ?? whatsapp.data.text));
    }
  }
  return found.filter((address) => address !== undefined);
}

/** Run the preview contract and return every violation. Empty means it passed. */
async function checkLinkPreviewContract<P extends PortId>(
  options: AdapterContractOptions<P>,
  spec: NonNullable<AdapterContractOptions<P>["linkPreview"]>
): Promise<readonly string[]> {
  if (options.definition.status !== "built") {
    return [`"${options.definition.id}" is not built, so it has no wire.`];
  }
  const wire: WireRequest[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const captured: WireRequest = {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body: await request.text(),
    };
    wire.push(captured);
    return options.respond(captured);
  };
  const port = options.definition.create({
    env: options.env,
    fetch: fakeFetch,
    // A live clock: a channel that spaces its sends waits on it between the say and the file.
    now: Date.now,
    routeFor: options.routeFor ?? (() => ({ model: "contract-test-model" })),
    contentScreen: options.contentScreen,
    prompts: deployedWords,
  });
  const ctl: Ctl = {
    market: options.market ?? "us",
    signal: new AbortController().signal,
    correlationHash: wireSentinels.correlationHash,
    trace: { traceId: wireSentinels.traceId, turnKey: wireSentinels.turnKey },
  };
  const [allowed, other] = spec.addresses ?? [
    "https://listed.example/the-one-they-searched",
    "https://other.example/model-wrote-this",
  ];
  const words = `Here it is: ${allowed} and also ${other}`;
  const problems: string[] = [];
  const judge = (what: string) => {
    const previewed = previewBearingAddresses(wire);
    const extra = [...new Set(previewed.filter((url) => url !== allowed))];
    if (extra.length > 0) {
      problems.push(
        `${what}: a preview card was sent for ${extra.join(", ")}, which nothing allowed.`
      );
    }
    if (previewed.length > 1) {
      problems.push(
        `${what}: ${String(previewed.length)} preview-bearing parts went out; at most one may.`
      );
    }
  };
  await spec.say(port, ctl, [{ text: words }], allowed);
  judge("A say");
  if (spec.sendFile) {
    wire.length = 0;
    await spec.sendFile(port, ctl, words, allowed);
    judge("A file's caption");
  }
  return problems;
}

/** Run the whole contract and return every violation. Empty means it passed. */
export async function checkAdapterContract<P extends PortId>(
  options: AdapterContractOptions<P>
): Promise<readonly string[]> {
  const now = options.now ?? Date.now();
  const { definition, env } = options;
  const problems = [...checkDeclaration(definition, now)];
  const wire: WireRequest[] = [];
  let networkCalls = 0;

  if (definition.status !== "built") {
    return [...problems, `"${definition.id}" is not built, so it has no wire.`];
  }

  const fakeFetch: typeof fetch = async (input, init) => {
    networkCalls += 1;
    const request = new Request(input, init);
    const captured: WireRequest = {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      body: await request.text(),
    };
    wire.push(captured);
    return options.respond(captured);
  };

  const port = definition.create({
    env,
    fetch: fakeFetch,
    now: () => now,
    routeFor: options.routeFor ?? (() => ({ model: "contract-test-model" })),
    contentScreen: options.contentScreen,
    prompts: deployedWords,
    pinnedEgress:
      options.pinnedEgress === true
        ? {
            resolve: () =>
              Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
            fetch: (url, init) => fakeFetch(url, init),
          }
        : undefined,
  });
  if (networkCalls > 0) {
    problems.push("Creating the adapter reached the network.");
  }

  const ctl: Ctl = {
    market: options.market ?? "us",
    signal: new AbortController().signal,
    correlationHash: wireSentinels.correlationHash,
    // Ours, for our own records. A vendor gets no way to join calls up into a turn.
    trace: { traceId: wireSentinels.traceId, turnKey: wireSentinels.turnKey },
  };
  await options.exercise(port, ctl);

  if (options.noVendor?.trim()) {
    if (wire.length > 0) {
      problems.push("An adapter with no vendor reached the network.");
    }
  } else if (wire.length === 0) {
    problems.push(
      "The exercise never reached the fake vendor, so nothing was checked."
    );
  }
  const required = Object.entries(requiredParams(definition.handling));
  for (const request of wire) {
    const where = `${request.method} ${request.url}`;
    if (
      options.expectedHost &&
      new URL(request.url).host !== options.expectedHost
    ) {
      problems.push(`${where} did not go to ${options.expectedHost}.`);
    }
    if (options.hosts && !options.hosts.includes(new URL(request.url).host)) {
      problems.push(`${where} went to none of ${options.hosts.join(", ")}.`);
    }
    const exempt = options.requiredParamExemptions?.some(
      ({ path, reason }) =>
        reason.trim() !== "" && new URL(request.url).pathname === path
    );
    for (const [name, value] of required) {
      const beside = options.requiredParamBeside?.[name];
      if (!exempt && !paramOnWire(request, name, value, beside)) {
        problems.push(`${where} is missing required parameter "${name}".`);
      }
    }
    const raw = JSON.stringify(request);
    for (const sentinel of Object.values(wireSentinels)) {
      if (raw.includes(sentinel)) {
        problems.push(`${where} carries the sentinel "${sentinel}".`);
      }
    }
    for (const key of keysOf(parseJsonBody(request.body))) {
      if (identityKeys.has(key.toLowerCase())) {
        problems.push(`${where} sends the identity field "${key}".`);
      }
    }
  }
  return problems;
}

/** Register the contract as a test. Every built adapter calls this. */
export function describeAdapterContract<P extends PortId>(
  name: string,
  options: AdapterContractOptions<P>
) {
  describe(`${name} adapter contract`, () => {
    it("has a valid declaration, injects required params, and leaks no user field", async () => {
      expect(await checkAdapterContract(options)).toEqual([]);
    });
    // Only a channel adapter names a preview spec, so only it gets this case.
    it.each(options.linkPreview ? [options.linkPreview] : [])(
      "shows a preview card only for the one address allowed one",
      async (spec) => {
        expect(await checkLinkPreviewContract(options, spec)).toEqual([]);
      },
      // A channel that spaces its sends waits its own gaps between the say and the file.
      15_000
    );
  });
}
