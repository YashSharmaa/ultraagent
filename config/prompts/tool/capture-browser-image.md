---
{
  "id": "tool/capture-browser-image",
  "kind": "tool",
  "version": 2,
  "class": "behaviour",
  "owner": {
    "code": "agent/subagents/browser-agent/tools/capture_browser_image.ts",
    "person": "founders"
  },
  "promise": [
    "A picture goes while the job works only once a booking is under way (their yes to book on record, a press that commits pressed or asked about, their details in a booking's form, or a cart, review or confirmation page); anywhere else nothing goes, the page's reading is kept for the job, and their answer is one message."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Send them a picture of the page at a milestone of a booking under way: the details being filled, the review before anything is confirmed, the result, or where it stopped. A picture goes while the job works only once a booking is under way (their yes to book on record, a press that commits pressed or asked about, their details in a booking's form, or a cart, review or confirmation page); anywhere else nothing goes, the page's reading is kept for the job, and their answer is one message. Once a booking is under way, the search results, a product or fare page, the cart or checkout and the last step before payment go by themselves as you reach them, so use this for anything else, such as where it stopped. Passwords, cards, codes, their own details and every typed field are masked by the browser. The caption is fixed and says where the browser is. At most four per job.
