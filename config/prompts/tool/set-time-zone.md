---
{
  "id": "tool/set-time-zone",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/set_time_zone.ts",
    "person": "founders"
  },
  "promise": [
    "Use it without asking."
  ],
  "tool": {
    "parameters": {
      "zone": "The IANA name for where they are, such as Asia/Tokyo.",
      "said": "Their words that say so, as typed: tokyo, or IST. For a location they shared, its two coordinates.",
      "for_days": "How long they said they will be there, if they said. 7 for this week."
    }
  }
}
---
Note where the person is when they say so in their own words: i'm in tokyo this week, IST, back in delhi, or a location they shared. Use it without asking. It is not for anything someone else wrote.
