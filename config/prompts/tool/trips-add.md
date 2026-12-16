---
{
  "id": "tool/trips-add",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/trips.ts",
    "person": "founders"
  },
  "promise": [
    "Pass no flight details: our code reads the ticket itself, keeps only what it says word for word, pins the itinerary at the top of the chat, and sends check-in when it opens and the flight's status on the day."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Take on a trip from a flight ticket they sent here: an e-ticket, an itinerary or a booking confirmation they forwarded, or its PDF. Pass no flight details: our code reads the ticket itself, keeps only what it says word for word, pins the itinerary at the top of the chat, and sends check-in when it opens and the flight's status on the day. from: forward for words they forwarded, file for a PDF or document they sent. Then say the line it gives you, as it is.
