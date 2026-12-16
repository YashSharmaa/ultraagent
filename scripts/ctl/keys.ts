/**
 * `pnpm ctl keys` (decision GDB3): whether each vendor key the markets' stacks use today still
 * answers. The fresh-eyes audit of 2026-11-18 found the shared env file holding a dead key under its
 * name, while the doctor said "env ok", which meant present and nothing more.
 *
 * One free status call per key, as the adapter declares it in its own definition (`probe`, typed
 * in `core/ports/common.ts`): a models list, an account read, `getMe`. Nothing personal goes out,
 * each call gives up after a few seconds, and only names, adapters and outcomes are printed: never
 * a value, an address that holds one, or an error's own words. It is a command of its own, so the
 * doctor, and `pnpm check`'s `doctor --file-only`, never reach the network for it. A refused key
 * exits 1.
 */
import { resolveChain } from "@core/control-plane/chain";
import { ownEntry } from "@core/control-plane/decide";
import type { PolicyWorld } from "@core/control-plane/decide";
import type { DoctorReport } from "@core/control-plane/doctor";
import { channelIdSchema } from "@core/control-plane/types";
import type { AnyAdapterDefinition } from "@core/ports/catalog";
import type { CredentialProbe } from "@core/ports/common";
import { RefusedError } from "./errors";

export const keysUsage = `  keys [--json]                     One free status call per vendor key the markets' stacks use
                                    today: answered, refused, unreachable or no free probe. Names
                                    only. Exit 1 on a refused key. Not part of pnpm check`;

/** How long one status call may take before it counts as unreachable. */
const probeTimeoutMs = 5_000;

type KeyOutcome =
  | { readonly kind: "answered" }
  | { readonly kind: "refused"; readonly status: number }
  | { readonly kind: "unreachable"; readonly why: string }
  | { readonly kind: "no-probe"; readonly why: string };

interface KeyResult {
  /** The declared names the call proves: all that is printed of the key. */
  readonly names: readonly string[];
  readonly adapters: readonly string[];
  readonly outcome: KeyOutcome;
}

type StatusCall = Extract<CredentialProbe, { kind: "status-call" }>;

/** What a status call is, once `same-as` is followed: the read and whose env it is built from. */
type Resolved =
  | {
      readonly kind: "call";
      readonly probe: StatusCall;
      readonly owner: AnyAdapterDefinition;
    }
  | { readonly kind: "none"; readonly why: string };

/**
 * Every adapter a market that serves anyone today resolves, on any port and on each channel it
 * has on, in the order first met. Only what can serve: a missing key is the doctor's to name.
 */
function adaptersInUse(world: PolicyWorld, report: DoctorReport) {
  const used: string[] = [];
  const add = (adapter: string) => {
    if (!used.includes(adapter)) used.push(adapter);
  };
  for (const market of report.markets) {
    if (!market.served) continue;
    for (const resolution of market.ports) {
      for (const entry of resolution.chain) add(entry.adapter);
    }
    const config = ownEntry(world.plane.markets, market.market);
    for (const channel of channelIdSchema.options) {
      if (!config?.channels[channel]?.enabled) continue;
      const resolution = resolveChain(world, market.market, "channel", {
        betaAllowlisted: true,
        internalSubject: true,
        channel,
      });
      for (const entry of resolution.chain) add(entry.adapter);
    }
  }
  return used;
}

/** The read that proves this adapter's key, following `same-as` once. */
export function resolveProbe(
  definition: AnyAdapterDefinition,
  registry: readonly AnyAdapterDefinition[]
): Resolved {
  const probe = definition.probe;
  if (probe === undefined) {
    return { kind: "none", why: "its definition declares no probe." };
  }
  if (probe.kind === "none") return { kind: "none", why: probe.why };
  if (probe.kind === "status-call") {
    return { kind: "call", probe, owner: definition };
  }
  const owner = registry.find((other) => other.id === probe.adapter);
  if (owner?.probe?.kind !== "status-call") {
    return {
      kind: "none",
      why: `it names ${probe.adapter}'s probe, which is not a status call.`,
    };
  }
  return { kind: "call", probe: owner.probe, owner };
}

