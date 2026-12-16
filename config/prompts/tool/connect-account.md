---
{
  "id": "tool/connect-account",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/connections.ts",
    "person": "founders"
  },
  "promise": [
    "When what they asked needs more than reading, name it now so one link covers it: calendar.write, mail.draft, mail.send or mail.organize for Outlook, chat.post for Slack or Teams, notes.write for Notion (words on a page or a row in a database), crm.log to log a note or a task and crm.update to change a deal or a contact or add one in HubSpot, Attio or Salesforce (Affinity takes only crm.log, for a note), marketing.read or marketing.draft for HubSpot marketing, social.post for LinkedIn, issues.write to comment on, create or change a Linear issue, code.write to comment on GitHub or open an issue there.",
    "Affinity, Granola, Fathom, Fireflies, Linear, GitHub and Stripe (read only) connect with a key they make there and type only on the page this link opens: never ask for a key in chat, and if they paste one, tell them it goes on that page.",
    "You never see the link: it goes to them directly, so add nothing afterwards."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Send the person a one-time link of their own that connects another account: "microsoft" for Outlook mail, calendar and Teams, "slack" for their Slack workspace, "notion" for Notion pages they share, "hubspot", "attio", "affinity" or "salesforce" for their CRM, "linkedin" to post on LinkedIn through its official API, "granola", "fathom" or "fireflies" for their meeting notes, "linear" for their issues, "github" for the pull requests and issues that want them, or "stripe" for their Stripe payouts. A first connection allows reading. When what they asked needs more than reading, name it now so one link covers it: calendar.write, mail.draft, mail.send or mail.organize for Outlook, chat.post for Slack or Teams, notes.write for Notion (words on a page or a row in a database), crm.log to log a note or a task and crm.update to change a deal or a contact or add one in HubSpot, Attio or Salesforce (Affinity takes only crm.log, for a note), marketing.read or marketing.draft for HubSpot marketing, social.post for LinkedIn, issues.write to comment on, create or change a Linear issue, code.write to comment on GitHub or open an issue there. Affinity, Granola, Fathom, Fireflies, Linear, GitHub and Stripe (read only) connect with a key they make there and type only on the page this link opens: never ask for a key in chat, and if they paste one, tell them it goes on that page. When a tool says it needs more, call this again with just those abilities. For Google, use google-connect. You never see the link: it goes to them directly, so add nothing afterwards. When they finish, the conversation picks up again by itself, and you do what they asked then.
