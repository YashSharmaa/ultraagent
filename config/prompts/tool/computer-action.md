---
{
  "id": "tool/computer-action",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/computer_action.ts",
    "person": "founders"
  },
  "promise": [
    "Only for a page that is mostly drawn, or after two browser_act steps did nothing; it refuses otherwise.",
    "It cannot press anything that commits them, never types an email or a phone number, and types their name, address or date of birth only after share_details for that site: use browser_act for those, so they can be asked."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Look at the page as a picture and act by coordinates. Only for a page that is mostly drawn, or after two browser_act steps did nothing; it refuses otherwise. It cannot press anything that commits them, never types an email or a phone number, and types their name, address or date of birth only after share_details for that site: use browser_act for those, so they can be asked. Ends with a picture of the page.
