import type { SessionContext } from "eve/context";
import {
  defineMemoryProvider,
  type MemoryOperationContext,
  type MemoryScopeContext,
} from "eve/memory";
import { z } from "zod";
import { withCodedFailure, withoutNul } from "@agent/lib/coded-failure";
import {
  incognitoOn,
  personalMemoryOff,
} from "@agent/lib/messaging/attributes";
import {
  memoryConsentAsking,
  memoryConsentGate,
  noteHealthConsent,
} from "@agent/lib/messaging/health";
import { savedWords } from "@agent/lib/messaging/taint";
import { noteKeepOutSaid } from "@agent/lib/messaging/keep-out";
import { logFailure } from "@agent/lib/messaging/trace";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import {
  patchUserProfile,
  readKeepOut,
  readUserProfile,
} from "@db/services/user-profile";
import type { AccessScope } from "@shared/identity/access-scope";
import {
  hasUserProfileValues,
  userProfilePatchSchema,
  userProfileSchema,
} from "@shared/user-profile/schema";
import { resolveModeValue } from "../lib/mode";
import { registeredTool } from "@agent/lib/registry/define";
import { registeredMemory } from "@agent/lib/registry/definitions";
import {
  keptOutLine,
  recalledMessage,
  recallSession,
} from "@agent/lib/memory/recall-words";

function resolvePersonalInfoAccessScope(
  context: Pick<MemoryScopeContext | SessionContext, "session">
): AccessScope | null {
  const caller = [
    context.session.auth.current,
    context.session.auth.initiator,
  ].find((principal) => {
    if (principal?.principalType !== "user") return false;
    return z.string().safeParse(principal.attributes.workspaceId).success;
  });

  return caller ? scopeFromPrincipal(caller) : null;
}

async function recallUserProfile(context: MemoryOperationContext) {
  const scope = resolvePersonalInfoAccessScope(context);
  if (!scope) return null;

  // What they said this turn about their terms is kept first, in code (AE40). A read that fails
  // costs this turn's reminder only, since every card and the last fence read them again (AE45).
  await noteKeepOutSaid({ auth: context.session.auth, scope }).catch(
    (cause: unknown) => {
      logFailure("keep-out said", cause);
    }
  );
  const [profile, rules] = await Promise.all([
    withCodedFailure(() => readUserProfile(scope)),
    readKeepOut(scope).catch(() => []),
  ]);
  // Every word of ours is a `note/memory.*` seed's, their values in its slots, through the door and
  // on the ledger for their conversation first (the cold check on batch 7b, PRG256).
  const { prompts, ledger } = await recallSession(context.session.auth);
  const kept = keptOutLine(prompts, rules, Date.now());
  if (!hasUserProfileValues(profile) && kept === undefined) return null;

  return {
    messages: [
      ...(hasUserProfileValues(profile)
        ? [
            await recalledMessage(
              "user-profile",
              prompts.text("note/memory.personal-info.profile", {
                profile: JSON.stringify(profile),
              }),
              ledger
            ),
          ]
        : []),
      ...(kept === undefined
        ? []
        : [await recalledMessage("keep-out", kept, ledger)]),
    ],
  };
}

// Its description is its seed's as deployed (`memory/personal-info`).
export default registeredMemory("memory/personal-info", {
  namespace: "personal-info-v1",
  provider: defineMemoryProvider({
    recall: {
      "turn.started": recallUserProfile,
    },
    async tools(context) {
      const current = context.session.auth.current;
      if (
        current?.principalType !== "user" ||
        resolveModeValue(context, { interactive: true }) !== true
      ) {
        return null;
      }

      const scope = scopeFromPrincipal(current);
      // In incognito nothing new is kept (RR13): a field can still be cleared, and none is set.
      const keeps = !incognitoOn(context.session.auth);
      return {
        update: registeredTool("tool/personal-info.update", {
          inputSchema: userProfilePatchSchema,
          outputSchema: z.union([
            userProfileSchema,
            z.strictObject({
              refused: z.literal("incognito"),
              say: z.string(),
            }),
          ]),
          // Read after reading something else, saving is what a planted line is after.
          approval: {
            request: memoryConsentGate(savedWords),
            prompt: memoryConsentAsking(savedWords),
          },
          execute: async (input, ctx) => {
            if (
              !keeps &&
              Object.values(input).some((value) => value !== null)
            ) {
              return {
                refused: "incognito" as const,
                say: "Incognito is on, so this is not kept. Only removing a field works now.",
              };
            }
            await noteHealthConsent(ctx.session.auth, savedWords(input));
            return withCodedFailure(() =>
              patchUserProfile(scope, withoutNul(input))
            );
          },
        }),
      };
    },
  }),
  scope(context) {
    if (personalMemoryOff(context.session.auth)) return null;
    const scope = resolvePersonalInfoAccessScope(context)?.workspaceId ?? null;
    return resolveModeValue(context, {
      interactive: scope,
      "scheduled-worker": scope,
    });
  },
});
