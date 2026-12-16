/**
 * Other agents over A2A (agent protocols, P4 and P5; AGB-p4-p5-1 to AGB-p4-p5-4): the wire. A card
 * is read from `https://<domain>/.well-known/agent-card.json`, the domain the person named, and
 * verified with a JWS over its RFC 8785 form (A2A 1.0, section 8.4) against a key set on the same
 * origin; its endpoint must be https on that domain or a name under it. A message goes to that
 * endpoint over HTTP+JSON (`POST <endpoint>/message:send`) or JSON-RPC (`SendMessage` in 1.0,
 * `message/send` in 0.3), whichever the card lists first in that order, with our own signed bearer
 * token. An inbound caller's token is checked against its own origin's key set. A business's UCP
 * profile is read from `https://<domain>/.well-known/ucp` for the names it lists and the host of
 * any A2A card it names, which is then verified as any card is (agents round 2, s2).
 *
 * Every request goes through the deployment's pinned egress: a name that resolves to public
 * addresses only, connected to the address checked, no redirect followed, no cookie, within the
 * bytes and time the caller gives. Without a pinned egress nothing is reached. Nothing of the
 * person goes anywhere but a message's own words.
 */
import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, PinnedEgress } from "@core/ports/common";
import {
  agentCardPath,
  callerRefused,
  commerceProfilePath,
  canonicalJson,
  fromBase64url,
  keySetPath,
  originOfDomain,
  peerIdOf,
  peerNotFound,
  peerRefused,
  peerTaskStateOf,
  peerTokenHolds,
  peerUnverified,
  readCompactJws,
  toBase64url,
} from "@core/ports/agent-peers";
import type {
  AgentPeersPort,
  CommerceProfile,
  DocumentLimits,
  PeerAsk,
  PeerBinding,
  PeerKey,
  PeerReply,
  PeerVersion,
  VerifiedPeer,
} from "@core/ports/agent-peers";
import { isPublicAddress } from "@core/ports/mail-unsubscribe";

/** What we say we are on every request: an agent, never a browser (no stealth, AGP12). */
const userAgent = "A2A-Agent/1.0 (an AI assistant acting for one person)";

const unreachable = (cause?: unknown) =>
  new PortError(peerRefused, "The agent could not be reached.", {
    retryable: true,
    cause,
  });

/** A body read whole, or nothing once it passes `maxBytes`, which stops the read there. */
async function bodyWithin(response: Response, maxBytes: number) {
  if (!response.body) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const value of response.body) {
    size += value.byteLength;
    if (size > maxBytes) return undefined;
    parts.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return whole;
}

/** JSON from bytes, or nothing where it is not UTF-8 JSON. */
function jsonOfBytes(bytes: Uint8Array | undefined): JsonValue | undefined {
  if (bytes === undefined || bytes.byteLength === 0) return undefined;
  try {
    const read = z
      .json()
      .safeParse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
      );
    return read.success ? read.data : undefined;
  } catch {
    return undefined;
  }
}

interface Exchange {
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | undefined;
}

/** One request to an https address on a public name, pinned to the address checked. */
async function exchange(
  egress: PinnedEgress | undefined,
  url: URL,
  call: Exchange,
  limits: DocumentLimits,
  signal: AbortSignal
): Promise<{ readonly status: number; readonly json: JsonValue | undefined }> {
  if (!egress || url.protocol !== "https:" || url.username || url.password) {
    throw new PortError(
      peerUnverified,
      "Only a public https address is reached."
    );
  }
  const host = url.hostname.replace(/\.+$/u, "").toLowerCase();
  const addresses = await egress.resolve(host).catch((cause: unknown) => {
    throw unreachable(cause);
  });
  const [first] = addresses;
  if (!first || !addresses.every(({ address }) => isPublicAddress(address))) {
    throw new PortError(
      peerUnverified,
      "That name points at a private address."
    );
  }
  const init: RequestInit = {
    method: call.method,
    redirect: "manual",
    credentials: "omit",
    headers: { "user-agent": userAgent, ...call.headers },
    signal: AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)]),
  };
  if (call.body !== undefined) init.body = call.body;
  const response = await egress
    .fetch(url, init, first)
    .catch((cause: unknown) => {
      throw unreachable(cause);
    });
  const bytes = await bodyWithin(response, limits.maxBytes).catch(
    (cause: unknown) => {
      throw unreachable(cause);
    }
  );
  if (bytes === undefined) {
    throw new PortError(peerRefused, "The agent's answer was too large.");
  }
  return { status: response.status, json: jsonOfBytes(bytes) };
}

