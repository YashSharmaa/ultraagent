/**
 * x402 and A2A's x402 extension, as plumbing only (agent protocols, P6; AGP11 as the founders
 * changed it on 2026-11-25; decision AGB-p6-p7-5). Off until the founders give the product a
 * wallet: no key, no coin and no account is made or held, the `x402Payments` switch is off
 * everywhere and kept off for the founders too, and nothing here has a caller in a turn. What it
 * holds is the part that does not depend on a wallet, so a wallet adapter that lands later only
 * signs:
 *
 * - x402 v2 over HTTP (github.com/coinbase/x402, `specs/x402-specification-v2.md`, read
 *   2026-11-25): a `402 Payment Required` whose `PAYMENT-REQUIRED` header is base64 JSON
 *   `PaymentRequired` (`x402Version`, `resource`, `accepts`), answered by a retry carrying
 *   `PAYMENT-SIGNATURE`, base64 JSON `PaymentPayload` (`x402Version`, `resource`, `accepted`,
 *   `payload`), and settled in a `PAYMENT-RESPONSE` header (`success`, `transaction`, `network`).
 * - A2A's x402 extension v0.2 (github.com/google-agentic-commerce/a2a-x402, `spec/v0.2`, read
 *   2026-11-25): the same objects in a task message's metadata under `x402.payment.required`,
 *   `x402.payment.payload`, `x402.payment.status` and `x402.payment.receipts`, in a task at
 *   `input-required`, activated by the `X-A2A-Extensions` header naming its URI.
 *
 * Every payment asks (R2X8): the requirements become one question naming the payee and the amount,
 * and only a yes bound to exactly those, by `x402YesHash`, lets the wallet sign. Only the test
 * networks `config/settings.ts` names are accepted, never a main network, only the `exact` scheme,
 * and never more than the settings' cap. What a server sends is outside text: it grants nothing.
 */
import { z } from "zod";
import type { JsonObject } from "../control-plane/types";
import { canonicalJson } from "./jcs";

export const x402Headers = {
  required: "PAYMENT-REQUIRED",
  signature: "PAYMENT-SIGNATURE",
  response: "PAYMENT-RESPONSE",
} as const;

/**
 * A2A's x402 extension, v0.2: its message metadata keys. Its URI and the `X-A2A-Extensions`
 * header that activates it are wire facts of the `a2a` adapter, which names them once a wallet
 * lets this be wired (`adapters/agent-peers/a2a/`).
 */
export const a2aX402 = {
  keys: {
    status: "x402.payment.status",
    required: "x402.payment.required",
    payload: "x402.payment.payload",
    receipts: "x402.payment.receipts",
    error: "x402.payment.error",
  },
} as const;

/** What a payment may be, as the settings say (`agentProtocols.x402`). */
export interface X402Policy {
  readonly testNetworks: readonly string[];
  readonly schemes: readonly string[];
  readonly maxAtomicUnits: number;
  readonly maxTimeoutSeconds: number;
  readonly maxRequiredBytes: number;
}

const atomicUnits = z.string().regex(/^[0-9]{1,30}$/u);

const requirementSchema = z.object({
  scheme: z.string().min(1).max(40),
  network: z.string().regex(/^[a-z0-9-]{3,8}:[A-Za-z0-9_-]{1,64}$/u),
  amount: atomicUnits,
  asset: z.string().min(1).max(128),
  payTo: z.string().min(1).max(128),
  maxTimeoutSeconds: z.number().int().positive(),
  extra: z.record(z.string(), z.json()).optional(),
});
export type X402Requirement = z.infer<typeof requirementSchema>;

const resourceSchema = z.object({
  url: z.url().max(2048),
  description: z.string().max(500).optional(),
  mimeType: z.string().max(100).optional(),
});

const requiredSchema = z.object({
  x402Version: z.literal(2),
  error: z.string().max(500).optional(),
  resource: resourceSchema,
  accepts: z.array(requirementSchema).min(1).max(20),
});
export type X402Required = z.infer<typeof requiredSchema>;

const settlementSchema = z.object({
  success: z.boolean(),
  errorReason: z.string().max(200).optional(),
  transaction: z.string().max(200),
  network: z.string().max(80),
  amount: atomicUnits.optional(),
});
export type X402Settlement = z.infer<typeof settlementSchema>;

function fromBase64(text: string): string | undefined {
  try {
    const standard = text.trim().replaceAll("-", "+").replaceAll("_", "/");
    const binary = atob(
      standard.padEnd(Math.ceil(standard.length / 4) * 4, "=")
    );
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(binary, (char) => char.codePointAt(0) ?? 0)
    );
  } catch {
    return undefined;
  }
}

