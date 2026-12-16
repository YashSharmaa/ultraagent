/**
 * The tools one model call may hold, read from what drives it and nothing else, so the same answer
 * holds on the wire and in the framework's own count. The route model drops the rest of a call's
 * tools on the wire. The framework counts every tool its definitions resolve to against the
 * compaction line, whatever the wire carries (decisions XI2 and EQ90), so a tool file that resolves
 * through `resolveModeTools` keeps a call's count to what that call may hold.
 *
 * It is read without a database, as each tool file's definition runs before every model call. What
 * a worker's or a routine's step narrows near its limits is read from the database, so it narrows
 * the wire only (`beforeWorkerStep`, `beforeRoutineStep`).
 */
import type { SessionContext } from "eve/context";
import type { SessionView } from "eve/events";
import type { DynamicToolSet } from "eve/tools";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import { groupTools } from "@core/groups/policy";
import { readParkedTool } from "@core/turn/tool-results";
import { featureOn } from "@agent/lib/commerce/buyer";
import { withRareToolsDeferred } from "@agent/lib/deferred-tools";
import { inGroupChat, turnAttributes } from "@agent/lib/messaging/attributes";
import { resolveModeValue } from "@agent/lib/mode";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";

type SessionAuth = SessionContext["session"]["auth"];

/**
 * The framework keeps a turn open for as long as a task of its session works, so a person's next
 * message would wait on it. These run as a worker's, in a session of its own, and never on a
 * person's turn.
 */
export const holdsATurnOpen: readonly string[] = [
  "run_browser",
  // A code job's machine, only ever a `code` worker's (decision HX40).
  "run_code",
  "eve__task_wait",
  "eve__task_cancel",
  // Reading on in a long result is a worker's: a person's turn keeps its tools few.
  readParkedTool,
];

/** What a call may hold: only `only` where it is given, and never anything in `without`. */
export interface ToolGrant {
  readonly only?: readonly string[] | undefined;
  readonly without?: readonly string[] | undefined;
}

/** The tools that make a file or page, and so follow the design skills (DSK1). */
const makesFiles: ReadonlySet<string> = new Set(["make_document", "make_page"]);

/** The design skills' loader. It returns skill text only, and reads nothing of anyone's. */
const skillLoader = "eve__skill";

/**
 * The grant for a call, from its session's caller:
 * - a worker holds what its task was granted, and can read on in a long result it was handed; one
 *   granted a tool that makes a file can load the design skills too;
 * - a turn during a crisis pause holds nothing, as its route has its tools off on every call and
 *   on a re-run (`resolveTurnRouting`);
 * - in a group the whole room reads the reply, so only a group's tools (decision GR4);
 * - any other turn, and a routine's run, holds everything but what would keep a turn open.
 */
/**
 * A worker that makes a file loads the design skill too, as the root turn does (FDX2): its grant
 * and every step's own tool list hold it (`beforeWorkerStep`).
 */
export function skillsFor(granted: readonly string[]): readonly string[] {
  return granted.some((tool) => makesFiles.has(tool)) ? [skillLoader] : [];
}

export function turnToolGrant(auth: SessionAuth): ToolGrant {
  const worker = taskWorkerIdentity(auth);
  if (worker) {
    const granted = worker.grantedTools;
    return { only: [...granted, ...skillsFor(granted), readParkedTool] };
  }
  if (turnAttributes(auth)?.crisis === true) return { only: [] };
  return inGroupChat(auth)
    ? { only: groupTools, without: holdsATurnOpen }
    : { without: holdsATurnOpen };
}

/** Whether a grant lets a call hold this tool. */
export function grantHolds(grant: ToolGrant, tool: string) {
  return (
    (grant.only === undefined || grant.only.includes(tool)) &&
    grant.without?.includes(tool) !== true
  );
}

/** A tool file's tools for one call: what its grant lets it hold, or nothing at all. */
export function offeredOnCall(
  auth: SessionAuth,
  tools: DynamicToolSet | null
): DynamicToolSet | null {
  if (tools === null) return null;
  const grant = turnToolGrant(auth);
  const held = Object.entries(tools).filter(([name]) =>
    grantHolds(grant, name)
  );
  if (held.length === Object.keys(tools).length) return tools;
  return held.length === 0 ? null : Object.fromEntries(held);
}

/**
 * A tool file's map kept to the tools whose row's switch is on in the turn's market as it runs
 * now, so a person who cannot use one carries none of its words against the compaction line
 * (decision MFI3). A row with no switch keeps its tool. The gated port still decides every call.
 */
export function withSwitchOn(
  market: string,
  tools: DynamicToolSet
): DynamicToolSet {
  return Object.fromEntries(
    Object.entries(tools).filter(([name]) => {
      const feature = toolEntryOf(controlPlane, name)?.feature;
      return feature === undefined || featureOn(market, feature);
    })
  );
}

/** A tool file's maps, by the mode its session runs in, as `resolveModeValue` takes them. */
type ToolMapsByMode = Readonly<
  Partial<
    Record<
      "interactive" | "scheduled-report" | "scheduled-worker" | "task-worker",
      DynamicToolSet
    >
  >
>;

/**
 * `resolveModeValue` for a tool file's maps, kept to what the call may hold: the one change a tool
 * file needs for the framework to count only what a call can use (decision EQ90).
 */
export function resolveModeTools(
  context: {
    readonly session: { readonly auth: SessionAuth };
    readonly view?: SessionView | undefined;
  },
  toolsByMode: ToolMapsByMode
): DynamicToolSet | null {
  const { auth } = context.session;
  const offered = offeredOnCall(
    auth,
    resolveModeValue(context, toolsByMode) ?? null
  );
  // A person's own turn, not a group's or a crisis pause's, leaves its rare tools to the
  // framework's catalog (plan O.3, F24; decision CSP2). A worker's and a routine's are as granted.
  const turn = turnAttributes(auth);
  if (
    offered === null ||
    turn === undefined ||
    resolveModeValue(context, { interactive: true }) !== true ||
    turnToolGrant(auth).only !== undefined
  ) {
    return offered;
  }
  return withRareToolsDeferred(offered, {
    market: turn.market,
    view: context.view,
    // They asked for a GIF in their own words: the GIF tool is in front of the model by its own
    // name on this turn, never left to the catalog (the hard-moment GIF line, decision PSV1).
    askedThisTurn: turn.gifAsked === true ? ["send_reaction_gif"] : [],
  });
}
