---
{
  "id": "tool/linkedin-post",
  "kind": "tool",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/tools/social.ts",
    "person": "founders"
  },
  "promise": [
    "They are asked once with the words shown, and it goes only on that yes.",
    "\"public\" unless they said connections only.",
    "Never for anything else on LinkedIn: no messages, no invitations, no reading anyone's profile."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Post on their LinkedIn, in their name, through LinkedIn's own API: exactly the words they gave or approved, nothing added. They are asked once with the words shown, and it goes only on that yes. "public" unless they said connections only. Not connected: call connect-account with provider "linkedin" and abilities ["social.post"]. Never for anything else on LinkedIn: no messages, no invitations, no reading anyone's profile.
