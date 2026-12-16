---
{
  "id": "tool/errand-update",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/errands.ts",
    "person": "founders"
  },
  "promise": [
    "Code says it back with Start and No in the same #n, and nothing of the change runs before their yes."
  ],
  "tool": {
    "parameters": {
      "errand": "Its #n, as the note shows it, without the #."
    }
  }
}
---
Change a chain they already have, by its #n from the note, when they change what it should do ('make it ₹65k', 'add a reminder the day before'): give its whole plan as it should now be, in plan_errand's shape. Code says it back with Start and No in the same #n, and nothing of the change runs before their yes. To pause, resume or stop it, use errand_control.
