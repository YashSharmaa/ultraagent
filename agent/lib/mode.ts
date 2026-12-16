import type { DynamicContext } from "eve";

interface AgentModeContext {
  readonly session: {
    readonly auth: Pick<
      DynamicContext["session"]["auth"],
      "current" | "initiator"
    >;
  };
}

/**
 * Who gets the interactive tools. It is a list on purpose: an authenticator nobody
 * thought about gets no tools at all, rather than the most.
 */
const interactiveAuthenticators: ReadonlySet<string> = new Set([
  "local-dev",
  "messaging",
  // A worker acting for the user. Its own tools are checked against that user.
  "runtime",
  "scheduled-input",
]);

function agentMode(authenticator: string | undefined) {
  if (authenticator === "task-worker") return "task-worker" as const;
  if (authenticator === "scheduled-worker") return "scheduled-worker" as const;
  if (authenticator === "scheduled-result") return "scheduled-report" as const;
  if (
    authenticator !== undefined &&
    interactiveAuthenticators.has(authenticator)
  ) {
    return "interactive" as const;
  }
  return "unknown" as const;
}

type AgentMode = ReturnType<typeof agentMode>;

function sessionAgentMode(auth: AgentModeContext["session"]["auth"]) {
  // A worker stays one whoever is answering it, a person with a yes included.
  if (auth.initiator?.authenticator === "task-worker") {
    return "task-worker" as const;
  }
  if (auth.initiator?.authenticator === "scheduled-worker") {
    return "scheduled-worker" as const;
  }
  const caller = auth.current ?? auth.initiator;
  return agentMode(caller?.authenticator);
}

export function resolveModeValue<
  const V extends Partial<Record<Exclude<AgentMode, "unknown">, unknown>>,
>(context: AgentModeContext, valueByMode: V): V[keyof V] | null {
  const mode = sessionAgentMode(context.session.auth);
  const value = mode === "unknown" ? undefined : valueByMode[mode];
  if (value === undefined) return null;
  // SAFETY: `value` was read from `valueByMode` under one of its own keys, so it
  // is one of V's property values.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Indexing a generic record by a key union cannot narrow to V[keyof V].
  return value as V[keyof V];
}
