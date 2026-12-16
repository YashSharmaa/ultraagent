---
{
  "id": "note/browser.one-site.followed",
  "kind": "note",
  "version": 2,
  "class": "safety",
  "owner": {
    "code": "agent/subagents/browser-agent/lib/standing.ts",
    "person": "founders"
  },
  "slots": {
    "site": "id",
    "act": {
      "enum": ["press", "key", "tick", "address", "start address"]
    },
    "through": "id"
  }
}
---
The browser now rests on {{site}}, where your {{act}} led it by way of {{through}}, so reading and choosing there is part of this job. Acting there needs the person's word for {{site}}: their details go in only after share_details for {{site}}, anything that books or pays is asked about as always, and a sign-in, a code or a bank's check goes to them with hand_to_person.
