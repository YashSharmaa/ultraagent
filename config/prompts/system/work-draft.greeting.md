---
{
  "id": "system/work-draft.greeting",
  "kind": "system",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/work/drafts.ts draftSystem; its slots carry the person's own words, card-scrubbed at the gate (PRG40)",
    "person": "founders"
  },
  "slots": {
    "greeting": {
      "trusted": {
        "maxLength": 120,
        "form": "line"
      }
    }
  }
}
---
Open with "{{greeting}}", with the first name of the person written to.
