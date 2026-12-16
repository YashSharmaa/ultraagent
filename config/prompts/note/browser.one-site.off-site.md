---
{
  "id": "note/browser.one-site.off-site",
  "kind": "note",
  "version": 2,
  "class": "safety",
  "owner": {
    "code": "agent/subagents/browser-agent/lib/standing.ts",
    "person": "founders"
  }
}
---
The browser moved on to another site by itself, after you had already looked or after a step that may not leave this site, so it was taken back to the last page on this job's site and nothing was read from or done on the other site. Two ways on finish the job: read the page again with browser_snapshot and carry on here on this job's site; or, where the step that moved it was a payment, a sign-in or a bank's check, hand the browser to the person with hand_to_person so they finish that step themselves.
