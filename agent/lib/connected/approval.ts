/**
 * A yes that names where something goes, as the vendor names it and never as a model does: a
 * Slack channel or person, a Notion page. A model could call a channel anything, so the name in
 * the question is read from the person's own account while the question is being made, under the
 * call's own id, and is gone once it has been asked. Where it cannot be read, the question says
 * so instead of guessing, and the yes is still bound to the exact id and words.
 */
import type { SessionContext } from "eve/context";
import type { z } from "zod";
import type { slotApproval } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";

type SlotApproval<TInput> = ReturnType<typeof slotApproval<TInput>>;

/** Names read for a question that has not been asked yet, by call id. Short-lived by design. */
const pendingNames = new Map<string, string>();
const pendingLimit = 500;

/** How long a name lookup may hold up a question. */
const lookupMs = 5000;

/** Whatever settles first: the name, or nothing once the time is up. */
function within<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
    }, ms);
  });
  return Promise.race([work, late]).finally(() => {
    clearTimeout(timer);
  });
}

export function namedApproval<TInput extends object>(
  schema: z.ZodType<TInput>,
  base: SlotApproval<TInput & { readonly where?: string | undefined }>,
  lookup: (
    input: TInput,
    context: Pick<SessionContext, "session"> & {
      readonly abortSignal: AbortSignal;
      readonly callId?: string;
    }
  ) => Promise<string | undefined>
) {
  return {
    request: async (args: Parameters<SlotApproval<TInput>["request"]>[0]) => {
      const outcome = await base.request(args);
      const { callId, session } = args;
      // Only a call that could run is worth naming: anything else is refused before it asks.
      const input = schema.safeParse(args.toolInput);
      if (input.success && callId) {
        const name = await within(
          lookup(input.data, {
            session,
            abortSignal: AbortSignal.timeout(lookupMs),
            callId,
          }),
          lookupMs
        ).catch((cause: unknown) => {
          logFailure("approval name", cause);
          return undefined;
        });
        if (name) {
          if (pendingNames.size >= pendingLimit) pendingNames.clear();
          pendingNames.set(callId, name);
        }
      }
      return outcome;
    },
    prompt: (args: { readonly callId: string; readonly input: TInput }) => {
      const where = pendingNames.get(args.callId);
      pendingNames.delete(args.callId);
      return base.prompt({
        callId: args.callId,
        input: { ...args.input, where },
      });
    },
  };
}
