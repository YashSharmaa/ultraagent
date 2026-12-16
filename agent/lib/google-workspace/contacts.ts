import type { ToolContext } from "eve/tools";
import { withGoogleAuth } from "./client";

type Ctx = Pick<ToolContext, "session" | "abortSignal" | "callId">;

/** Their own contacts, which they keep themselves, so what comes back is theirs. */
export async function searchGoogleContacts(
  ctx: Ctx,
  query: string,
  pageSize: number
) {
  const contacts = await withGoogleAuth(
    ctx,
    "contacts",
    "contacts.read",
    (stack, access, ctl) =>
      stack.contacts.search({ access, text: query, pageSize }, ctl)
  );
  return {
    contacts: contacts.map((contact) => ({
      name: contact.name ?? null,
      emails: contact.emails,
      phones: contact.phones,
    })),
  };
}
