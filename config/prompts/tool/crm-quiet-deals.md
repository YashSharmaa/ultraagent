---
{
  "id": "tool/crm-quiet-deals",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/crm.ts",
    "person": "founders"
  },
  "promise": [
    "In a chat it sends one card of them with a [Draft a nudge] button each, as your whole answer: add words only to ask them something; \"nudge all of them\" drafts one per deal in their voice (mail-draft-reply with its dealsRow), each naming its deal's last step, and they are sent only after one yes that lists each (mail-send-drafts).",
    "It only reads.",
    "Which CRM, only when they have more than one connected."
  ],
  "tool": {
    "parameters": {
      "crm": "Which CRM, only when they have more than one connected. Left out, it is the one they have."
    }
  }
}
---
Which of the person's open deals in their CRM went quiet: nothing logged on them (no email, call, meeting, note or task) for `quietDays` days, 14 unless they said, longest quiet first, each with its last touch and amount. In a chat it sends one card of them with a [Draft a nudge] button each, as your whole answer: add words only to ask them something; "nudge all of them" drafts one per deal in their voice (mail-draft-reply with its dealsRow), each naming its deal's last step, and they are sent only after one yes that lists each (mail-send-drafts). It only reads. When none went quiet it says so; in a routine, report that nothing changed.
