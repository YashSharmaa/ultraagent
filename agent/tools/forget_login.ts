/**
 * "Forget my login for X" (F50, WANTED-011): a sign-in kept with "keep me signed in" goes by the
 * site they name, by the same delete /vault's button runs, and the reply names the hosts that
 * went. Offered only to someone who holds a kept sign-in, read once a turn, so it costs nobody
 * else a tool (decision IC2). It only ever takes away, so on their own turn it asks nothing; on a
 * turn that has read someone else's words it asks first unless their own words this turn say to
 * forget (SAF11), as automations-update asks for a delete. Each deletion is on the ledger by its
 * kind, never by its host.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import {
  forgetSignInsNamed,
  holdsKeptSignIns,
  keptSignInsOf,
} from "@db/services/vault";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { slotApproval } from "@agent/lib/messaging/taint";
import { auditLater } from "@agent/lib/messaging/trace";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { holdsOrUnknown } from "@agent/lib/tool-scope";
import { registeredTool } from "@agent/lib/registry/define";

/** Whose sign-ins: the person driving this turn, and nobody else. */
function ownerOf(auth: Parameters<typeof turnAttributes>[0]) {
  const turn = turnAttributes(auth);
  const principal = auth.current;
  if (!turn || !principal) return undefined;
  return { turn, scope: scopeFromPrincipal(principal) };
}

const forgetLoginInput = z.object({
  site: z.string().trim().min(1).max(300),
});

/** What they would say this turn for a forget to be theirs (SAF11). */
const forgetWords =
  /\b(?:forget|sign(?:ed)? (?:me )?out|log(?:ged)? (?:me )?out|logout|remove|delete|clear|drop|hatao|hata do|mitao)\b|हटा|मिटा/iu;

const forgetLogin = registeredTool("tool/forget-login", {
  availableInSubagents: false,
  inputSchema: forgetLoginInput,
  // A site named in a page or a mail does not show who decided to forget it (SAF11, H3).
  approval: slotApproval<z.infer<typeof forgetLoginInput>>("forget_login", {
    ask: (input, notes) =>
      `Okay to forget your kept sign-in for ${input.site}? ${notes}`.trim(),
    theirVerb: () => forgetWords,
  }),
  async execute(input, context) {
    const owner = ownerOf(context.session.auth);
    if (!owner) return { forgotten: [] };
    const gone = await forgetSignInsNamed(owner.scope, input.site, Date.now());
    // One ledger row per sign-in gone, by its kind and never by its host.
    const rows = gone.map(() => ({
      type: "vault.item_deleted" as const,
      actor: { kind: "user" as const },
      market: owner.turn.market,
      reasonCode: "signin_session",
    }));
    for (const row of rows) auditLater(row);
    if (gone.length === 0) {
      const kept = await keptSignInsOf(owner.scope, Date.now());
      return {
        forgotten: [],
        kept: kept.map(({ host }) => host),
        note: "No kept sign-in matched that site. Say which of kept they meant, or that there was none for it.",
      };
    }
    return {
      forgotten: gone,
      note: "Tell them in one line that each is forgotten, by its site, and that the next visit there asks them to sign in again.",
    };
  },
});

export default defineDynamic(async (context) => {
  const owner = ownerOf(context.session.auth);
  const any = await context.memo(
    ["kept-sign-ins", context.turn?.id ?? null],
    () =>
      holdsOrUnknown(async () =>
        owner
          ? // One that cannot be read now still offers the tool, so they can forget it (SAF1).
            await holdsKeptSignIns(owner.scope, Date.now())
          : false
      )
  );
  return any ? { forget_login: forgetLogin } : null;
});
