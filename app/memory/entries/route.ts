import { z } from "zod";
import {
  cameFromOurOwnPage,
  readFormPost,
  seeOther,
} from "@app/_lib/public-form";
import { readsAsHealthFact } from "@core/safety/health";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import {
  correctTheirEntry,
  deleteTheirEntry,
  identityOfPerson,
  longestPageEntry,
  memoryDayOf,
} from "@db/services/memory-page";
import { hasHealthConsent } from "@db/services/proactive";
import {
  requireRequestScope,
  UnauthenticatedError,
} from "@web/auth/request-scope";

const noStore = { "cache-control": "no-store, no-transform" };

const changeSchema = z.discriminatedUnion("intent", [
  z.strictObject({
    intent: z.literal("save"),
    document: z.string().min(1).max(200),
    index: z.coerce.number().int().min(0),
    text: z.string().trim().min(1).max(longestPageEntry),
  }),
  z.strictObject({
    intent: z.literal("delete"),
    document: z.string().min(1).max(200),
    index: z.coerce.number().int().min(0),
    // The delete button posts the form it is in, words and all, and they are not read.
    text: z.string().max(4096).optional(),
  }),
]);

const backTo = (done: string) => seeOther(`/memory?done=${done}#memory`);

/**
 * A change to one entry, from the memory page and from nowhere else (decision MS1). Only a
 * confirmed session's own scope is ever changed: the document named is matched against that
 * scope, so a key from another person's page changes nothing. Health information goes in only
 * after a yes in chat, the same rule the memory tools keep.
 */
export async function POST(request: Request) {
  if (!cameFromOurOwnPage(request)) return new Response(null, { status: 403 });
  const scope = await requireRequestScope().catch((cause: unknown) => {
    if (cause instanceof UnauthenticatedError) return undefined;
    throw cause;
  });
  if (!scope) return seeOther("/vault/expired");
  const form = await readFormPost(request);
  const change = changeSchema.safeParse(
    form ? Object.fromEntries(form.entries()) : {}
  );
  if (!change.success) return backTo("invalid");
  try {
    if (change.data.intent === "delete") {
      return backTo(
        await deleteTheirEntry(db, scope, {
          documentKey: change.data.document,
          index: change.data.index,
        })
      );
    }
    if (readsAsHealthFact(change.data.text)) {
      const { subjects } = await identityOfPerson(db, scope);
      const consented = await Promise.all(
        subjects.map((subject) => hasHealthConsent(db, subject))
      );
      if (!consented.some(Boolean)) return backTo("health");
    }
    return backTo(
      await correctTheirEntry(db, scope, {
        documentKey: change.data.document,
        index: change.data.index,
        text: change.data.text,
        // The old words stop holding on their own day (MEM-LOCAL-DAY).
        today: await memoryDayOf(db, scope, Date.now()),
      })
    );
  } catch (cause) {
    console.error(`[memory page] could not change: ${errorTagOf(cause)}`);
    return new Response(null, { status: 503, headers: noStore });
  }
}
