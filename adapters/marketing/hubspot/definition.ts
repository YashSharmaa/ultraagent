import { defineAdapter, noFreeProbe } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createHubspotMarketingPort } from "./port";

/**
 * A person's own HubSpot marketing, read on demand with the same grant as their HubSpot CRM: their
 * lists and how each changed, their marketing emails and how each did, a period's results against
 * the one before, their campaigns with what each brought in, their forms and what people sent
 * through them; and an email draft made in their account only after their yes to its exact
 * name, subject, words and list. Nothing is sent, scheduled or published from here, and the token
 * holds no scope that could. Nothing read is kept here, and nothing is copied in bulk. HubSpot
 * keeps the records in the region of the person's own account; we choose nothing about that. Off
 * unless a market turns on `hubspotConnector` (decision WK1), and asked for only once the founders
 * add its scopes to the app (B2HSM2).
 *
 * HubSpot's terms for public apps bar using what an app reads to train a model except for that one
 * customer's own use. Nothing here learns from a record or keeps one.
 */
export const hubspotMarketingDefinition: AdapterFor<"marketing"> =
  defineAdapter({
    // A grant to use comes only from HubSpot's own connection, so without its client there is none.
    probe: noFreeProbe.oauthClient,
    requiredEnv: ["HUBSPOT_OAUTH_CLIENT_ID", "HUBSPOT_OAUTH_CLIENT_SECRET"],
    create: createHubspotMarketingPort,
    // Its own id beside the CRM's `hubspot`, in this folder (ids are one per adapter).
    family: "hubspot",
    handling: {
      adapterId: "hubspot-marketing",
      port: "marketing",
      vendor: {
        kind: "third-party",
        name: "HubSpot",
        legalEntity: "HubSpot, Inc.",
        parentJurisdiction: "US",
      },
      processing: { geo: "GLOBAL", scope: "global", enforcement: "none" },
      atRest: {
        geo: "GLOBAL",
        scope: "global",
        enforcement: "none",
        note: "The lists, emails, campaigns and form submissions stay in the person's own HubSpot account, in the data centre their account chose. Nothing read is kept here.",
      },
      metadata: { geo: "GLOBAL", scope: "global", enforcement: "none" },
      tlsTermination: { geo: "GLOBAL", scope: "global", enforcement: "none" },
      humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
      training: {
        usesContentByDefault: false,
        disabledBy: "not-applicable",
      },
      retention: {
        defaultContentDays: "until-deleted",
        zdr: { available: false, activeForUs: false, carveOuts: [] },
        metadataDays: "unknown",
      },
      dpa: { url: null, signed: false, transferMechanisms: [] },
      subProcessors: {
        listUrl: null,
        noticeDays: null,
        lastReviewed: "2026-11-21",
      },
      namedExceptions: [
        {
          id: "user-connector",
          covers: ["processing", "atRest", "metadata"],
          note: "The person connected their own account, and it stays where they keep it.",
        },
      ],
      features: { hubspotConnector: {}, hubspotMarketing: {} },
      evidence: [
        {
          claim:
            "A marketing email is created with POST /marketing/emails/2026-09, under marketing.email.write or content, with name, subject, content and to.contactIlsLists, and state, sendOnPublish and publishDate optional",
          url: "https://developers.hubspot.com/docs/api-reference/latest/marketing/marketing-emails/create-email",
          sourceType: "FP",
          retrieved: "2026-11-21",
        },
        {
          claim:
            "Publishing a marketing email by API needs Marketing Hub Enterprise and the marketing-email scope, which retrieves and sends; content reaches website pages, landing pages, marketing email and blogs",
          url: "https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/scopes",
          sourceType: "FP",
          retrieved: "2026-11-21",
        },
        {
          claim:
            "Campaigns on /marketing/campaigns/2026-09 need marketing.campaigns.read and Marketing Hub Professional or Enterprise; asset metrics come back for a startDate and endDate",
          url: "https://developers.hubspot.com/docs/api-reference/latest/marketing/campaigns/guide",
          sourceType: "FP",
          retrieved: "2026-11-21",
        },
        {
          claim:
            "Lists on /crm/lists/2026-09, searched by POST and read by id, with the size in additionalProperties.hs_list_size",
          url: "https://developers.hubspot.com/docs/api-reference/latest/crm/lists/guide",
          sourceType: "FP",
          retrieved: "2026-11-21",
        },
        {
          claim:
            "A list search answers lists, hasMore, offset and total; a list's size-and-edits-history/between takes startDate and endDate and answers sizeHistory (size, timestamp) and editHistory, under crm.lists.read",
          url: "https://developers.hubspot.com/docs/api-reference/latest/crm/lists/get-list-history",
          sourceType: "FP",
          retrieved: "2026-11-21",
        },
        {
          claim:
            "GET /marketing/emails/2026-09/statistics/list takes startTimestamp and endTimestamp and answers aggregate counters and the ids of the emails sent in that span; the email list takes updatedAfter, publishedAfter, publishedBefore, includeStats and the after cursor",
          url: "https://developers.hubspot.com/docs/api-reference/latest/marketing/marketing-emails/statistics/get-statistics",
          sourceType: "FP",
          retrieved: "2026-11-21",
        },
        {
          claim:
            "A campaign's reports/metrics takes startDate and endDate and answers sessions, newContactsFirstTouch, newContactsLastTouch and influencedContacts; its assets/{assetType} pages up to 100 with metrics only for a dated ask",
          url: "https://developers.hubspot.com/docs/api-reference/latest/marketing/campaigns/reports/get-metrics",
          sourceType: "FP",
          retrieved: "2026-11-21",
        },
        {
          claim:
            "Form submissions come newest first, 20 a page by default and 50 at most, with the after cursor, each with submittedAt, values and pageUrl",
          url: "https://developers.hubspot.com/docs/api-reference/legacy/marketing/forms/v1/get-form-integrations-v1-submissions-forms-form_guid",
          sourceType: "FP",
          retrieved: "2026-11-21",
        },
      ],
      reviewBy: "2027-02-06",
    },
  });
