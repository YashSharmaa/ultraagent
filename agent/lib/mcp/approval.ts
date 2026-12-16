/**
 * The approval hook of every vetted MCP server's connection (HX87, AGB-p1-p2-1): Eve asks it before
 * each call of `<server>__<tool>`, and it answers from `mcpApprovalStatus` alone, so a server's own
 * hints (`toolAnnotations`) are never read. The market's `mcpConnections` switch is read as the gate
 * reads it, a group's turn is refused, a listed read runs, and anything else asks the person in
 * their own chat every time with its exact input shown. Only a person's own messaging turn reaches
 * a server (`personsOwnTurn`): a worker, a routine or an outside client is refused, and so is a
 * worker's session a person's answer reaches.
 */
import type { SessionContext } from "eve/context";
import type { ApprovalConfiguration } from "eve/tools/approval";
import { mcpApprovalStatus, mcpFeature } from "@core/control-plane/mcp";
import type { McpServer } from "@core/control-plane/mcp";
import { featureOn } from "@agent/lib/commerce/buyer";
import {
  inGroupChat,
  messagingAuthenticator,
  turnAttributes,
} from "@agent/lib/messaging/attributes";

/**
 * This turn's attributes where it is a person's own messaging turn in a session they started, and
 * nothing otherwise. `turnAttributes` alone reads the person from `current` or `initiator`, so it
 * also answers for a worker: one acting for them runs as the runtime with the person its initiator,
 * and their answer to a worker's question arrives as `current` while the worker stays the
 * initiator (`agent/lib/mode.ts`: a worker stays one whoever is answering it). Both are refused, so
 * a background job that has read outside pages never reaches a server, reads included.
 */
export function personsOwnTurn(auth: SessionContext["session"]["auth"]) {
  if (auth.current?.authenticator !== messagingAuthenticator) return undefined;
  const initiator = auth.initiator?.authenticator;
  if (initiator !== undefined && initiator !== messagingAuthenticator) {
    return undefined;
  }
  return turnAttributes(auth);
}

export function mcpApproval(
  serverName: string,
  server: McpServer
): ApprovalConfiguration {
  return {
    request: ({ session, toolName }) => {
      const turn = personsOwnTurn(session.auth);
      if (turn === undefined) return "denied";
      return mcpApprovalStatus({
        serverName,
        server,
        toolName,
        featureOn: featureOn(turn.market, mcpFeature),
        inGroup: inGroupChat(session.auth),
      });
    },
    // The server, the tool and every value it would send, as the person is asked.
    prompt: ({ toolName, input }) =>
      [
        server.description,
        `Tool: ${toolName}`,
        `Sends: ${JSON.stringify(input)}`,
      ].join("\n"),
  };
}
