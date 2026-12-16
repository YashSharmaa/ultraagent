---
{
  "id": "tool/browser-act",
  "kind": "tool",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/browser_act.ts",
    "person": "founders"
  },
  "promise": [
    "It returns the page as browser_snapshot does, and for each action confirmed (by the page, or by the site taking it when the page looks the same), refuted (nothing happened, try another way) or inconclusive (read the result, never repeat it on that account), with a cause and a why line to follow: dropped, missed, state (something is in the way or the site said no) or race (never press again).",
    "Their name, email or phone go into a site only after share_details.",
    "Never type a password, card or code."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Act in the page, by refs from the latest reading: click, fill, select, check, press a key, navigate on the same site, go back, scroll (the page, or a box marked |scroll| by its ref, by pages), or find_text (find elements by words anywhere in the page, such as a link left out of a long menu). Send one action, or up to five in `actions`, which run in order and stop at the first that moves to a new page or does nothing: fill a whole form and press its Continue in one call. A date is filled as YYYY-MM-DD. After a fill into a field that suggests, press one of its `suggestions` by ref. A press on the page's own link to another site goes on there; no other site's address is navigated to. Give each an expect: what the page should show afterwards. Give memory: one line of what is done and what is next. It returns the page as browser_snapshot does, and for each action confirmed (by the page, or by the site taking it when the page looks the same), refuted (nothing happened, try another way) or inconclusive (read the result, never repeat it on that account), with a cause and a why line to follow: dropped, missed, state (something is in the way or the site said no) or race (never press again). A press that commits them, such as book, pay, order, confirm, cancel, delete or accept, is sent back with the exact commit fields to send, alone, so they can be asked. Their name, email or phone go into a site only after share_details. Never type a password, card or code.
