/**
 * Their own HubSpot marketing, on the same sign-in as their HubSpot CRM (B2HSM, DMKT): their lists
 * and how one changed, their marketing emails and how each did, a period's results against the one
 * before, their campaigns with what each holds and brought in, and their forms and what people sent
 * through them, read on demand, HubSpot's pages followed up to the limit asked, which the answer
 * names; and a marketing email made as a draft in their HubSpot only after their yes
 * to its exact name, subject, words and list. Nothing is ever sent, scheduled or published from
 * here: the token cannot, and the person sends it from HubSpot themselves. What a list, an email, a
 * campaign or a form says, and above all what someone typed into a form, was written by other
 * people, so it reaches a model through `read.ts` as data and never as an instruction. Off unless
 * the market turns on `hubspotConnector` and `hubspotMarketing`, and while the founders have not
 * added the scopes to the app (`HUBSPOT_OAUTH_ADDED_SCOPES`) no call is offered at all.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { ConnectorAbility } from "@core/ports/connector";
import { marketingReports } from "@core/ports/marketing";
import type {
  MarketingEmail,
  MarketingEmailStats,
  MarketingList,
} from "@core/ports/marketing";
import { connectorTextShown } from "@core/safety/connector-text";
import { namedApproval } from "@agent/lib/connected/approval";
import { withConnectedAccount } from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { slotApproval } from "@agent/lib/messaging/taint";
import {
  askableTools,
  resolveKnownConnectedTools,
  unaskableAbilities,
} from "@agent/lib/tool-scope";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const marketingReportWords = toolWords("tool/marketing-report");

const hubspot = "hubspot";
const dayPattern = /^\d{4}-\d{2}-\d{2}$/u;
const listIdPattern = /^\d{1,20}$/u;

/** A plan or a connection without that part, said plainly; anything else is the caller's. */
function planNote(cause: unknown) {
  if (cause instanceof PortError && cause.code === "connector.plan") {
    return { note: `${cause.message} Say so in a line.` };
  }
  throw cause;
}

const reportSchema = z.object({
  what: z.enum(marketingReports),
  id: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(marketingReportWords.parameter("id")),
  query: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe(marketingReportWords.parameter("query")),
  since: z
    .string()
    .regex(dayPattern)
    .optional()
    .describe(marketingReportWords.parameter("since")),
  until: z
    .string()
    .regex(dayPattern)
    .optional()
    .describe(marketingReportWords.parameter("until")),
  limit: z.number().int().min(1).max(200).default(20),
});

type ReportInput = z.infer<typeof reportSchema>;
type CallContext = Parameters<typeof withConnectedAccount>[0];

/** One count as a share of another, to four places, or null where either is missing. */
function share(part: number | undefined, whole: number | undefined) {
  return part === undefined || whole === undefined || whole <= 0
    ? null
    : Math.round((part / whole) * 10_000) / 10_000;
}

/** Each count as a share, worked out here from the vendor's counts: of delivered, bounces of sent. */
function ratesOf(stats: MarketingEmailStats | undefined) {
  if (stats === undefined) return null;
  return {
    opened: share(stats.opened, stats.delivered),
    clicked: share(stats.clicked, stats.delivered),
    unsubscribed: share(stats.unsubscribed, stats.delivered),
    bounced: share(stats.bounced, stats.sent),
  };
}

/** Where a read stopped: the cap it was asked for, and a line to say so when there were more. */
function capNote(limit: number, more: boolean) {
  return more
    ? {
        shownUpTo: limit,
        more: true,
        note: `There are more than these ${String(limit)}: say the answer stops there.`,
      }
    : { shownUpTo: limit, more: false };
}

function emailShown(email: MarketingEmail) {
  return {
    ...email,
    name: connectorTextShown(email.name, 200),
    subject: email.subject ? connectorTextShown(email.subject, 300) : null,
    state: email.state ?? null,
    publishedAt: email.publishedAt ?? null,
    updatedAt: email.updatedAt ?? null,
    stats: email.stats ?? null,
    rates: ratesOf(email.stats),
    url: email.url ?? null,
  };
}

function listShown(list: MarketingList) {
  return {
    ...list,
    name: connectorTextShown(list.name, 200),
    size: list.size ?? null,
    kind: list.kind ?? null,
    updatedAt: list.updatedAt ?? null,
    lastAddedAt: list.lastAddedAt ?? null,
    lastRemovedAt: list.lastRemovedAt ?? null,
  };
}

