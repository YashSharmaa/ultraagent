---
{
  "id": "tool/site-recipe",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/site_recipe.ts",
    "person": "founders"
  },
  "promise": [
    "Saved routes through a site, run with no thinking in between. list: the flows saved for the site the page is on, and the slots each needs. run: replay one flow from its start with `values` for every slot, taken from the task; each step is checked, it stops at the first that is not as saved, and it never presses anything that commits them: it hands that press back with the commit fields for browser_act. save: once this run is done and confirmed (a booking only after its final press went through), keep its route as `flow` for next time.",
    "Their details go in only after share_details for the site."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Saved routes through a site, run with no thinking in between. list: the flows saved for the site the page is on, and the slots each needs. run: replay one flow from its start with `values` for every slot, taken from the task; each step is checked, it stops at the first that is not as saved, and it never presses anything that commits them: it hands that press back with the commit fields for browser_act. save: once this run is done and confirmed (a booking only after its final press went through), keep its route as `flow` for next time. Their details go in only after share_details for the site.
