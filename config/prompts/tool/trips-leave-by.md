---
{
  "id": "tool/trips-leave-by",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/trips.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "trip": "The trip by its #n, as the note shows it. Left out, the one that flies soonest."
    }
  }
}
---
When to leave for their flight today, from their live location: about, from a straight line, with traffic not counted. Say the line it gives you. Where it asks for their location, offer ask_location.
