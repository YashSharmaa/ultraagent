---
{
  "id": "system/work-draft.sign-off-lines",
  "kind": "system",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/work/drafts.ts draftSystem; its slots carry the person's own words, card-scrubbed at the gate (PRG40)",
    "person": "founders"
  },
  "slots": {
    "first": {
      "trusted": {
        "maxLength": 120,
        "form": "line"
      }
    },
    "rest": {
      "trusted": {
        "maxLength": 200,
        "form": "line"
      }
    }
  }
}
---
Sign off on two lines: "{{first}}," and then "{{rest}}".
