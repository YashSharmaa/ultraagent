import { registeredTool } from "../lib/tool-results";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import { authenticatorCodeFor, readVaultItem } from "@db/services/vault";
import { fillNativeOneTimeCode } from "../lib/autofill/native";
import { answeredHolding, holdForAnswer } from "../lib/commit";
import { browserWork } from "../lib/session";
import { standingBrowser } from "../lib/standing";
import { requireWorkerScope } from "../lib/access";
import { toolWords } from "@agent/lib/registry/define";

const fillCodeFromVaultWords = toolWords("tool/fill-code-from-vault");

const inputSchema = z.object({
  browserSessionId: z.string().trim().min(1).max(500),
  candidateId: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe(fillCodeFromVaultWords.parameter("candidateId")),
  site: z
    .string()
    .trim()
    .max(253)
    .optional()
    .describe(fillCodeFromVaultWords.parameter("site")),
});

const outputSchema = z.object({
  filledFields: z.number().int().nonnegative(),
  origin: z.string(),
  success: z.literal(true),
});

type CodeInput = z.infer<typeof inputSchema>;

/**
 * Asked every time, by the site's own name: the code signs them in there, in their name. The
 * site comes from the vault item itself, read here, so a model cannot name another one, and the
 * code is made later for the page's own frame and refused anywhere else (decision FN1).
 */
const codeGate: ApprovalPolicy<CodeInput> = async (context) => {
  const input = context.toolInput;
  if (!input?.candidateId) return "user-approval";
  let site: string;
  try {
    const scope = await requireWorkerScope(context);
    const item = await readVaultItem(scope, input.candidateId);
    if (item?.kind !== "totp") {
      return {
        type: "denied",
        reason:
          "That handle is not an authenticator. Call list_vault and use an item of kind totp for this site, or hand a code sent by text or email to them.",
      };
    }
    site = item.account.split(" · ")[0] ?? "";
  } catch {
    return "user-approval";
  }
  if (input.site !== site) {
    return {
      type: "denied",
      reason: `Send this again with site: "${site}", so they are asked about that site by name. Nothing was typed.`,
    };
  }
  // Asked by the site's name: the browser is kept for their answer (BA-HOLD-TIMEOUT, F05).
  await holdForAnswer(context, input.browserSessionId);
  return "user-approval";
};

export default registeredTool("tool/fill-code-from-vault", {
  inputSchema,
  outputSchema,
  approval: {
    request: codeGate,
    prompt: ({ input }) =>
      input.site
        ? `Okay to put in your authenticator code for ${input.site}? It signs you in there.`
        : "Okay to put in your saved authenticator code on this page?",
  },
  execute(input, context) {
    return browserWork(async () => {
      await answeredHolding(context, input.browserSessionId);
      // Where the browser stands, checked before a code is put in (BW40).
      const { scope, port, ctl } = await standingBrowser(
        context,
        input.browserSessionId
      );
      const debugEndpoint = await port.debugEndpoint(
        input.browserSessionId,
        ctl
      );
      const result = await fillNativeOneTimeCode({
        debugEndpoint,
        signal: context.abortSignal,
        async codeFor(origin) {
          const made = await authenticatorCodeFor(
            scope,
            input.candidateId,
            origin
          );
          if ("refused" in made) {
            throw new Error(
              made.refused === "other_site"
                ? `That authenticator is for ${made.site}, and this page is not on that site. Nothing was typed.`
                : "That authenticator could not be read. Hand the code page to them with hand_to_person (two_factor)."
            );
          }
          return made;
        },
      });
      return {
        filledFields: result.filledFields,
        origin: result.origin,
        success: true as const,
      };
    });
  },
});
