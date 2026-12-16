import { always } from "eve/tools/approval";
import { z } from "zod";
import { agentAppsCopy } from "@config/copy";
import { db } from "@db";
import { grantsOf, revokeGrant } from "@db/services/oauth-grants";
import { featureOn } from "@agent/lib/commerce/buyer";
import { inGroupChat } from "@agent/lib/messaging/attributes";
import { mcpServerFeature } from "@agent/lib/mcp/served";
import { personsOwnTurn } from "@agent/lib/mcp/approval";
import { connectionOwner } from "@agent/lib/google-workspace/client";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { toolWords } from "@agent/lib/registry/define";
import { defineDynamic, registeredTool } from "@agent/lib/tools/define";

const agentAppDisconnectWords = toolWords("tool/agent-app-disconnect");

type SessionAuth = Parameters<typeof personsOwnTurn>[0];

/**
 * Whose apps these are: the person, on their own turn in their own chat, never a group's, where
 * the switch is on (read as the gate reads a feature).
 */
function ownerOf(auth: SessionAuth) {
  const turn = personsOwnTurn(auth);
  if (turn === undefined || inGroupChat(auth)) return undefined;
  if (!featureOn(turn.market, mcpServerFeature)) return undefined;
  return connectionOwner(auth);
}

/**
 * The AI apps connected to our MCP server for them (agent protocols, P3; AGB-p3-5): each by its
 * host, and since when. Their own record, nothing an app said: the name an app gives itself in its
 * metadata document is its own words, which any app that registers chooses, so it is never handed
 * to the model (the merge's cold check, 2026-11-26). The host is the client id's, an origin, and
 * the ids and dates are ours, so the row stays `own` (SCV-PV19's rule).
 */
export const agentApps = registeredTool("tool/agent-apps", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  async execute(_input, context) {
    const userId = ownerOf(context.session.auth);
    if (!userId) {
      return { apps: [], note: "This only works for the person themselves." };
    }
    const grants = await grantsOf(db, userId, new Date());
    return {
      apps: grants.map((grant) => ({
        app: grant.grantId,
        address: grant.clientHost,
        since: grant.since.toISOString().slice(0, 10),
      })),
    };
  },
});

/**
 * Disconnecting one: its access ends at once, and what it handed over stays in this chat as their
 * own routines. They are asked first, with the app named.
 */
export const agentAppDisconnect = registeredTool("tool/agent-app-disconnect", {
  availableInSubagents: false,
  inputSchema: z.object({
    app: z
      .string()
      .regex(/^[0-9a-f-]{36}$/u)
      .describe(agentAppDisconnectWords.parameter("app")),
  }),
  approval: {
    request: always(),
    prompt: () =>
      "Okay to disconnect that app? It won't be able to hand me anything after this.",
  },
  async execute(input, context) {
    const userId = ownerOf(context.session.auth);
    if (!userId) {
      return {
        disconnected: false,
        message: "This only works for the person themselves.",
      };
    }
    const grant = (await grantsOf(db, userId, new Date())).find(
      (one) => one.grantId === input.app
    );
    if (!grant) {
      return {
        disconnected: false,
        message: "No app of theirs has that id. Look again with agent-apps.",
      };
    }
    const done = await revokeGrant(db, { userId, grantId: grant.grantId });
    return done
      ? {
          disconnected: true,
          message: agentAppsCopy.disconnected.replaceAll(
            "{{host}}",
            grant.clientHost
          ),
        }
      : { disconnected: false, message: "That app was already disconnected." };
  },
});

export default defineDynamic(async (context) =>
  resolveModeTools(context, {
    interactive: {
      "agent-apps": agentApps,
      "agent-app-disconnect": agentAppDisconnect,
    },
  })
);
