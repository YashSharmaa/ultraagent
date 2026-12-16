---
{
  "id": "message/stage.booking-shown",
  "kind": "message",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/orchestration/fan-in.ts (resultWords), the first line of an answer whose booking stopped at a details or review page: what that page shows (RSA110)",
    "person": "founders"
  },
  "slots": {
    "shown": "untrusted"
  }
}
---
Here's what the page I stopped at shows: {{shown}}.
