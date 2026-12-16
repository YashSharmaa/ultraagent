/**
 * The People API v1 over REST, read from its reference: `people.searchContacts`, which searches
 * the person's own contacts and not the "other contacts" Google collects from whoever wrote to
 * them. Google asks for a warm-up search with an empty query before the first real one, so a
 * cold cache does not come back empty; this sends one when the first answer is empty.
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

const apiRoot = "https://people.googleapis.com/v1";
const callLimitMs = 10_000;
const readMask = "names,emailAddresses,phoneNumbers";

const valueSchema = z.looseObject({ value: z.string().optional() });

const searchSchema = z.looseObject({
  results: z
    .array(
      z.looseObject({
        person: z
          .looseObject({
            names: z
              .array(z.looseObject({ displayName: z.string().optional() }))
              .default([]),
            emailAddresses: z.array(valueSchema).default([]),
            phoneNumbers: z.array(valueSchema).default([]),
          })
          .optional(),
      })
    )
    .default([]),
});

/** `people.connections.list`'s page: names, addresses and organisations, and no number (OWN2). */
const connectionsSchema = z.looseObject({
  connections: z
    .array(
      z.looseObject({
        resourceName: z.string().optional(),
        names: z
          .array(z.looseObject({ displayName: z.string().optional() }))
          .default([]),
        emailAddresses: z.array(valueSchema).default([]),
        organizations: z
          .array(z.looseObject({ name: z.string().optional() }))
          .default([]),
      })
    )
    .default([]),
  nextPageToken: z.string().optional(),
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

/** A 429, a rate's 403 and a 5xx carry Google's reason as a closed code, and no word (GRL3). */
async function errorOf(response: Response, now: number) {
  const failure = await vendorFailureOf(response, now);
  const limit = vendorLimitError(failure, "Google");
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
    `Google answered ${String(failure.status)}.`
  );
}

async function getOnce(
  deps: AdapterDeps,
  access: ConnectorAccess,
  path: string,
  ctl: Ctl
) {
  const response = await deps
    .fetch(`${apiRoot}/${path}`, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${access.accessToken}`,
      },
      signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]),
    })
    .catch((cause: unknown) => {
      throw new PortError("connector.unreachable", "Contacts did not answer.", {
        cause,
        retryable: true,
      });
    });
  if (!response.ok) throw await errorOf(response, deps.now());
  return response;
}

/** One page of every contact they keep, under `contacts.readonly` (OWN2). */
async function listPage(
  deps: AdapterDeps,
  access: ConnectorAccess,
  pageSize: number,
  pageToken: string | undefined,
  ctl: Ctl
) {
  const query = new URLSearchParams({
    personFields: "names,emailAddresses,organizations",
    pageSize: String(Math.min(1000, Math.max(1, pageSize))),
  });
  if (pageToken !== undefined) query.set("pageToken", pageToken);
  // A listing is a read, so it goes again on a limit, Google's own fault or no answer (GRL2).
  const response = await withVendorRetries(
    () =>
      getOnce(deps, access, `people/me/connections?${query.toString()}`, ctl),
    { ctl, now: deps.now, safety: "safe", policy: deps.vendorCalls }
  );
  // Read whole or not at all, never past the cap (RLY9, RLY53).
  const parsed = connectionsSchema.safeParse(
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
  return {
    contacts: parsed.data.connections.map((person, at): ContactListed => ({
      id: person.resourceName ?? `contact-${String(at)}`,
      name: person.names[0]?.displayName,
      emails: person.emailAddresses.flatMap(({ value }) => value ?? []),
      organization: person.organizations[0]?.name,
    })),
    next: parsed.data.nextPageToken,
  };
}

async function search(
  deps: AdapterDeps,
  access: ConnectorAccess,
  text: string,
  pageSize: number,
  ctl: Ctl
) {
  const query = new URLSearchParams({
    query: text,
    pageSize: String(pageSize),
    readMask,
  });
  // A search is a read, so it goes again on a limit, Google's own fault or no answer (GRL2).
  const response = await withVendorRetries(
    () =>
      getOnce(deps, access, `people:searchContacts?${query.toString()}`, ctl),
    { ctl, now: deps.now, safety: "safe", policy: deps.vendorCalls }
  );
  const parsed = searchSchema.safeParse(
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
  return parsed.data.results.flatMap(({ person }): ContactMatch[] =>
    person
      ? [
          {
            name: person.names[0]?.displayName,
            emails: person.emailAddresses.flatMap(({ value }) => value ?? []),
            phones: person.phoneNumbers.flatMap(({ value }) => value ?? []),
          },
        ]
      : []
  );
}

export function createGoogleContactsPort(deps: AdapterDeps): ContactsPort {
  return {
    async search({ access, text, pageSize }, ctl) {
      const found = await search(deps, access, text, pageSize, ctl);
      if (found.length > 0) return found;
      await search(deps, access, "", pageSize, ctl);
      return search(deps, access, text, pageSize, ctl);
    },
    list: ({ access, pageSize, pageToken }, ctl) =>
      listPage(deps, access, pageSize, pageToken, ctl),
  };
}
