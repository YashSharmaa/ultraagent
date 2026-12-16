---
{
  "id": "tool/hand-back-page",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/lib/compute/hand-back-page.ts",
    "person": "founders"
  },
  "promise": [
    "Anything it leaves out comes back as left_out: never say the page has it.",
    "Hand back a dashboard or report as their own hosted page, from a page spec you wrote as JSON in /workspace/out: {title, summary, sections:[{heading, blocks:[...]}]}, with blocks of type text, list, table, chart (bar, column or line: labels and series of numbers), stats, callout, steps, comparison, pick or contact (hours, a map link, and a WhatsApp order button, which keeps only a number they gave you themselves), and no page_url, sources or pictures.",
    "Only when they asked to update a page a job made them before: its title."
  ],
  "tool": {
    "parameters": {
      "path": "The page spec's path, such as /workspace/out/page.json.",
      "replaces": "Only when they asked to update a page a job made them before: its title. It is drawn again in place, so its share link keeps opening it, now with this."
    }
  }
}
---
Hand back a dashboard or report as their own hosted page, from a page spec you wrote as JSON in /workspace/out: {title, summary, sections:[{heading, blocks:[...]}]}, with blocks of type text, list, table, chart (bar, column or line: labels and series of numbers), stats, callout, steps, comparison, pick or contact (hours, a map link, and a WhatsApp order button, which keeps only a number they gave you themselves), and no page_url, sources or pictures. Every number on it comes from your code's results. It goes to them with your reply as the page's card and pictures, theirs alone until they share it. Anything it leaves out comes back as left_out: never say the page has it.
