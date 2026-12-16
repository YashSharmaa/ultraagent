/**
 * A made-up app catalogue in the connection service's wire shape, for the fake service
 * (`fake-composio.ts`) to serve and `made-up-catalogue.ts` to read into a snapshot. Every action
 * code below that the product's own settings or a test names is kept as named there; every name,
 * summary, schema, version, scope, field label and any other action is invented here, and none is
 * the service's own. The repository ships no part of the service's catalogue: an operator reads
 * their own with `pnpm apps:catalogue`.
 *
 * Enough for every branch the tests read: reads and writes, a create with identifiers, a link
 * argument, a recipient key, a send that is barred, actions withheld for a file, as deprecated and
 * as unnamed, an action with no hint at all, and each list the settings review (the barred list,
 * LinkedIn's own actions, what a stand-in can't do yet, a money app's reads and changes).
 */
import type { JsonObject } from "@core/control-plane/types";

const version = "20260101_00";

type Hint = "read" | "create" | "update" | "destroy" | "none";

const hintTags: Readonly<Record<Hint, readonly string[]>> = {
  // A tag that is not a hint rides along, as the service's records carry some; the snapshot drops it.
  read: ["readOnlyHint", "madeUpTag"],
  create: ["createHint"],
  update: ["updateHint"],
  destroy: ["destructiveHint"],
  none: [],
};

const text = { type: "string" };
const whole = { type: "integer" };
const yesNo = { type: "boolean" };
/** A file's bytes as an argument: the snapshot withholds any action that carries one. */
const fileBytes = { type: "string", format: "binary" };

/** An output that lists records, each with its own identifier. */
const listed = {
  type: "object",
  properties: {
    data: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { id: text, title: text, note: text },
          },
        },
        next_page: { anyOf: [text, { type: "null" }] },
      },
    },
    successful: yesNo,
  },
};

interface Spec {
  readonly slug: string;
  readonly hint: Hint;
  readonly input?: Readonly<Record<string, JsonObject>>;
  readonly required?: readonly string[];
  readonly output?: JsonObject;
  readonly deprecated?: boolean;
}

