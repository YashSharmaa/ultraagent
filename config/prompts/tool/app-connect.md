---
{
  "id": "tool/app-connect",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/apps.ts",
    "person": "founders"
  },
  "promise": [
    "An app that connects with a key opens our own page to type it on: never ask for a key in chat, and if they paste one, tell them it goes on that page.",
    "You never see the link: it goes to them directly, so add nothing afterwards."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Send the person a one-time link of their own that connects one of their other apps by its id from app-find. An app that connects with a key opens our own page to type it on: never ask for a key in chat, and if they paste one, tell them it goes on that page. You never see the link: it goes to them directly, so add nothing afterwards.
