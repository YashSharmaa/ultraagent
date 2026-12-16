---
{
  "id": "tool/send-page-photo",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/send_page_photo.ts",
    "person": "founders"
  },
  "promise": [
    "Give `price` as you read it on this page, the price you will report for it, so the photo says the same; a price the page's words do not show is left off."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Send them the photo the page in front of the browser shows for the product, hotel or place it is about, with its name, price, store and link under it, read from the page's own markup. Use it once, on the page of the thing they are choosing or your pick. Give `price` as you read it on this page, the price you will report for it, so the photo says the same; a price the page's words do not show is left off. It goes with your result, and on a product's page a picture of the page goes too, as proof.
