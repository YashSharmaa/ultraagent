/**
 * Whether a tool's precondition holds for this person now, read before a model call so a tool
 * they cannot use stays off the request (decision IC2): what is carried or kept, the providers they
 * connected (TOOL-OFFER.b), and the abilities our clients can ask a vendor for (TOOL-OFFER.a). A
 * model call never waits on this: a read that fails or is slow counts as yes, so what cannot be
 * read is offered. These gates are for relevance: safety stays with the gate on every call.
 */
import type { DynamicContext } from "eve";
import { calls } from "eve/events";
import type { DynamicToolSet } from "eve/tools";
import { productionComposition } from "@compose/production";
import type {
  ConnectorAbility,
  ConnectorProvider,
} from "@core/ports/connector";
import { appStatesOf } from "@db/services/app-connections";
import { connectedProvidersOf } from "@db/services/connectors";
import { connectionOwner } from "@agent/lib/google-workspace/client";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { resolveModeValue } from "@agent/lib/mode";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { resolveModeTools, turnToolGrant } from "@agent/lib/turn-tools";

const readWithinMs = 250;

/** What a read says, or undefined when it failed or did not answer in time. */
async function readOrUnknown<T>(read: () => Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
    }, readWithinMs);
    timer.unref();
  });
  try {
    return await Promise.race([read().catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A yes-or-no precondition, read within the time a model call allows: unknown is yes. */
export async function holdsOrUnknown(read: () => Promise<boolean>) {
  return (await readOrUnknown(read)) ?? true;
}

type DefinitionContext = Pick<DynamicContext, "memo" | "session" | "turn">;

/**
 * The providers this person has an account row at, in any state, so a lapsed one keeps its
 * reconnect message, and an Outlook the connection service holds as `app:outlook` (OLK2): read once
 * a turn (TOOL-OFFER.b). A person's own turn reads it, and not a group's or a crisis pause's, whose
 * grant holds none of these tools; so does a job's worker and a routine, the readers that work for
 * them with no one to connect anything (OLK21, as SXS2-P1-7 did for a worker alone): a worker that
 * held Outlook's tools for someone who uses Gmail wrote "I couldn't find out: Outlook is not
 * connected." on acceptance run 58, and one holding Gmail's would have said the same of Gmail to
 * the founders, whose Outlook the service holds. Unknown, a read that failed or was slow, or anyone
 * else's session, is undefined, and undefined offers every provider, as before. A connect
 * mid-session shows on the next turn, which reads again.
 */
export async function connectedProviders(
  context: DefinitionContext
): Promise<ReadonlySet<string> | undefined> {
  const { auth } = context.session;
  const reader = resolveModeValue(context, {
    interactive: "turn",
    "task-worker": "worker",
    "scheduled-worker": "worker",
  });
  if (reader === null) return undefined;
  if (reader === "turn") {
    if (turnAttributes(auth) === undefined) return undefined;
    // A group's call and a crisis pause hold only their own few tools, whatever is connected.
    if (turnToolGrant(auth).only !== undefined) return undefined;
  }
  const userId = connectionOwner(auth);
  if (userId === undefined || userId === "") return undefined;
  const providers = await context.memo(
    ["connected-providers", context.turn?.id ?? null],
    async () =>
      (await readOrUnknown(async () => [
        ...(await connectedProvidersOf(userId)),
        ...(await heldAppsOf(userId)),
      ])) ?? null
  );
  return providers === null ? undefined : new Set(providers);
}

/**
 * The apps the connection service holds for them whose tools are ours (OLK2), as `app:<app>`: an
 * Outlook active or needing connecting again, so its reconnect line rides as a lapsed grant's does.
 * A read that fails adds none, so it never turns the providers read above into an unknown.
 */
async function heldAppsOf(userId: string) {
  const states = await appStatesOf(userId).catch(() => undefined);
  const state = states?.get("outlook");
  return state === "active" || state === "reconnect" ? ["app:outlook"] : [];
}

/**
 * Whether a provider's tools ride on this call: unknown offers them. A provider is ours by its id,
 * or an app the connection service holds as `app:<app>` (OLK2).
 */
export function offersProvider(
  connected: ReadonlySet<string> | undefined,
  providers: readonly string[]
) {
  return (
    connected === undefined ||
    providers.some((provider) => connected.has(provider))
  );
}

/**
 * A provider's tool file for one call: its maps only for someone with a row at one of `providers`
 * (TOOL-OFFER.b), a job's worker's and a routine's as well as a chat's (OLK21, SXS2-P1-7). The
 * connect, accounts and disconnect tools are in a file of their own, offered to everyone.
 */
export async function resolveConnectedTools(
  context: DefinitionContext,
  providers: readonly string[],
  toolsByMode: Parameters<typeof resolveModeTools>[1]
) {
  const offered = offersProvider(await connectedProviders(context), providers);
  return resolveModeTools(
    context,
    offered
      ? toolsByMode
      : {
          ...toolsByMode,
          interactive: undefined,
          "task-worker": undefined,
          "scheduled-worker": undefined,
        }
  );
}

/**
 * A tool map kept to the tools whose ability our client can ask for (TOOL-OFFER.a), by each tool's
 * ability in `abilityOf`. Unknown keeps every tool, and so does a tool with no ability listed.
 */
export function askableTools(
  tools: DynamicToolSet,
  abilityOf: Readonly<Record<string, ConnectorAbility>>,
  unaskable: ReadonlySet<ConnectorAbility> | undefined
): DynamicToolSet {
  if (unaskable === undefined) return tools;
  return Object.fromEntries(
    Object.entries(tools).filter(([name]) => {
      const ability = abilityOf[name];
      return ability === undefined || !unaskable.has(ability);
    })
  );
}

/** A market's unaskable abilities at one provider, and until when that reading stands. */
interface UnaskableReading {
  readonly abilities: ReadonlySet<ConnectorAbility> | undefined;
  readonly until: number;
}

/**
 * Read once a process for each market and provider, since only a deploy that adds a scope changes
 * them (`GOOGLE_OAUTH_ADDED_SCOPES`, decision WA2). A failed read is read again ten minutes on, so
 * a market whose connector is closed asks the gate once in a while, not once a turn.
 */
const unaskableRead = new Map<string, UnaskableReading>();
const unknownForMs = 10 * 60_000;

/**
 * The abilities our client at a provider cannot ask for yet (WA2): a tool behind one fails on
 * every call with "not added yet", so it stays off the request for everyone until the founders add
 * its scope, and comes back by itself once they have (TOOL-OFFER.a). It asks the gated port with no
 * trace, so no span a turn, and undefined, unknown, offers everything.
 */
export async function unaskableAbilities(
  context: Pick<DynamicContext, "session">,
  provider: ConnectorProvider
): Promise<ReadonlySet<ConnectorAbility> | undefined> {
  const routing = await readOrUnknown(() =>
    resolveTurnRouting(context.session.auth)
  );
  if (routing === undefined) return undefined;
  return unaskableAt(routing.market, provider, {
    asDeployment: routing.asDeployment,
    correlationHash: routing.correlationHash,
  });
}

/**
 * The same reading for a market alone, where no turn's routing is at hand: a job's row names its
 * market, and what its accounts are said to hold follows what their tools can ask (OWN62).
 */
export async function unaskableAt(
  market: string,
  provider: ConnectorProvider,
  routing: {
    readonly asDeployment?: boolean | undefined;
    readonly correlationHash?: string | undefined;
  } = {}
): Promise<ReadonlySet<ConnectorAbility> | undefined> {
  const key = `${market}\u0000${provider}`;
  const now = Date.now();
  const held = unaskableRead.get(key);
  if (held !== undefined && held.until > now) return held.abilities;
  const abilities = await readOrUnknown(async () => {
    const stack = productionComposition.stackFor(market, {
      asDeployment: routing.asDeployment ?? false,
    });
    const waiting = await stack.connectorFor(provider).unaskable?.({
      market,
      signal: AbortSignal.timeout(readWithinMs),
      correlationHash: routing.correlationHash,
    });
    return new Set(waiting ?? []);
  });
  unaskableRead.set(key, {
    abilities,
    until:
      abilities === undefined ? now + unknownForMs : Number.POSITIVE_INFINITY,
  });
  return abilities;
}

/**
 * Whether this person holds anything a tool file's follow-up tools act on, as trips and circles
 * read theirs (field round 2, decision F2X3): a turn with none carries the tools that start
 * something (find, quote, follow), not the ones that place, track, change or cancel what was
 * started, which keeps every route's room under the compaction line (XI2, EQ91). It is read once a
 * turn and again after each completed call of `after`, so a quote kept a step ago brings its place
 * on the next step, keyed as eve's own example keys a read on the view. Unlike the reads above, a read that fails is no: it costs that call the follow-ups, never the
 * room. A worker's or a routine's call, which has no turn of a person, holds them all.
 */
export async function holdsAnyOf(
  context: DefinitionContext & Partial<Pick<DynamicContext, "view">>,
  key: string,
  read: (userId: string) => Promise<boolean>,
  after: readonly string[] = []
): Promise<boolean> {
  if (turnAttributes(context.session.auth) === undefined) return true;
  const userId = connectionOwner(context.session.auth);
  if (userId === undefined || userId === "") return false;
  const last =
    after.length === 0 || context.view === undefined
      ? null
      : (calls(context.view, { kind: "tool" }).findLast(
          (call) => call.state === "completed" && after.includes(call.name)
        )?.callId ?? null);
  return context.memo([key, context.turn?.id ?? null, last], async () =>
    read(userId).catch(() => false)
  );
}

/**
 * As `resolveConnectedTools`, for a provider's further tools beside the ones it already has
 * (Teams beside Outlook, marketing beside the CRM; decision B2L4): a person's own call carries them
 * only when their rows were read and name one of `providers`. A read that failed or was slow is
 * no, as a follow-up's is (`holdsAnyOf`, F2X3): it costs that call these tools, never the room. A
 * worker's and a routine's maps are as `resolveConnectedTools` gives them: only with a row there,
 * and every one when that cannot be read (OLK21).
 */
export async function resolveKnownConnectedTools(
  context: DefinitionContext & Partial<Pick<DynamicContext, "view">>,
  providers: readonly ConnectorProvider[],
  toolsByMode: Parameters<typeof resolveModeTools>[1]
) {
  if (turnAttributes(context.session.auth) === undefined) {
    return resolveConnectedTools(context, providers, toolsByMode);
  }
  const offered = await holdsAnyOf(
    context,
    `connected:${providers.join(",")}`,
    async () => {
      const connected = await connectedProviders(context);
      return connected !== undefined && offersProvider(connected, providers);
    }
  );
  return resolveModeTools(
    context,
    offered ? toolsByMode : { ...toolsByMode, interactive: undefined }
  );
}
