---
{
  "id": "note/browser.focus-moved",
  "kind": "note",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/subagents/browser-agent/lib/session.ts",
    "person": "founders"
  }
}
---
Focus was not on that field when a key was to go, or the page moved it away while it was being typed into, so the step stopped there and was refused: no more keys went, and a key the page took into another field was taken out of it again. Read the page again before anything else. Their details are not typed into this page by keys again: where a field will not take them another way, stop and hand back what you found.