/** One read on their HubSpot, as the JSON a model is handed, with the ids a draft may name. */
async function reportOf(input: ReportInput, ctx: CallContext) {
  return withConnectedAccount(
    ctx,
    hubspot,
    "marketing",
    "marketing.read",
    async (stack, access, ctl) => {
      const since =
        input.since === undefined ? undefined : `${input.since}T00:00:00Z`;
      const until =
        input.until === undefined ? undefined : `${input.until}T23:59:59.999Z`;
      if (input.what === "lists" && input.id !== undefined) {
        const history = await stack.marketing.listHistory(
          { access, listId: input.id, since, until },
          ctl
        );
        return {
          shown: { ...history, list: listShown(history.list) },
          issued: [history.list.id],
        };
      }
      if (input.what === "lists") {
        const lists = await stack.marketing.lists(
          { access, query: input.query, maxResults: input.limit },
          ctl
        );
        return {
          shown: {
            lists: lists.items.map(listShown),
            ...capNote(input.limit, lists.more),
          },
          issued: lists.items.map(({ id }) => id),
        };
      }
      if (input.what === "emails") {
        const emails = await stack.marketing.emails(
          { access, since, maxResults: input.limit },
          ctl
        );
        return {
          shown: {
            emails: emails.items.map(emailShown),
            ...capNote(input.limit, emails.more),
          },
          issued: emails.items.map(({ id }) => id),
        };
      }
      if (input.what === "performance") {
        const done = await stack.marketing.performance(
          { access, since, until, maxResults: input.limit },
          ctl
        );
        return {
          shown: {
            period: { from: done.from, to: done.to },
            emailsSent: done.emailsSent,
            totals: done.totals,
            rates: ratesOf(done.totals),
            before: { ...done.before, rates: ratesOf(done.before.totals) },
            emails: done.emails.items.map(emailShown),
            ...capNote(input.limit, done.emails.more),
          },
          issued: done.emails.items.map(({ id }) => id),
        };
      }
      if (input.what === "campaigns" && input.id !== undefined) {
        const campaign = await stack.marketing.campaign(
          {
            access,
            campaignId: input.id,
            since: input.since,
            until: input.until,
            maxResults: input.limit,
          },
          ctl
        );
        return {
          shown: {
            campaign: {
              ...campaign,
              name: connectorTextShown(campaign.name, 200),
              results: campaign.results ?? null,
              assets: campaign.assets.map((asset) => ({
                ...asset,
                name: asset.name ? connectorTextShown(asset.name, 200) : null,
              })),
            },
            ...capNote(input.limit, campaign.more),
          },
          issued: [campaign.id, ...campaign.assets.map(({ id }) => id)],
        };
      }
      if (input.what === "campaigns") {
        const campaigns = await stack.marketing.campaigns(
          { access, query: input.query, maxResults: input.limit },
          ctl
        );
        return {
          shown: {
            campaigns: campaigns.items.map((campaign) => ({
              ...campaign,
              name: connectorTextShown(campaign.name, 200),
              status: campaign.status ?? null,
              startDate: campaign.startDate ?? null,
              endDate: campaign.endDate ?? null,
              url: campaign.url ?? null,
            })),
            ...capNote(input.limit, campaigns.more),
          },
          issued: campaigns.items.map(({ id }) => id),
        };
      }
      if (input.what === "forms") {
        const forms = await stack.marketing.forms(
          { access, since, maxResults: input.limit },
          ctl
        );
        return {
          shown: {
            forms: forms.items.map((form) => ({
              ...form,
              name: connectorTextShown(form.name, 200),
              updatedAt: form.updatedAt ?? null,
            })),
            ...capNote(input.limit, forms.more),
          },
          issued: forms.items.map(({ id }) => id),
        };
      }
      if (input.id === undefined) {
        return {
          shown: {
            note: "Submissions are per form: read forms first, then pass that form's id.",
          },
          issued: [],
        };
      }
      const submissions = await stack.marketing.submissions(
        { access, formId: input.id, since, until, maxResults: input.limit },
        ctl
      );
      return {
        shown: {
          submissions: submissions.items.map((submission) => ({
            at: submission.at,
            values: submission.values.map(({ field, value }) => ({
              field: connectorTextShown(field, 100),
              value: connectorTextShown(value, 2_000),
            })),
            page: submission.page
              ? connectorTextShown(submission.page, 300)
              : null,
          })),
          ...capNote(input.limit, submissions.more),
        },
        issued: [],
      };
    }
  );
}

