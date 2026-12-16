---
{
  "id": "tool/hand-to-person",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/hand_to_person.ts",
    "person": "founders"
  },
  "promise": [
    "The link goes to them directly, and you never see it or what they type.",
    "While they hold it, every other browser tool refuses.",
    "Hand this browser to the person for something only they should do, and wait until they hand it back: a CAPTCHA, a one-time code or push approval, 3-D Secure, a login with no saved vault entry, details they would rather type themselves, or when they asked to do it.",
    "The page must show it, and site is the site the page is on."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Hand this browser to the person for something only they should do, and wait until they hand it back: a CAPTCHA, a one-time code or push approval, 3-D Secure, a login with no saved vault entry, details they would rather type themselves, or when they asked to do it. The page must show it, and site is the site the page is on. The link goes to them directly, and you never see it or what they type. While they hold it, every other browser tool refuses. It returns how it ended. After handed_back, call browser_snapshot before anything else, and press nothing that commits unless they ask again.
