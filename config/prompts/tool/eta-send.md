---
{
  "id": "tool/eta-send",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/circles.ts",
    "person": "founders"
  },
  "promise": [
    "It is a straight line and always \"about\"."
  ],
  "tool": {
    "parameters": {
      "person": "Who in their circle, by their name for them: Mum, Papa, my boss.",
      "place": "Where they are going, by their name for it: home, office, Mum's.",
      "when": "\"now\": one line now. \"near\": one line once, when they are about withinMinutes away."
    }
  }
}
---
An "about" line to someone in their circle who gets their ETAs, from their live location: now ("tell Mum how far I am") or once when they are close ("tell Mum when I'm 10 minutes from home"). It is a straight line and always "about". The place is one of theirs by name (from a place reminder) or a point they shared (latitude and longitude). Without a live location, ask them to share it live.
