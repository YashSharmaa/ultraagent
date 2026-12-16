---
{
  "id": "tool/circle-invite",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/circles.ts",
    "person": "founders"
  },
  "promise": [
    "scope: \"free_busy\" (find a time from free and busy times, never events), \"eta\" (about how far away someone is, from their live location), \"care_reminders\" (reminders set for someone), \"escalate\" (told if someone doesn't tap a reminder in time), \"scam_alerts\" (told when a message someone asks about has signs of a scam, never the message), \"spend_approval\" (spends over capMinor in currency wait for the other's tap)."
  ],
  "tool": {
    "parameters": {
      "called": "What they call the person: Mum, Papa, my boss.",
      "asks": "What to share, each one way. scope: \"free_busy\" (find a time from free and busy times, never events), \"eta\" (about how far away someone is, from their live location), \"care_reminders\" (reminders set for someone), \"escalate\" (told if someone doesn't tap a reminder in time), \"scam_alerts\" (told when a message someone asks about has signs of a scam, never the message), \"spend_approval\" (spends over capMinor in currency wait for the other's tap). whose: \"theirs\" is the invited person's (their reminders, their free times, their spends), \"mine\" is the person's own, \"both\" is each way."
    }
  }
}
---
Invite someone into their circle, when they ask ("add Mum to my circle so I can set her medicine reminders and know if she doesn't take them", "let my brother and me find times from our calendars", "spends over ₹20,000 should need my wife's OK"). It sends them a link and a code to pass on, in their own chat. The person invited sees every line and agrees in their own chat, then they confirm it's them. Nothing is shared before both. Say it back in one line.
