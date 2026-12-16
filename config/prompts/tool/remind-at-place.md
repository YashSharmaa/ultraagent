---
{
  "id": "tool/remind-at-place",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/automations.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {
      "say": "What to remind them of, in their words: 'pick up the dry cleaning'.",
      "placeName": "Their word for the place: 'work', 'home'.",
      "on": "When they get there, or when they leave.",
      "here": "The place is where they are now: the location they just shared or are sharing live.",
      "fallbackAt": "A time it goes anyway when they aren't sharing where they are: '18:00'. Suggest one for a leaving.",
      "days": "For one that repeats: the days, 0 Sunday to 6 Saturday. Left out, it goes once."
    }
  }
}
---
Remind them of something when they leave or reach a place of theirs ('remind me to pick up the dry cleaning when I leave work'). It goes off from the location they share live, and at fallbackAt when they aren't sharing. The place is where they are now (here), a location they shared, or one of theirs already set by that name; with none, it says to ask them to share their location there. Then say back in one line when it goes.
