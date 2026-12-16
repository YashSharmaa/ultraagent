---
{
  "id": "tool/automations-update",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/automations.ts",
    "person": "founders"
  },
  "promise": [
    "To change one, give action edit and only the fields that change, as automations-create takes them: 'make it Saturdays' is days [6]; 'under ₹5,500' is belowMinor 550000."
  ],
  "tool": {
    "parameters": {
      "id": "The automation's id, from automations-list.",
      "all": "With pause: every automation of theirs."
    }
  }
}
---
Pause, resume, delete, run now, or change one of their automations by id (from automations-list), or pause all of them with all true. To change one, give action edit and only the fields that change, as automations-create takes them: 'make it Saturdays' is days [6]; 'under ₹5,500' is belowMinor 550000.