export const marketingReport = registeredTool("tool/marketing-report", {
  inputSchema: reportSchema,
  async execute(input, ctx) {
    if (
      input.since !== undefined &&
      input.until !== undefined &&
      input.since > input.until
    ) {
      return {
        note: "The period ends before it starts: ask for the dates again.",
      };
    }
    try {
      const { shown, issued } = await reportOf(input, ctx);
      return await asConnectorRead(ctx, JSON.stringify(shown), { issued });
    } catch (cause) {
      return planNote(cause);
    }
  },
});

const draftSchema = z.object({
  name: z.string().trim().min(1).max(200),
  subject: z.string().trim().min(1).max(200),
  body: z.string().min(1).max(20_000),
  listId: z.string().regex(listIdPattern).optional(),
});

type DraftInput = z.infer<typeof draftSchema>;

/** The sentence every draft's question ends with, so nobody reads it as sent. */
const notSent =
  "This makes a draft in your HubSpot that is not sent; you send it from HubSpot.";

/** The question: the exact name, subject and words, the list by HubSpot's name and size. */
function draftQuestion(
  input: DraftInput & { readonly where?: string | undefined },
  notes: string
) {
  const list =
    input.listId === undefined
      ? "with no list yet"
      : `for ${input.where ?? `the list with id ${input.listId}, whose name I couldn't read`}`;
  return [
    notes,
    `Okay to make this marketing email draft in your HubSpot, ${list}?`,
    `Name: ${input.name}\nSubject: ${input.subject}`,
    input.body,
    notSent,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

export const marketingEmailDraft = registeredTool(
  "tool/marketing-email-draft",
  {
    availableInSubagents: false,
    inputSchema: draftSchema,
    approval: namedApproval<DraftInput>(
      draftSchema,
      slotApproval<DraftInput & { readonly where?: string | undefined }>(
        "marketing-email-draft",
        { always: true, ask: draftQuestion }
      ),
      async (input, context) => {
        if (input.listId === undefined) return undefined;
        const listId = input.listId;
        const list = await withConnectedAccount(
          context,
          hubspot,
          "marketing",
          "marketing.read",
          (stack, access, ctl) => stack.marketing.list({ access, listId }, ctl)
        );
        const name = `the list "${connectorTextShown(list.name, 200)}"`;
        return list.size === undefined
          ? name
          : `${name} (${String(list.size)} ${list.size === 1 ? "contact" : "contacts"})`;
      }
    ),
    async execute(input, ctx) {
      try {
        const made = await withConnectedAccount(
          ctx,
          hubspot,
          "marketing",
          "marketing.draft",
          (stack, access, ctl) =>
            stack.marketing.createEmailDraft(
              {
                access,
                name: input.name,
                subject: input.subject,
                body: input.body,
                listId: input.listId,
              },
              ctl
            )
        );
        return {
          made: true,
          sent: false,
          state: made.state ?? null,
          editLink: made.editUrl ?? null,
          note: "Give them the edit link: they check it and send it from HubSpot.",
        };
      } catch (cause) {
        if (
          cause instanceof PortError &&
          cause.code === "connector.not_found"
        ) {
          return {
            made: false,
            note: "Their HubSpot has no list by that id, so nothing was made. Read their lists again.",
          };
        }
        return planNote(cause);
      }
    },
  }
);

/** What each tool needs our client to be able to ask HubSpot for (B2HSM2). */
const abilityOf = {
  "marketing-email-draft": "marketing.draft",
  "marketing-report": "marketing.read",
} satisfies Readonly<Record<string, ConnectorAbility>>;

/**
 * Off for everyone while the founders have not added the marketing scopes to the HubSpot app,
 * since every call would only say so, and back by itself once they have (TOOL-OFFER.a); in a chat,
 * only with HubSpot connected, read and not assumed (TOOL-OFFER.b, B2L4).
 */
export default defineDynamic(async (context) => {
  const unaskable = await unaskableAbilities(context, hubspot);
  return resolveKnownConnectedTools(context, [hubspot], {
    interactive: askableTools(
      {
        "marketing-email-draft": marketingEmailDraft,
        "marketing-report": marketingReport,
      },
      abilityOf,
      unaskable
    ),
    "scheduled-worker": askableTools(
      { "marketing-report": marketingReport },
      abilityOf,
      unaskable
    ),
  });
});