// Keys ------------------------------------------------------------------------------------------------

const edKeySchema = z.looseObject({
  kty: z.literal("OKP"),
  crv: z.literal("Ed25519"),
  x: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  kid: z.string().min(1).max(200),
  use: z.literal("sig").optional(),
  alg: z.literal("EdDSA").optional(),
});
const keySetSchema = z.looseObject({
  keys: z.array(z.json()).max(50),
});

function keysOf(document: JsonValue | undefined): readonly PeerKey[] {
  const read = keySetSchema.safeParse(document);
  if (!read.success) return [];
  return read.data.keys.flatMap((key) => {
    const ed = edKeySchema.safeParse(key);
    return ed.success ? [{ kid: ed.data.kid, x: ed.data.x }] : [];
  });
}

function signatureHolds(
  key: PeerKey,
  input: Uint8Array,
  signature: Uint8Array
) {
  try {
    const publicKey = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: key.x },
      format: "jwk",
    });
    return verify(null, input, publicKey, signature);
  } catch {
    return false;
  }
}

async function keySetAt(
  egress: PinnedEgress | undefined,
  url: URL,
  limits: DocumentLimits,
  signal: AbortSignal
) {
  const { status, json } = await exchange(
    egress,
    url,
    { method: "GET", headers: { accept: "application/json" } },
    limits,
    signal
  );
  if (status !== 200) {
    throw new PortError(peerUnverified, "Its key set could not be read.");
  }
  const keys = keysOf(json);
  if (keys.length === 0) {
    throw new PortError(peerUnverified, "Its key set holds no Ed25519 key.");
  }
  return keys;
}

// The card ------------------------------------------------------------------------------------------

const signatureSchema = z.strictObject({
  protected: z.string().min(1).max(4096),
  signature: z.string().min(1).max(4096),
  header: z.looseObject({}).optional(),
});

const cardSchema = z.looseObject({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  skills: z
    .array(
      z.looseObject({
        id: z.string().min(1).max(200),
        name: z.string().max(200),
      })
    )
    .max(100)
    .optional(),
  signatures: z.array(signatureSchema).min(1).max(5),
  supportedInterfaces: z
    .array(
      z.looseObject({
        url: z.string(),
        protocolBinding: z.string(),
        protocolVersion: z.string().optional(),
      })
    )
    .max(20)
    .optional(),
  url: z.string().optional(),
  preferredTransport: z.string().optional(),
  additionalInterfaces: z
    .array(z.looseObject({ url: z.string(), transport: z.string() }))
    .max(20)
    .optional(),
});
type Card = z.infer<typeof cardSchema>;

interface Interface {
  readonly url: string;
  readonly binding: PeerBinding;
  readonly version: PeerVersion;
}

function bindingOf(text: string): PeerBinding | undefined {
  const upper = text.toUpperCase();
  if (upper === "HTTP+JSON" || upper === "REST") return "HTTP+JSON";
  if (upper === "JSONRPC" || upper === "JSON-RPC") return "JSONRPC";
  return undefined;
}

function versionOf(text: string | undefined): PeerVersion | undefined {
  if (text === "1" || text?.startsWith("1.") === true) return "1.0";
  if (text?.startsWith("0.3") === true) return "0.3";
  return undefined;
}

/** 1.0 before 0.3, and HTTP+JSON before JSON-RPC. */
const rankOf = (each: Interface) =>
  (each.version === "1.0" ? 0 : 2) + (each.binding === "HTTP+JSON" ? 0 : 1);