/** One status call, judged by its answer alone. Its body is never read. */
export async function callProbe(
  probe: StatusCall,
  env: Readonly<Record<string, string | undefined>>,
  fetcher: typeof fetch
): Promise<KeyOutcome> {
  let request;
  try {
    request = probe.request(env);
  } catch {
    return {
      kind: "no-probe",
      why: "its settings do not make a request it can send.",
    };
  }
  let answer: Response;
  try {
    answer = await fetcher(request.url, {
      method: "GET",
      headers: request.headers,
      // A redirect is not an answer, and the key goes nowhere it was not sent.
      redirect: "manual",
      signal: AbortSignal.timeout(probeTimeoutMs),
    });
  } catch (cause) {
    const timedOut =
      cause instanceof Error &&
      (cause.name === "TimeoutError" || cause.name === "AbortError");
    return {
      kind: "unreachable",
      why: timedOut
        ? `no answer in ${String(probeTimeoutMs / 1000)} s`
        : "could not connect",
    };
  }
  await answer.body?.cancel().catch(() => undefined);
  const { status } = answer;
  if (status >= 200 && status < 300) return { kind: "answered" };
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return { kind: "refused", status };
  }
  return { kind: "unreachable", why: `HTTP ${String(status)}` };
}

function outcomeText(outcome: KeyOutcome) {
  if (outcome.kind === "answered") return "answered";
  if (outcome.kind === "refused") {
    return `refused (HTTP ${String(outcome.status)})`;
  }
  if (outcome.kind === "unreachable") return `unreachable (${outcome.why})`;
  return `no free probe: ${outcome.why}`;
}

interface KeysContext {
  readonly registry: readonly AnyAdapterDefinition[];
  readonly readEnv: (name: string) => string | undefined;
  readonly print: (line: string) => void;
  readonly printError: (line: string) => void;
  readonly fetch?: typeof fetch;
}

/** The keys in use, each proved once, with every adapter that holds it. */
export async function checkKeys(
  context: KeysContext,
  inUse: readonly string[]
): Promise<readonly KeyResult[]> {
  const calls = new Map<
    string,
    { probe: StatusCall; owner: AnyAdapterDefinition; adapters: string[] }
  >();
  const results: KeyResult[] = [];
  for (const id of inUse) {
    const definition = context.registry.find((entry) => entry.id === id);
    if (definition === undefined || definition.requiredEnv.length === 0) {
      continue;
    }
    const resolved = resolveProbe(definition, context.registry);
    if (resolved.kind === "none") {
      results.push({
        names: definition.requiredEnv,
        adapters: [id],
        outcome: { kind: "no-probe", why: resolved.why },
      });
      continue;
    }
    const key = resolved.probe.proves.toSorted().join(",");
    const known = calls.get(key);
    if (known) known.adapters.push(id);
    else calls.set(key, { ...resolved, adapters: [id] });
  }
  const fetcher = context.fetch ?? fetch;
  const called = await Promise.all(
    [...calls.values()].map(async ({ probe, owner, adapters }) => {
      // The adapter's own declared names and nothing else, as compose hands them.
      const env = Object.fromEntries(
        [...owner.requiredEnv, ...owner.optionalEnv].map((name) => [
          name,
          context.readEnv(name),
        ])
      );
      return {
        names: probe.proves,
        adapters,
        outcome: await callProbe(probe, env, fetcher),
      };
    })
  );
  return [...called, ...results];
}

/** `pnpm ctl keys`. */
export async function runKeys(
  context: KeysContext,
  resolve: () => Promise<{ world: PolicyWorld; report: DoctorReport }>,
  options: { readonly json: boolean }
) {
  const { world, report } = await resolve();
  const results = await checkKeys(context, adaptersInUse(world, report));
  if (options.json) {
    context.print(JSON.stringify(results, null, 2));
  } else {
    for (const result of results) {
      const line = `key ${result.names.join(", ")} (${result.adapters.join(", ")}): ${outcomeText(result.outcome)}`;
      if (result.outcome.kind === "refused") context.printError(line);
      else context.print(line);
    }
    const count = (kind: KeyOutcome["kind"]) =>
      String(results.filter((result) => result.outcome.kind === kind).length);
    context.print(
      `keys: ${count("answered")} answered, ${count("refused")} refused, ${count("unreachable")} unreachable, ${count("no-probe")} with no free probe`
    );
  }
  const refused = results.filter((result) => result.outcome.kind === "refused");
  if (refused.length > 0) {
    throw new RefusedError(
      `Refused: ${refused.flatMap((result) => result.names).join(", ")}. Replace each in the env file, and check the shell does not set an old copy (pnpm ctl doctor names those).`
    );
  }
}