function toBase64(text: string) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCodePoint(byte);
  return btoa(binary);
}

/** A header's base64 JSON through `schema`; undefined when it is not that. */
function headerJson<T extends z.ZodType>(
  schema: T,
  header: string
): z.infer<T> | undefined {
  const text = fromBase64(header);
  if (text === undefined) return undefined;
  try {
    const read = schema.safeParse(JSON.parse(text));
    return read.success ? read.data : undefined;
  } catch {
    return undefined;
  }
}

/** A `PAYMENT-REQUIRED` header's object, read as outside text; undefined when it is not one. */
export function readPaymentRequired(
  header: string | null,
  policy: Pick<X402Policy, "maxRequiredBytes">
): X402Required | undefined {
  if (header === null || header.length > policy.maxRequiredBytes) {
    return undefined;
  }
  return headerJson(requiredSchema, header);
}

/** A `PAYMENT-RESPONSE` header's settlement; undefined when it is not one. */
function readSettlement(header: string | null) {
  if (header === null || header.length > 8192) return undefined;
  return headerJson(settlementSchema, header);
}

export type X402Choice =
  | { readonly ok: true; readonly requirement: X402Requirement }
  | {
      readonly ok: false;
      /** Why none of the server's options may be paid: each is outside the policy. */
      readonly why: "not_test_network" | "scheme" | "too_much" | "timeout";
    };

/**
 * The one option that may be paid: a test network, a scheme we take, no more than the cap, and a
 * window no longer than the settings allow; the cheapest of those. A main network never is.
 */
export function chooseRequirement(
  required: X402Required,
  policy: X402Policy
): X402Choice {
  const reasons: X402Choice[] = [];
  const fits = required.accepts.filter((option) => {
    if (!policy.testNetworks.includes(option.network)) {
      reasons.push({ ok: false, why: "not_test_network" });
      return false;
    }
    if (!policy.schemes.includes(option.scheme)) {
      reasons.push({ ok: false, why: "scheme" });
      return false;
    }
    if (BigInt(option.amount) > BigInt(policy.maxAtomicUnits)) {
      reasons.push({ ok: false, why: "too_much" });
      return false;
    }
    if (option.maxTimeoutSeconds > policy.maxTimeoutSeconds) {
      reasons.push({ ok: false, why: "timeout" });
      return false;
    }
    return true;
  });
  const [cheapest] = fits.toSorted((a, b) =>
    BigInt(a.amount) < BigInt(b.amount) ? -1 : 1
  );
  if (cheapest !== undefined) return { ok: true, requirement: cheapest };
  return reasons[0] ?? { ok: false, why: "not_test_network" };
}

/** The one question a payment asks, in plain words: who is paid, how much of what, for what. */
function x402Question(input: {
  readonly requirement: X402Requirement;
  readonly resource: string;
}) {
  const { requirement } = input;
  return `Pay ${requirement.amount} units of ${requirement.asset} to ${requirement.payTo} on the test network ${requirement.network}, for ${input.resource}? It is a test payment, with no real money.`;
}

/**
 * What a yes is bound to: the payee, the amount, the asset, the network, the scheme and the
 * resource, hashed by the caller's own sha256 (hex). A yes to other terms never signs.
 */
function x402YesText(input: {
  readonly requirement: X402Requirement;
  readonly resource: string;
}) {
  const { requirement } = input;
  return `x402-yes-v1\n${canonicalJson({
    payTo: requirement.payTo,
    amount: requirement.amount,
    asset: requirement.asset,
    network: requirement.network,
    scheme: requirement.scheme,
    resource: input.resource,
  })}`;
}

/** The `PAYMENT-SIGNATURE` header for a signed payment, as x402 v2 carries it. */
function paymentSignatureHeader(input: {
  readonly required: X402Required;
  readonly requirement: X402Requirement;
  /** The scheme's own signed payload, as the wallet made it. */
  readonly payload: JsonObject;
}) {
  const body: JsonObject = {
    x402Version: 2,
    resource: { url: input.required.resource.url },
    accepted: { ...input.requirement },
    payload: input.payload,
  };
  return toBase64(JSON.stringify(body));
}

/**
 * The signer a wallet adapter will be: given exactly the requirement the person said yes to, it
 * returns the scheme's signed payload. None exists, and none may until the founders give the
 * product a wallet (AGP11 as changed); tests use a fake that signs nothing real.
 */
export interface X402Wallet {
  readonly network: string;
  sign(requirement: X402Requirement, signal: AbortSignal): Promise<JsonObject>;
}

