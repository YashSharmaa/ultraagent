---
{
  "id": "tool/manage-browsers",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/manage_browsers.ts",
    "person": "founders"
  },
  "promise": [
    "Only for a wait no question covers, such as a Link approval."
  ],
  "tool": {
    "parameters": {
      "hotel_search": "For a hotel search: open the market's hotel search on these dates instead of a start_url.",
      "hotel_search.place": "The place they named, as they named it, such as Marina Bay, Singapore.",
      "hotel_search.check_in": "Check-in, as YYYY-MM-DD.",
      "hotel_search.check_out": "Check-out, as YYYY-MM-DD.",
      "hotel_search.currency": "The currency their price limit is in, as ISO 4217 (SGD for 'under SGD 250'), so the prices show in it. Leave out when they gave none.",
      "timeout_seconds": "How long the browser may sit idle before it closes, 60 to 3600 seconds. Left out, 10 minutes. Only for a wait no question covers, such as a Link approval."
    }
  }
}
---
Open, look up or close a browser for this job. Create one browser at the job's start_url and reuse it: one job stays on one site. For a hotel search, give hotel_search (the place, check_in, check_out and adults) instead, and it opens on the hotel search's results for those dates. Close it with delete when the job ends, unless it is waiting on the person. Whatever is left open closes when the job ends. Browsers keep no saved logins.
