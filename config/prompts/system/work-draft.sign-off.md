---
{
  "id": "system/work-draft.sign-off",
  "kind": "system",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/work/drafts.ts draftSystem; its slots carry the person's own words, card-scrubbed at the gate (PRG40)",
    "person": "founders"
  },
  "slots": {
    "sign_off": {
      "trusted": {
        "maxLength": 200,
        "form": "line"
      }
    }
  }
}
---
Sign off "{{sign_off}}".