/** The words a slug stands for, as a made-up name. */
function nameOf(slug: string) {
  const words = slug.split("_").slice(1).join(" ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function tool(app: string, spec: Spec): JsonObject {
  return {
    slug: spec.slug,
    name: nameOf(spec.slug),
    description: `A made-up action for tests: ${nameOf(spec.slug).toLowerCase()}. Not the service's own words.`,
    version,
    tags: [...hintTags[spec.hint]],
    is_deprecated: spec.deprecated === true,
    toolkit: { slug: app },
    input_parameters: {
      type: "object",
      properties: { ...spec.input },
      required: [...(spec.required ?? [])],
    },
    output_parameters: spec.output ?? listed,
  };
}

const read = (slug: string, input: Spec["input"] = { page_size: whole }) =>
  ({ slug, hint: "read", input }) as const;
const create = (slug: string, input: Spec["input"] = { title: text }) =>
  ({ slug, hint: "create", input }) as const;
/** An action the snapshot withholds: a file in its input. */
const withFile = (slug: string, hint: Hint = "read") =>
  ({ slug, hint, input: { item_id: text, attachment: fileBytes } }) as const;

/** One app: its ways in and the fields a key takes, as the service's toolkit record says them. */
interface App {
  readonly slug: string;
  readonly name: string;
  readonly oauth: boolean;
  readonly key?: readonly {
    readonly name: string;
    readonly label: string;
    readonly secret: boolean;
    readonly required: boolean;
  }[];
  readonly revoke: boolean;
  readonly actions: readonly Spec[];
}

const apiKey = {
  name: "generic_api_key",
  label: "Made-up access key",
  secret: true,
  required: true,
} as const;
const subdomain = {
  name: "subdomain",
  label: "Made-up workspace name",
  secret: false,
  required: true,
} as const;

/** The usual pair an app is given: one read and one change. */
const pair = (prefix: string) => [
  read(`${prefix}_LIST_ITEMS`),
  create(`${prefix}_CREATE_ITEM`),
];

const apps: readonly App[] = [
  {
    slug: "airtable",
    name: "Airtable",
    oauth: true,
    key: [apiKey],
    revoke: false,
    actions: [
      {
        slug: "AIRTABLE_LIST_BASES",
        hint: "read",
        input: { page_token: text },
        output: {
          type: "object",
          properties: {
            data: {
              type: "object",
              properties: {
                records: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: { id: text, fields: { type: "object" } },
                  },
                },
              },
            },
          },
        },
      },
      {
        slug: "AIRTABLE_GET_RECORD",
        hint: "read",
        input: {
          baseId: text,
          recordId: text,
          tableIdOrName: text,
          cellFormat: text,
        },
        required: ["baseId", "tableIdOrName", "recordId"],
      },
      {
        slug: "AIRTABLE_CREATE_RECORDS",
        hint: "create",
        input: {
          baseId: text,
          tableIdOrName: text,
          records: {
            type: "array",
            items: {
              type: "object",
              required: ["fields"],
              properties: {
                fields: {
                  type: "object",
                  additionalProperties: {
                    anyOf: [
                      text,
                      whole,
                      { type: "number" },
                      yesNo,
                      { type: "array", items: text },
                      {
                        type: "array",
                        items: {
                          type: "object",
                          properties: {
                            label: text,
                            parts: {
                              type: "array",
                              items: {
                                type: "object",
                                properties: {
                                  kind: text,
                                  value: { anyOf: [text, whole] },
                                },
                              },
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
          typecast: yesNo,
        },
        required: ["baseId", "tableIdOrName", "records"],
      },
      {
        slug: "AIRTABLE_UPLOAD_ATTACHMENT",
        hint: "create",
        input: { baseId: text, recordId: text, filename: text, file: text },
        required: ["baseId", "recordId", "file"],
      },
    ],
  },
  {
    slug: "jira",
    name: "Jira",
    oauth: true,
    key: [subdomain, { ...apiKey, required: false }],
    revoke: true,
    actions: [
      ...pair("JIRA"),
      // A link sent outward: always a change, whatever its hint.
      create("JIRA_ADD_REMOTE_LINK", { issue_id: text, url: text }),
      // No hint at all: a change.
      { slug: "JIRA_RUN_MADE_UP_RULE", hint: "none", input: { rule_id: text } },
    ],
  },
  {
    slug: "klaviyo",
    name: "Klaviyo",
    oauth: false,
    key: [apiKey],
    revoke: true,
    actions: [
      ...pair("KLAVIYO"),
      create("KLAVIYO_CREATE_CAMPAIGN_SEND_JOB", { campaign_id: text }),
      { slug: "KLAVIYO_UPDATE_FLOW_STATUS", hint: "update" },
    ],
  },
  {
    slug: "pipedrive",
    name: "Pipedrive",
    oauth: false,
    key: [subdomain, apiKey],
    revoke: true,
    actions: [...pair("PIPEDRIVE"), withFile("PIPEDRIVE_DOWNLOAD_FILE")],
  },
  {
    slug: "mailchimp",
    name: "Mailchimp",
    oauth: true,
    revoke: false,
    actions: [
      ...pair("MAILCHIMP"),
      // A send to a list: barred, though its record holds who receives it.
      create("MAILCHIMP_SEND_CAMPAIGN", {
        campaign_id: text,
        recipient_ids: { type: "array", items: text },
      }),
      create("MAILCHIMP_RESEND_CAMPAIGN", { campaign_id: text }),
      create("MAILCHIMP_RESUME_RSS_CAMPAIGN", { campaign_id: text }),
      create("MAILCHIMP_SCHEDULE_CAMPAIGN", {
        campaign_id: text,
        at: text,
      }),
      create("MAILCHIMP_START_AUTOMATED_EMAIL", { workflow_id: text }),
      create("MAILCHIMP_START_AUTOMATION_EMAILS", { workflow_id: text }),
      create("MAILCHIMP_START_BATCH_OPERATION", { operations: text }),
      read("MAILCHIMP_ADD_EXPORT", { list_id: text }),
    ],
  },
  {
    slug: "asana",
    name: "Asana",
    oauth: true,
    revoke: true,
    actions: [
      ...pair("ASANA"),
      { ...read("ASANA_OLD_LIST_TASKS"), deprecated: true },
    ],
  },
  {
    slug: "trello",
    name: "Trello",
    oauth: true,
    revoke: false,
    actions: [
      ...pair("TRELLO"),
      // A code that is not a plain code: never offered.
      read("trello list; cards"),
    ],
  },
  {
    slug: "zendesk",
    name: "Zendesk",
    oauth: true,
    revoke: true,
    actions: [
      ...pair("ZENDESK"),
      // Who receives the comment is never filled from a record.
      create("ZENDESK_ADD_COMMENT", {
        ticket_id: whole,
        cc_ids: { type: "array", items: whole },
        body: text,
      }),
      read("ZENDESK_CREATE_SUSPENDED_TICKETS_EXPORT"),
      read("ZENDESK_OPEN_USERS_PROFILE_IN_AGENT_BROWSER", { user_id: whole }),
      { slug: "ZENDESK_UPDATE_MANY_TICKETS", hint: "update" },
    ],
  },
  {
    slug: "intercom",
    name: "Intercom",
    oauth: true,
    revoke: true,
    actions: [...pair("INTERCOM"), read("INTERCOM_CREATE_DATA_EXPORT")],
  },
  {
    slug: "calendly",
    name: "Calendly",
    oauth: true,
    revoke: true,
    actions: pair("CALENDLY"),
  },
  {
    slug: "zoom",
    name: "Zoom",
    oauth: true,
    revoke: true,
    actions: [...pair("ZOOM"), read("ZOOM_CREATE_WHITEBOARD_EXPORT")],
  },
  {
    slug: "dropbox",
    name: "Dropbox",
    oauth: true,
    revoke: true,
    actions: [
      ...pair("DROPBOX"),
      read("DROPBOX_GET_COPY_REFERENCE", { path: text }),
    ],
  },
  {
    slug: "box",
    name: "Box",
    oauth: true,
    revoke: true,
    actions: [...pair("BOX"), read("BOX_CREATE_ZIP_DOWNLOAD")],
  },
  {
    slug: "monday",
    name: "Monday",
    oauth: true,
    revoke: false,
    actions: pair("MONDAY"),
  },
  {
    slug: "clickup",
    name: "ClickUp",
    oauth: true,
    key: [apiKey],
    revoke: false,
    actions: pair("CLICKUP"),
  },
  {
    slug: "zoho",
    name: "Zoho",
    oauth: true,
    revoke: true,
    actions: pair("ZOHO"),
  },
  {
    slug: "typeform",
    name: "Typeform",
    oauth: true,
    revoke: false,
    actions: pair("TYPEFORM"),
  },
  {
    slug: "figma",
    name: "Figma",
    oauth: true,
    key: [apiKey],
    revoke: false,
    actions: pair("FIGMA"),
  },
  {
    slug: "confluence",
    name: "Confluence",
    oauth: true,
    key: [subdomain, { ...apiKey, required: false }],
    revoke: true,
    actions: pair("CONFLUENCE"),
  },
  {
    slug: "freshdesk",
    name: "Freshdesk",
    oauth: false,
    key: [subdomain, apiKey],
    revoke: false,
    actions: [...pair("FRESHDESK"), read("FRESHDESK_EXPORT_CONTACTS")],
  },
  {
    slug: "quickbooks",
    name: "QuickBooks",
    oauth: true,
    revoke: true,
    actions: [
      read("QUICKBOOKS_LIST_INVOICES"),
      create("QUICKBOOKS_CREATE_PAYMENT", {
        invoice_id: text,
        amount: { type: "number" },
      }),
    ],
  },
  {
    slug: "hubspot",
    name: "HubSpot",
    oauth: true,
    key: [apiKey],
    revoke: true,
    actions: [
      read("HUBSPOT_LIST_CONTACTS"),
      read("HUBSPOT_LIST_DEALS"),
      read("HUBSPOT_GET_DEAL", { deal_id: text }),
      read("HUBSPOT_LIST_COMPANIES"),
      create("HUBSPOT_PUBLISH_MARKETING_EMAIL", { email_id: text }),
    ],
  },
  {
    slug: "slack",
    name: "Slack",
    oauth: true,
    revoke: true,
    actions: [
      withFile("SLACK_FETCH_CONVERSATION_HISTORY"),
      withFile("SLACK_FETCH_MESSAGE_THREAD_FROM_A_CONVERSATION"),
      withFile("SLACK_SEARCH_MESSAGES"),
      withFile("SLACK_SEND_MESSAGE", "create"),
      read("SLACK_LIST_CHANNELS"),
    ],
  },
  {
    slug: "notion",
    name: "Notion",
    oauth: true,
    key: [apiKey],
    revoke: true,
    actions: [
      withFile("NOTION_SEARCH_NOTION_PAGE"),
      withFile("NOTION_QUERY_DATABASE"),
      withFile("NOTION_UPDATE_PAGE", "update"),
      withFile("NOTION_APPEND_TEXT_BLOCKS", "update"),
      withFile("NOTION_CREATE_NOTION_PAGE", "create"),
      read("NOTION_FETCH_BLOCK_CONTENTS", { block_id: text }),
    ],
  },
  {
    slug: "salesforce",
    name: "Salesforce",
    oauth: true,
    revoke: true,
    actions: [
      read("SALESFORCE_EXECUTE_SOSL_SEARCH", { search: text }),
      read("SALESFORCE_GET_ACCOUNT", { account_id: text }),
      read("SALESFORCE_GET_CONTACT", { contact_id: text }),
      read("SALESFORCE_GET_OPPORTUNITY", { opportunity_id: text }),
      create("SALESFORCE_SEND_MASS_EMAIL", {
        body: text,
        subject: text,
        template_id: text,
        recipient_ids: { type: "array", items: text },
      }),
    ],
  },
  {
    slug: "microsoft_teams",
    name: "Microsoft Teams",
    oauth: true,
    revoke: true,
    actions: [
      withFile("MICROSOFT_TEAMS_LIST_USER_CHAT_MESSAGES"),
      withFile("MICROSOFT_TEAMS_TEAMS_LIST_CHANNEL_MESSAGES"),
      withFile("MICROSOFT_TEAMS_GET_CHAT_MESSAGE"),
      withFile("MICROSOFT_TEAMS_GET_CHANNEL_MESSAGE"),
      withFile("MICROSOFT_TEAMS_SEARCH_MESSAGES"),
      withFile("MICROSOFT_TEAMS_TEAMS_POST_CHAT_MESSAGE", "create"),
      withFile("MICROSOFT_TEAMS_TEAMS_POST_CHANNEL_MESSAGE", "create"),
      create("MICROSOFT_TEAMS_SEND_ACTIVITY_NOTIFICATION", { topic: text }),
      read("MICROSOFT_TEAMS_LIST_TEAMS"),
    ],
  },
  {
    slug: "outlook",
    name: "Outlook",
    oauth: true,
    revoke: true,
    actions: [
      withFile("OUTLOOK_SEARCH_MESSAGES"),
      withFile("OUTLOOK_LIST_MESSAGES"),
      withFile("OUTLOOK_GET_MESSAGE"),
      withFile("OUTLOOK_QUERY_EMAILS"),
      withFile("OUTLOOK_LIST_EVENTS"),
      withFile("OUTLOOK_GET_CALENDAR_VIEW"),
      read("OUTLOOK_GET_USER_MESSAGES_ATTACHMENTS", { message_id: text }),
    ],
  },
  {
    slug: "attio",
    name: "Attio",
    oauth: true,
    revoke: false,
    actions: [
      read("ATTIO_LIST_RECORDS"),
      read("ATTIO_QUERY_RECORDS", { object_id: text }),
      read("ATTIO_SEARCH_RECORDS", { query: text }),
      read("ATTIO_FIND_RECORD", { record_id: text }),
    ],
  },
  {
    slug: "linkedin",
    name: "LinkedIn",
    oauth: true,
    revoke: true,
    actions: [
      read("LINKEDIN_WHO_AM_I", {}),
      create("LINKEDIN_CREATE_ARTICLE_OR_URL_SHARE", {
        text,
        article_url: text,
      }),
      { slug: "LINKEDIN_DELETE_LINKED_IN_POST", hint: "destroy" },
      { slug: "LINKEDIN_DELETE_POST", hint: "destroy" },
      { slug: "LINKEDIN_DELETE_UGC_POST", hint: "destroy" },
      // What reads other people or reaches them: never run, whatever its hints.
      read("LINKEDIN_LIST_REACTIONS", { post_id: text }),
      read("LINKEDIN_GET_POST_CONTENT", { post_id: text }),
      read("LINKEDIN_SEARCH_AD_TARGETING_ENTITIES", { query: text }),
      create("LINKEDIN_CREATE_COMMENT_ON_POST", { post_id: text, text }),
      read("LINKEDIN_LIST_FOLLOWERS"),
      read("LINKEDIN_GET_COMPANY_PAGE", { company_id: text }),
      read("LINKEDIN_LIST_CONNECTIONS"),
      read("LINKEDIN_GET_PROFILE", { person_id: text }),
      create("LINKEDIN_SEND_INVITATION", { person_id: text }),
      create("LINKEDIN_SEND_MESSAGE", { person_id: text, text }),
      read("LINKEDIN_LIST_ORGANIZATION_POSTS", { organization_id: text }),
      read("LINKEDIN_GET_NETWORK_SIZE"),
    ],
  },
  {
    slug: "linear",
    name: "Linear",
    oauth: true,
    key: [apiKey],
    revoke: true,
    actions: [
      read("LINEAR_LIST_LINEAR_ISSUES"),
      read("LINEAR_SEARCH_ISSUES", { query: text }),
      create("LINEAR_CREATE_ISSUE", { team_id: text, title: text }),
    ],
  },
  {
    slug: "github",
    name: "GitHub",
    oauth: true,
    revoke: true,
    actions: [
      read("GITHUB_LIST_ISSUES_ASSIGNED_TO_THE_AUTHENTICATED_USER"),
      read("GITHUB_LIST_PULL_REQUESTS", { repo: text, owner: text }),
      read("GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS", { q: text }),
      create("GITHUB_CREATE_ISSUE", { repo: text, owner: text, title: text }),
    ],
  },
];

/** The toolkit record of one app, in the wire shape the snapshot reads. */
function toolkitOf(app: App): JsonObject {
  const key = app.key ?? [];
  const field = (one: (typeof key)[number]) => ({
    name: one.name,
    displayName: one.label,
    required: one.required,
    is_secret: one.secret,
    user_visible: true,
  });
  return {
    slug: app.slug,
    name: app.name,
    composio_managed_auth_schemes: app.oauth ? ["OAUTH2"] : [],
    composio_managed_auth: app.oauth
      ? [{ scopes: { available: [`${app.slug}.made-up.read`] } }]
      : [],
    auth_config_details: [
      ...(app.oauth
        ? [{ mode: "OAUTH2", is_connection_revoke_supported: app.revoke }]
        : []),
      ...(key.length > 0
        ? [
            {
              mode: "API_KEY",
              is_connection_revoke_supported: false,
              fields: {
                connected_account_initiation: {
                  required: key.filter((one) => one.required).map(field),
                  optional: key.filter((one) => !one.required).map(field),
                },
              },
            },
          ]
        : []),
    ],
    meta: { version },
  };
}

/** Every made-up toolkit's record. */
export const fakeToolkits: readonly JsonObject[] = apps.map(toolkitOf);

/**
 * Every made-up tool's record, with the fixed call the zero-retention proof makes (a public read
 * that names nobody), which is in no toolkit the snapshot reads.
 */
export const fakeTools: readonly JsonObject[] = [
  ...apps.flatMap((app) => app.actions.map((spec) => tool(app.slug, spec))),
  {
    ...tool("hackernews", {
      slug: "HACKERNEWS_GET_USER",
      hint: "read",
      input: { username: text },
      required: ["username"],
      output: { type: "object", properties: { username: text } },
    }),
    no_auth: true,
  },
];
