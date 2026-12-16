import { defineHook, type HookContext } from "eve/hooks";
import { saveChat } from "@db/services/chats";
import { ensureScope } from "@db/services/scope";
import { claimSession } from "@db/services/sessions";
import { messagingAuthenticator } from "@agent/lib/messaging/attributes";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";

export default defineHook({
  events: {
    async "session.started"(_event, ctx) {
      await claimOwnedSession(ctx);
    },
    async "delivery.consumed"(_event, ctx) {
      // A hook runs in line, before the model. The older surfaces need this index on
      // every message. Our own channel keeps its conversations in its own tables, so
      // it pays for ownership once, when the session starts.
      if (
        ctx.session.auth.initiator?.authenticator === messagingAuthenticator
      ) {
        return;
      }
      const scope = await claimOwnedSession(ctx);
      if (!scope) return;

      await saveChat(scope, {
        channel: ctx.channel.kind,
        sessionId: ctx.session.id,
      });
    },
  },
});

async function claimOwnedSession(ctx: HookContext) {
  const initiator = ctx.session.auth.initiator;
  if (!initiator) return undefined;

  const scope = scopeFromPrincipal(initiator);
  await ensureScope(scope);
  await claimSession(scope, ctx.session.id);
  return scope;
}
