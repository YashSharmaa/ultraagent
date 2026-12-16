import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { searchGoogleContacts } from "@agent/lib/google-workspace/contacts";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { accountField, onAccount } from "@agent/lib/google-workspace/accounts";
import { resolveConnectedTools } from "@agent/lib/tool-scope";
import { registeredTool } from "@agent/lib/registry/define";

export const contactsSearch = registeredTool("tool/contacts-search", {
  inputSchema: z.object({
    pageSize: z.number().int().min(1).max(20).default(10),
    query: z.string().min(1).max(200),
    account: accountField,
  }),
  async execute(input, ctx) {
    const found = await onAccount(input.account, () =>
      searchGoogleContacts(ctx, input.query, input.pageSize)
    );
    return asConnectorRead(ctx, JSON.stringify(found), {
      // Only what they keep themselves: this search reads their contacts and not what Google
      // collected from whoever wrote to them, so an address here can vouch for a recipient.
      records: found.contacts.flatMap((contact) =>
        contact.emails.concat(contact.phones)
      ),
    });
  },
});

export default defineDynamic((context) =>
  resolveConnectedTools(context, ["google"], {
    interactive: { "contacts-search": contactsSearch },
    "scheduled-worker": { "contacts-search": contactsSearch },
    // A connector worker reads their contacts and writes nothing (8A, CH9).
    "task-worker": { "contacts-search": contactsSearch },
  })
);
