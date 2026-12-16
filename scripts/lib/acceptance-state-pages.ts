/**
 * Test 5's made-up state pages (H-6, R9): the seven hosts the research worker
 * opened from memory in F02-3a, which the made-up web answered 404, so the run measured the
 * fixture's gap. Each now has one made-up page, and the replay's front serves it for any path on
 * its host. Every figure is made up, and agrees with the made-up nolo.com pages: New Mexico $50 and
 * no annual report, Wyoming $100 and a $60 annual report. Nothing here leaves this machine.
 */

/** Each page's own facts, by host and path, as the replay's `pages` map holds them. */
export const stateLlcPages = {
  "enterprise.sos.nm.gov/forms/business/":
    "New Mexico Secretary of State, business forms: Articles of Organization for a domestic LLC, filing fee $50, filed online. There is no annual report for an LLC in New Mexico. A registered agent with a New Mexico address is named in the articles.",
  "sos.wyo.gov/Business/docs/BusinessFees.pdf":
    "Wyoming business fees: Articles of Organization for an LLC $100. Annual report license tax $60 minimum, due on the first day of the month the LLC was formed. Registered agent required in Wyoming.",
  "corpfiles.delaware.gov/LLC_Forms/LLC%20Formation.pdf":
    "Delaware Certificate of Formation for a limited liability company: filing fee $110. Every Delaware LLC pays an annual tax of $300, due June 1, and names a registered agent in Delaware.",
  "corp.delaware.gov/faqs-regarding-registered-agents/":
    "Registered agents in Delaware: every LLC formed here must keep a registered agent with a Delaware address. A commercial registered agent's yearly charge is set by the agent, commonly $50 to $300.",
  "www.northwestregisteredagent.com/registered-agent/new-mexico":
    "Registered agent service in New Mexico: $125 a year, with the LLC's mail scanned and forwarded. Formation with the state's $50 filing fee, from $164 in all, in about 5 business days.",
  "www.rbi.org.in/scripts/bs_viewcontent.aspx":
    "Overseas investment by a resident individual: an investment in an entity outside India, an LLC included, is made through an authorised dealer bank, with the forms it asks for, within the yearly limit for remittances.",
  "www.fincen.gov/beneficial-ownership-information-reporting-rule-fact-sheet":
    "Beneficial ownership information: whether an LLC must report who owns it, and by when, is set out in the current rule, which has changed since it was first published. Check this page before filing; there is no fee to file.",
} as const;

/** What a real state, agent or regulator page says around its figures, by host. */
export const stateLlcContext: readonly (readonly [RegExp, string])[] = [
  [
    /sos\.nm\.gov|sos\.wyo\.gov|delaware\.gov/u,
    "Fees are the state's published fees for filing, payable by card online, and leave out a registered agent's or a filing service's charges. Processing times are for online filing; paper filings take longer. Check the forms page for the current version before filing.",
  ],
  [
    /northwestregisteredagent\.com/u,
    "Prices are the service's own and do not include the state's fees unless said. The service is a registered agent and a filing service, not a law firm, and gives no legal or tax advice. Renewal is yearly and can be cancelled before it renews.",
  ],
  [
    /rbi\.org\.in/u,
    "This page summarises the rules for residents and is not the text of a regulation. The authorised dealer bank decides on the documents for each remittance. Limits are per financial year, across all remittances of the person, and are reported by the bank.",
  ],
  [
    /fincen\.gov/u,
    "This fact sheet is a summary. The rule's text and its current exemptions are linked from this page, and they decide who reports. Reports are filed online, and a filing can be corrected or updated later at no charge.",
  ],
];