// A2A's x402 extension ---------------------------------------------------------------------------

type A2aX402Status =
  | "payment-required"
  | "payment-submitted"
  | "payment-rejected"
  | "payment-verified"
  | "payment-completed"
  | "payment-failed";

/** What another agent's message asks of us, by its x402 metadata, read as outside text. */
export function readA2aPaymentAsk(
  metadata: JsonObject | undefined
): X402Required | undefined {
  if (metadata?.[a2aX402.keys.status] !== "payment-required") return undefined;
  const read = requiredSchema.safeParse(metadata[a2aX402.keys.required]);
  return read.success ? read.data : undefined;
}

/** Our answer's metadata: the signed payload, or that the person said no. */
export function a2aPaymentAnswer(
  answer:
    | {
        readonly kind: "submitted";
        readonly required: X402Required;
        readonly requirement: X402Requirement;
        readonly payload: JsonObject;
      }
    | { readonly kind: "rejected" }
): JsonObject {
  const status: A2aX402Status =
    answer.kind === "submitted" ? "payment-submitted" : "payment-rejected";
  if (answer.kind === "rejected") return { [a2aX402.keys.status]: status };
  return {
    [a2aX402.keys.status]: status,
    [a2aX402.keys.payload]: {
      x402Version: 2,
      resource: { url: answer.required.resource.url },
      accepted: { ...answer.requirement },
      payload: answer.payload,
    },
  };
}

/** The receipts another agent's final message carries, once it says the payment completed. */
export function readA2aReceipts(metadata: JsonObject | undefined) {
  const status = metadata?.[a2aX402.keys.status];
  if (status !== "payment-completed" && status !== "payment-failed") {
    return undefined;
  }
  const receipts = z
    .array(settlementSchema)
    .max(10)
    .safeParse(metadata?.[a2aX402.keys.receipts]);
  return receipts.success
    ? { completed: status === "payment-completed", receipts: receipts.data }
    : undefined;
}

// The one way through ----------------------------------------------------------------------------

export type X402Outcome =
  /** The resource answered without asking for payment. */
  | { readonly kind: "free"; readonly status: number }
  /** It asked, and none of its options may be paid here. */
  | { readonly kind: "refused"; readonly why: string }
  /** It asked for one we may pay: the person's yes, bound to `yesHash`, comes first. */
  | {
      readonly kind: "ask";
      readonly question: string;
      readonly yesHash: string;
    }
  /** They said yes, and there is no wallet: nothing is signed (AGP11 as changed). */
  | { readonly kind: "off" }
  | {
      readonly kind: "paid" | "failed";
      readonly status: number;
      readonly settlement: X402Settlement | undefined;
    };

/**
 * One resource behind x402, asked once and, only on a yes bound to exactly its terms and only with
 * a wallet for its network, paid once. `send` makes the request (the composition's pinned egress
 * in a real wire, a fake in tests) and `digest` is sha256 in hex.
 */
export async function payX402(input: {
  readonly url: string;
  readonly policy: X402Policy;
  readonly wallet: X402Wallet | undefined;
  readonly digest: (text: string) => string;
  readonly send: (
    url: string,
    headers: Readonly<Record<string, string>>
  ) => Promise<{
    readonly status: number;
    readonly header: (name: string) => string | null;
  }>;
  /** The hash of what the person said yes to, from an earlier `ask`. */
  readonly yesHash?: string | undefined;
  readonly signal: AbortSignal;
}): Promise<X402Outcome> {
  const first = await input.send(input.url, {});
  if (first.status !== 402) return { kind: "free", status: first.status };
  const required = readPaymentRequired(
    first.header(x402Headers.required),
    input.policy
  );
  if (required === undefined) return { kind: "refused", why: "unreadable" };
  const choice = chooseRequirement(required, input.policy);
  if (!choice.ok) return { kind: "refused", why: choice.why };
  const terms = { requirement: choice.requirement, resource: input.url };
  const yesHash = input.digest(x402YesText(terms));
  if (input.yesHash !== yesHash) {
    return { kind: "ask", question: x402Question(terms), yesHash };
  }
  if (input.wallet?.network !== choice.requirement.network) {
    return { kind: "off" };
  }
  const payload = await input.wallet.sign(choice.requirement, input.signal);
  const paid = await input.send(input.url, {
    [x402Headers.signature]: paymentSignatureHeader({
      required,
      requirement: choice.requirement,
      payload,
    }),
  });
  const settlement = readSettlement(paid.header(x402Headers.response));
  return {
    kind: paid.status < 400 && settlement?.success === true ? "paid" : "failed",
    status: paid.status,
    settlement,
  };
}
