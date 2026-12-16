---
{
  "id": "note/browser.one-site.detail-kept",
  "kind": "note",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/browser_act.ts",
    "person": "founders"
  },
  "slots": {
    "site": "id"
  }
}
---
That step would have sent a detail of theirs, given for {{site}}, on to another site, so it was stopped before it left: nothing of theirs went, and the page is as it was. Ways on that finish the job: read the page again and use a control that stays on {{site}}; where the step is a payment or a booking, send it with its commit fields so they are asked; where it is a sign-in, hand the browser to the person with hand_to_person; otherwise stop and hand back what you found, with this page's address.