/** Every interface the card lists that we speak, best first. */
function interfacesOf(card: Card): readonly Interface[] {
  const listed: Interface[] = [];
  for (const one of card.supportedInterfaces ?? []) {
    const binding = bindingOf(one.protocolBinding);
    const version = versionOf(one.protocolVersion);
    if (binding && version) listed.push({ url: one.url, binding, version });
  }
  if (card.url !== undefined) {
    const binding = bindingOf(card.preferredTransport ?? "JSONRPC");
    if (binding) listed.push({ url: card.url, binding, version: "0.3" });
  }
  for (const one of card.additionalInterfaces ?? []) {
    const binding = bindingOf(one.transport);
    if (binding) listed.push({ url: one.url, binding, version: "0.3" });
  }
  return listed.toSorted((a, b) => rankOf(a) - rankOf(b));
}

/** An endpoint on the domain named, or a name under it, over https. */
function endpointOn(domain: string, raw: string) {
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (host === domain || host.endsWith(`.${domain}`))
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

const headerSchema = z.looseObject({
  alg: z.literal("EdDSA"),
  kid: z.string().min(1).max(200),
  jku: z.string().optional(),
});

/** Each signature that names its key and a key set on the card's own origin. */
function candidatesOf(card: Card, origin: string) {
  return card.signatures.flatMap((signature) => {
    const header = headerSchema.safeParse(
      jsonOfBytes(fromBase64url(signature.protected))
    );
    const bytes = fromBase64url(signature.signature);
    if (!header.success || bytes === undefined) return [];
    let jku: URL;
    try {
      jku = new URL(header.data.jku ?? keySetPath, origin);
    } catch {
      return [];
    }
    return jku.origin === origin
      ? [
          {
            protectedPart: signature.protected,
            kid: header.data.kid,
            jku: jku.href,
            bytes,
          },
        ]
      : [];
  });
}

async function findPeer(
  deps: AdapterDeps,
  domain: string,
  limits: DocumentLimits,
  signal: AbortSignal
): Promise<VerifiedPeer> {
  const origin = originOfDomain(domain);
  const { status, json } = await exchange(
    deps.pinnedEgress,
    new URL(`${origin}${agentCardPath}`),
    { method: "GET", headers: { accept: "application/json" } },
    limits,
    signal
  );
  if (status !== 200) {
    throw new PortError(peerNotFound, "No agent card at that domain.");
  }
  const read = cardSchema.safeParse(json);
  const document = z.record(z.string(), z.json()).safeParse(json);
  if (!read.success || !document.success) {
    throw new PortError(peerUnverified, "That is not a signed agent card.");
  }
  const card = read.data;
  const { signatures: _left, ...signed } = document.data;
  const payload = toBase64url(new TextEncoder().encode(canonicalJson(signed)));
  const candidates = candidatesOf(card, origin);
  // Each key set once, read together; a key set that cannot be read verifies nothing.
  const sets = new Map(
    await Promise.all(
      [...new Set(candidates.map(({ jku }) => jku))].map(
        async (jku) =>
          [
            jku,
            await keySetAt(
              deps.pinnedEgress,
              new URL(jku),
              limits,
              signal
            ).catch((): readonly PeerKey[] => []),
          ] as const
      )
    )
  );
  for (const candidate of candidates) {
    const keys = sets.get(candidate.jku) ?? [];
    const key = keys.find((each) => each.kid === candidate.kid);
    if (
      key === undefined ||
      !signatureHolds(
        key,
        new TextEncoder().encode(`${candidate.protectedPart}.${payload}`),
        candidate.bytes
      )
    ) {
      continue;
    }
    const [chosen] = interfacesOf(card).flatMap((each) => {
      const url = endpointOn(domain, each.url);
      return url ? [{ ...each, url: url.href.replace(/\/$/u, "") }] : [];
    });
    if (chosen === undefined) {
      throw new PortError(
        peerUnverified,
        "Its card names no https endpoint on its own domain that we speak."
      );
    }
    return {
      domain,
      name: card.name,
      description: card.description,
      endpoint: chosen.url,
      binding: chosen.binding,
      version: chosen.version,
      skills: (card.skills ?? []).map((skill) => ({
        id: skill.id,
        name: skill.name,
      })),
      signedWith: key,
      keys,
    };
  }
  throw new PortError(
    peerUnverified,
    "Its card's signature does not verify against a key set on its own origin."
  );
}

// A business's UCP profile (agents round 2, s2) -----------------------------------------------------

/**
 * One transport binding of a service, as UCP 2026-04-08 lists it: `transport` names it, and for
 * `a2a` its `endpoint` is the agent's card. Anything else it says is not read.
 */
const bindingSchema = z.looseObject({
  transport: z.string().max(40),
  endpoint: z.string().max(2000).optional(),
});
const profileSchema = z.looseObject({
  ucp: z.looseObject({
    version: z.string().max(40).optional(),
    services: z.record(z.string().max(200), z.array(z.json()).max(20)),
    capabilities: z
      .record(z.string().max(200), z.array(z.json()).max(20))
      .optional(),
  }),
});

/** A card address on the domain asked or a name under it, at that host's own well-known path. */
function agentHostOf(domain: string, endpoint: string | undefined) {
  if (endpoint === undefined) return undefined;
  const url = endpointOn(domain, endpoint);
  return url?.pathname === agentCardPath && url.search === "" && url.port === ""
    ? url.hostname.toLowerCase()
    : undefined;
}

async function profileAt(
  deps: AdapterDeps,
  domain: string,
  limits: DocumentLimits,
  signal: AbortSignal
): Promise<CommerceProfile> {
  const { status, json } = await exchange(
    deps.pinnedEgress,
    new URL(`${originOfDomain(domain)}${commerceProfilePath}`),
    { method: "GET", headers: { accept: "application/json" } },
    limits,
    signal
  );
  if (status !== 200) {
    throw new PortError(peerNotFound, "No commerce profile at that domain.");
  }
  const read = profileSchema.safeParse(json);
  if (!read.success) {
    throw new PortError(peerNotFound, "That is not a commerce profile.");
  }
  const { ucp } = read.data;
  const agentHosts = new Set<string>();
  for (const bindings of Object.values(ucp.services)) {
    for (const binding of bindings) {
      const one = bindingSchema.safeParse(binding);
      if (!one.success || one.data.transport.toLowerCase() !== "a2a") continue;
      const host = agentHostOf(domain, one.data.endpoint);
      if (host !== undefined) agentHosts.add(host);
    }
  }
  return {
    domain,
    version: ucp.version,
    services: Object.keys(ucp.services).slice(0, 20),
    capabilities: Object.keys(ucp.capabilities ?? {}).slice(0, 50),
    agentHosts: [...agentHosts].slice(0, 5),
  };
}

// A message and its answer -------------------------------------------------------------------------

function messageOf(request: PeerAsk): JsonObject {
  const message: Record<string, JsonValue> =
    request.peer.version === "1.0"
      ? {
          messageId: request.messageId,
          role: "ROLE_USER",
          parts: [{ text: request.text }],
        }
      : {
          kind: "message",
          messageId: request.messageId,
          role: "user",
          parts: [{ kind: "text", text: request.text }],
        };
  if (request.contextId !== undefined) message.contextId = request.contextId;
  if (request.taskId !== undefined) message.taskId = request.taskId;
  return message;
}

const partsSchema = z.array(z.looseObject({ text: z.string().optional() }));
const messageReplySchema = z.looseObject({
  parts: partsSchema,
  contextId: z.string().optional(),
  taskId: z.string().optional(),
});
const taskReplySchema = z.looseObject({
  id: z.string(),
  contextId: z.string().optional(),
  status: z.looseObject({
    state: z.string(),
    message: z.looseObject({ parts: partsSchema }).optional(),
  }),
  artifacts: z.array(z.looseObject({ parts: partsSchema })).optional(),
});
const rpcSchema = z.looseObject({ result: z.json() });
const wrappedSchema = z.looseObject({
  task: z.json().optional(),
  message: z.json().optional(),
});

const textOf = (parts: z.infer<typeof partsSchema>) =>
  parts.flatMap((part) => (part.text === undefined ? [] : [part.text]));

/**
 * 1.0's `TASK_STATE_INPUT_REQUIRED` and 0.3's `input-required` alike, as one of the port's states:
 * the agent wrote it, so a state we do not know is `unknown`, never its words.
 */
const stateOf = (state: string) =>
  peerTaskStateOf(
    state
      .slice(0, 64)
      .replace(/^TASK_STATE_/u, "")
      .toLowerCase()
      .replaceAll("_", "-")
  );

/** Whatever shape the answer came in: JSON-RPC's `result`, 1.0's `{ task }` or `{ message }`. */
function replyOf(
  json: JsonValue | undefined,
  maxChars: number
): PeerReply | undefined {
  const rpc = rpcSchema.safeParse(json);
  const inner = rpc.success ? rpc.data.result : json;
  const wrapped = wrappedSchema.safeParse(inner);
  const value = wrapped.success
    ? (wrapped.data.task ?? wrapped.data.message ?? inner)
    : inner;
  const cut = (texts: readonly string[]) =>
    texts.join("\n").trim().slice(0, maxChars);
  const task = taskReplySchema.safeParse(value);
  if (task.success) {
    return {
      kind: "task",
      state: stateOf(task.data.status.state),
      // Its ids are its own words too: kept only short and plain.
      taskId: peerIdOf(task.data.id),
      contextId: peerIdOf(task.data.contextId),
      text: cut([
        ...textOf(task.data.status.message?.parts ?? []),
        ...(task.data.artifacts ?? []).flatMap((artifact) =>
          textOf(artifact.parts)
        ),
      ]),
    };
  }
  const message = messageReplySchema.safeParse(value);
  if (message.success) {
    return {
      kind: "message",
      taskId: peerIdOf(message.data.taskId),
      contextId: peerIdOf(message.data.contextId),
      text: cut(textOf(message.data.parts)),
    };
  }
  return undefined;
}

async function ask(deps: AdapterDeps, request: PeerAsk, signal: AbortSignal) {
  const { endpoint, binding, version } = request.peer;
  const message = messageOf(request);
  const base = {
    accept: "application/json",
    "content-type": "application/json",
    authorization: `Bearer ${request.bearer}`,
  };
  const headers = version === "1.0" ? { ...base, "a2a-version": "1.0" } : base;
  const body =
    binding === "HTTP+JSON"
      ? { message }
      : {
          jsonrpc: "2.0",
          id: request.messageId,
          method: version === "1.0" ? "SendMessage" : "message/send",
          params: { message },
        };
  const url = new URL(
    binding === "HTTP+JSON" ? `${endpoint}/message:send` : endpoint
  );
  const { status, json } = await exchange(
    deps.pinnedEgress,
    url,
    { method: "POST", headers, body: JSON.stringify(body) },
    request.limits,
    signal
  );
  if (status < 200 || status > 299) {
    throw new PortError(
      peerRefused,
      `The agent refused the message (HTTP ${String(status)}).`,
      { retryable: status === 429 || status >= 500 }
    );
  }
  const reply = replyOf(json, request.maxReplyChars);
  if (reply === undefined) {
    throw new PortError(peerRefused, "The agent's answer could not be read.");
  }
  return reply;
}

export function createA2aPeersPort(deps: AdapterDeps): AgentPeersPort {
  return {
    find: (request, ctl) =>
      findPeer(deps, request.domain, request.limits, ctl.signal),
    profile: (request, ctl) =>
      profileAt(deps, request.domain, request.limits, ctl.signal),
    ask: (request, ctl) => ask(deps, request, ctl.signal),
    async verifyCaller(request, ctl) {
      const token = readCompactJws(request.token);
      const claims =
        token === undefined
          ? undefined
          : peerTokenHolds(token, {
              audience: request.audience,
              nowSeconds: request.nowSeconds,
            });
      if (token === undefined || claims === undefined || !claims.ok) {
        throw new PortError(callerRefused, "The caller's token does not hold.");
      }
      const keys = await keySetAt(
        deps.pinnedEgress,
        new URL(claims.jku),
        request.limits,
        ctl.signal
      ).catch((cause: unknown) => {
        throw new PortError(
          callerRefused,
          "The caller's key set could not be read.",
          { cause }
        );
      });
      const key = keys.find((each) => each.kid === claims.kid);
      if (!key || !signatureHolds(key, token.signingInput, token.signature)) {
        throw new PortError(
          callerRefused,
          "The caller's token does not verify."
        );
      }
      return {
        origin: claims.origin,
        kid: claims.kid,
        jti: claims.jti,
        expiresAt: claims.expiresAt,
      };
    },
  };
}
