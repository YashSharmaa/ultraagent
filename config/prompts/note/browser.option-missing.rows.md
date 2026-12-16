---
{
  "id": "note/browser.option-missing.rows",
  "kind": "note",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/subagents/browser-agent/lib/session.ts",
    "person": "founders"
  },
  "slots": {
    "count": "number",
    "refs": "id"
  }
}
---
Nothing in that list matches what was asked, so nothing was chosen. The list it opened shows {{count}} choices, each now in the reading as an option (refs {{refs}}): read the page again and press the one that matches with click, or tell them which choices there are and ask which they want.
