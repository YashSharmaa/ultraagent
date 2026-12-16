/**
 * Outlook contacts on the person's own Microsoft account, through Microsoft Graph and our own client
 * (decision OWN68), read from Graph's reference "List contacts" (`GET /me/contacts`: `$top` up to
 * 1,000, `$select`, `@odata.nextLink` for the next page) and `$filter` with `startswith` on
 * `displayName`, retrieved 2026-11-30. It asks for names, addresses and the company alone, never a
 * number or a note, and needs `Contacts.Read`, which the founders add to the Entra app before any
 * link asks for it (`microsoft-oauth`'s `unaskable`). Nothing read is kept here.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import { answerCapOf, readAllJson } from "@core/ports/read-body";
import {
  vendorFailureOf,
  vendorLimitError,
  withVendorRetries,
} from "@core/ports/pacing";
import type { ConnectorAccess } from "@core/ports/connector";
import type {
  ContactListed,
  ContactMatch,
  ContactsPort,
} from "@core/ports/contacts";

const graphRoot = "https://graph.microsoft.com/v1.0/me";
const callLimitMs = 10_000;
/** What a contact is read as: who, their addresses and their company. */
const fields = "id,displayName,emailAddresses,companyName";

const contactSchema = z.looseObject({
  id: z.string().optional(),
  displayName: z.string().nullish(),
  emailAddresses: z
    .array(z.looseObject({ address: z.string().nullish() }))
    .nullish(),
  companyName: z.string().nullish(),
});

const pageSchema = z.looseObject({
  value: z.array(contactSchema).default([]),
  "@odata.nextLink": z.string().optional(),
});

/**
 * Contacts's answer past what one read takes (RLY9, RLY53): the call fails, and nothing of it
 * is kept.
 */
const tooLargeAnswer = {
  code: "connector.too_large",
  message: "Contacts's answer was more than one read takes.",
} as const;

/** An answer that broke off as it was read (RLY62): nothing of it is read. */
const brokeOff = {
  code: "connector.unreadable",
  message: "Contacts' answer broke off.",
} as const;

async function errorOf(response: Response, now: number) {
  const failure = await vendorFailureOf(response, now);
  const limit = vendorLimitError(failure, "Microsoft Graph");
  if (limit) return limit;
  if (failure.status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  if (failure.status === 403) {
    return new PortError(
      "connector.forbidden",
      "The account has not allowed this."
    );
  }
  return new PortError(
    "connector.status",
    `Microsoft Graph answered ${String(failure.status)}.`
  );
}

/** One read of contacts at a whole address, tried again on a limit or no answer (GRL2). */
async function page(
  deps: AdapterDeps,
  access: ConnectorAccess,
  url: string,
  ctl: Ctl
) {
  const response = await withVendorRetries(
    async () => {
      const answered = await deps
        .fetch(url, {
          headers: {
            accept: "application/json",
            authorization: `Bearer ${access.accessToken}`,
          },
          signal: AbortSignal.any([
            ctl.signal,
            AbortSignal.timeout(callLimitMs),
          ]),
        })
        .catch((cause: unknown) => {
          throw new PortError(
            "connector.unreachable",
            "Contacts did not answer.",
            { cause, retryable: true }
          );
        });
      if (!answered.ok) throw await errorOf(answered, deps.now());
      return answered;
    },
    { ctl, now: deps.now, safety: "safe", policy: deps.vendorCalls }
  );
  // Read whole or not at all, never past the cap (RLY9, RLY53).
  const parsed = pageSchema.safeParse(
    await readAllJson(
      response,
      answerCapOf(deps.vendorCalls),
      tooLargeAnswer,
      ctl.noteAnswerBytes,
      brokeOff
    )
  );
  if (!parsed.success) {
    throw new PortError(
      "connector.unreadable",
      "Contacts' answer did not parse."
    );
  }
  return parsed.data;
}

const emailsOf = (contact: z.infer<typeof contactSchema>) =>
  (contact.emailAddresses ?? []).flatMap(({ address }) =>
    address === undefined || address === null || address === "" ? [] : [address]
  );

/** A next page's address, only where it is Graph's own contacts listing. */
function nextOf(link: string | undefined) {
  if (link === undefined) return undefined;
  try {
    const url = new URL(link);
    return url.origin === new URL(graphRoot).origin &&
      url.pathname === "/v1.0/me/contacts"
      ? link
      : undefined;
  } catch {
    return undefined;
  }
}

export function createOutlookContactsPort(deps: AdapterDeps): ContactsPort {
  return {
    async search({ access, text, pageSize }, ctl) {
      const query = new URLSearchParams({
        $top: String(Math.min(50, Math.max(1, pageSize))),
        $select: fields,
      });
      const trimmed = text.trim();
      if (trimmed !== "") {
        query.set(
          "$filter",
          `startswith(displayName,'${trimmed.replaceAll("'", "''")}')`
        );
      }
      const found = await page(
        deps,
        access,
        `${graphRoot}/contacts?${query.toString()}`,
        ctl
      );
      return found.value.map((contact): ContactMatch => ({
        name: contact.displayName ?? undefined,
        emails: emailsOf(contact),
        phones: [],
      }));
    },
    async list({ access, pageSize, pageToken }, ctl) {
      const query = new URLSearchParams({
        $top: String(Math.min(1000, Math.max(1, pageSize))),
        $select: fields,
      });
      const url =
        nextOf(pageToken) ?? `${graphRoot}/contacts?${query.toString()}`;
      const found = await page(deps, access, url, ctl);
      return {
        contacts: found.value.map((contact, at): ContactListed => ({
          id: contact.id ?? `contact-${String(at)}`,
          name: contact.displayName ?? undefined,
          emails: emailsOf(contact),
          organization: contact.companyName ?? undefined,
        })),
        next: nextOf(found["@odata.nextLink"]),
      };
    },
  };
}
