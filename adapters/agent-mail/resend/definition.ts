import { defineAdapter } from "@core/ports/common";
import type { AdapterFor } from "@core/ports/catalog";
import { createResendMailPort } from "./port";

/**
 * Resend, for the agent's own address on our domain (decision AM2). It receives what people
 * forward and sends what they approve. Training and retention are recorded from its DPA, read on
 * 2026-11-25, by the founders' decision of that day (AMH14): it processes customer data only on
 * the customer's documented instructions, so content is not used to train (`false`, by contract);
 * its "Company Usage Data" clause, which it may use as a controller to improve the service, covers
 * usage data and not the content of mail. It keeps customer data for the agreement's term, a period
 * with no fixed number of days, so `no-fixed-limit`, and deletes it within 90 days of the
 * agreement's end. Neither is confirmed in writing by Resend. With no fixed limit, a person's words
 * reach it only from a market at `internal`, on the declared `open-retention` exception, which is
 * where the address is on (AMH10). Its region is the domain's: the default is the US, which is what this declares.
 * A sender is confirmed by the verdicts Resend's receiving server computes (`authentication`), and
 * `AGENT_MAIL_AUTHSERV_ID` names the `Authentication-Results` header to read for a mail without
 * them (AM10). A Gmail forward's ARC seal is checked against keys in DNS, and attachments and raw
 * messages are fetched by their signed links, never with our key (AM10, AM11). A mail that could
 * be the person's own message is proved from its raw message, by its own DKIM signature checked
 * against DNS or Resend's DMARC pass, since its DKIM verdict names no domain (EMC13).
 */
export const resendMailDefinition: AdapterFor<"agent-mail"> = defineAdapter({
  probe: {
    kind: "none",
    why: "A sending-only Resend key is refused every read, so no read tells a dead key from a narrow one.",
  },
  requiredEnv: ["RESEND_API_KEY", "RESEND_WEBHOOK_SECRET", "AGENT_MAIL_DOMAIN"],
  optionalEnv: ["AGENT_MAIL_AUTHSERV_ID"],
  create: createResendMailPort,
  handling: {
    adapterId: "resend",
    port: "agent-mail",
    vendor: {
      kind: "third-party",
      name: "Resend",
      legalEntity: "Resend, Inc.",
      parentJurisdiction: "US",
    },
    processing: {
      geo: "US",
      scope: "country",
      enforcement: "none",
      note: "A sending domain's region is set when it is added; the default is us-east-1. Which region this deployment's domain uses is not recorded here.",
    },
    atRest: {
      geo: "US",
      scope: "country",
      enforcement: "none",
      note: "Its data processing agreement (read 2026-11-25) keeps customer data for the agreement's term and deletes it within 90 days of its end. We keep only the facts filed from it.",
    },
    metadata: { geo: "US", scope: "country", enforcement: "none" },
    tlsTermination: { geo: "US", scope: "country", enforcement: "none" },
    humanAccess: { geo: "UNKNOWN", scope: "global", enforcement: "none" },
    training: {
      usesContentByDefault: false,
      disabledBy: "contract",
      contractRef:
        "Resend DPA (https://resend.com/legal/dpa, read 2026-11-25): customer data is processed only on the customer's documented instructions. Its 'Company Usage Data' clause covers usage data, not content.",
    },
    retention: {
      // The agreement's term, which has no fixed number of days; deleted within 90 days of its end.
      defaultContentDays: "no-fixed-limit",
      zdr: { available: false, activeForUs: false, carveOuts: [] },
      metadataDays: "unknown",
    },
    dpa: {
      url: "https://resend.com/legal/dpa",
      signed: false,
      transferMechanisms: [],
    },
    subProcessors: {
      listUrl: "https://resend.com/legal/subprocessors",
      noticeDays: null,
      lastReviewed: "2026-11-08",
    },
    namedExceptions: [
      {
        id: "open-retention",
        covers: ["retention"],
        // Printed word for word on /trust (am-close, AMH15): a kind of vendor, never its name, and
        // nothing of a retention its terms do not give. The addresses are guessable and the service
        // receives every mail sent to the domain, so it says that, and that the only addresses given
        // out on it are our own testers' (AMH21).
        note: "The mail service's data processing agreement keeps what it holds for the agreement's term, with no fixed number of days, and deletes it within 90 days of its end. Every address given out on its domain is one of our own testers', at status internal only, until a fixed period is recorded. It receives any mail sent to an address on that domain, whoever sends it, and holds the mail sent from those addresses.",
      },
    ],
    features: {
      agentEmail: {
        note: "Mail the person forwarded, fetched by id, and mail they approved, sent from our domain.",
      },
    },
    evidence: [
      {
        claim:
          "The DPA: customer data is processed only on the customer's documented instructions (no training on content; the 'Company Usage Data' clause covers usage data, not content), kept for the agreement's term and deleted within 90 days of its end. Read 2026-11-25",
        url: "https://resend.com/legal/dpa",
        sourceType: "FP",
        retrieved: "2026-11-25",
      },
      {
        claim:
          "Inbound mail arrives as an email.received webhook with metadata only; the body is fetched by id",
        url: "https://resend.com/docs/dashboard/receiving/introduction",
        sourceType: "FP",
        retrieved: "2026-11-08",
      },
      {
        claim:
          "Webhooks are signed with Svix headers, and sends take an Idempotency-Key",
        url: "https://resend.com/docs/dashboard/webhooks/verify-webhooks-requests",
        sourceType: "FP",
        retrieved: "2026-11-08",
      },
      {
        claim:
          "A domain's region is chosen when it is added, us-east-1 by default",
        url: "https://resend.com/docs/dashboard/domains/regions",
        sourceType: "FP",
        retrieved: "2026-11-08",
      },
      {
        claim:
          "A received email carries SPF, DKIM and DMARC verdicts its receiving server computed, the addresses it was forwarded for, a signed link to the raw message, and its attachments by id",
        url: "https://resend.com/docs/api-reference/emails/retrieve-received-email",
        sourceType: "FP",
        retrieved: "2026-11-09",
      },
      {
        claim:
          "An attachment of a received email is retrieved by id with a signed download_url that expires",
        url: "https://resend.com/docs/api-reference/emails/retrieve-received-email-attachment",
        sourceType: "FP",
        retrieved: "2026-11-09",
      },
    ],
    reviewBy: "2027-02-08",
  },
});
