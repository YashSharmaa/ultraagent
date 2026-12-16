---
{
  "id": "tool/show-page",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/show_page.ts",
    "person": "founders"
  },
  "tool": {
    "parameters": {}
  }
}
---
Show them a public web page as it looks on a phone, in about 3 seconds, with no job: our own browser opens the address, takes a picture of the first screen (up to 3 screens when they ask for more), sends the pictures to their chat with the page's link, and closes. Use it for "show me this page", "what does their site look like", or a link they sent. Not for anything behind a login, and not to read or act on a page: that is a browser job, start_task with kind browser. It returns whether pictures went, and what the browser met (ok, blocked, error, challenge, empty). Say one short line after it, and nothing about what the pictures show.
