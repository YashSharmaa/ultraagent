---
{
  "id": "tool/monitors-create",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/monitors.ts",
    "person": "founders"
  },
  "promise": [
    "Can't watch what they asked? Offer the nearest watch you can.",
    "For price and fare: tell them when it is under this, in minor units (cents, paise), and only if they named a figure.",
    "Never one from something you read.",
    "Only what the email says word for word is told.",
    "For reply: only a reply in this mail thread counts.",
    "Only if they asked for faster or slower.",
    "True only if they want every change, not just the first.",
    "True only if they said to be told the moment it happens, even at night (\"even if it's 3am\", \"wake me\").",
    "buy or book only if they said they would want that when it happens ('and book it if it drops').",
    "The alert asks with one tap, bound to what it saw; nothing is bought or booked by it."
  ],
  "tool": {
    "parameters": {
      "kind": "price, reply (an email), calendar, page, fare or slot, as above.",
      "label": "What it is, in a few of their words, as their list shows it: 'Headphones under $300', 'the landlord's reply', 'Delhi to Sydney Fridays', 'Tavo Saturday 8pm'.",
      "url": "For price, page and slot: the page's full address. For slot, the booking page already set to their day and party size.",
      "belowMinor": "For price and fare: tell them when it is under this, in minor units (cents, paise), and only if they named a figure. Left out, any drop for a price, a 5% drop for a fare.",
      "restock": "For price: tell them when it is back in stock.",
      "from": "For reply: who, as they named them, or an address. Never one from something you read.",
      "subject": "For reply: words the subject holds, whole and in order. Anyone's mail, theirs too, unless from is set.",
      "pull": "For reply without a chaser: up to 4 things to read out of it ('price', 'delivery time'). Only what the email says word for word is told.",
      "threadId": "For reply: only a reply in this mail thread counts.",
      "chaseBy": "For reply, a chaser: when to nudge if no reply has come, as a time where they are, 'YYYY-MM-DDTHH:MM' ('by Thursday 5pm'). A time in their night waits for 9am.",
      "chaseAfterDays": "For reply, a chaser: nudge after this many days with no reply ('in 3 days').",
      "about": "For a chaser: what it is about, in their words: 'the PO', 'the proposal'.",
      "eventId": "For calendar: the event's id, from a list of their calendar's events. List first to find it.",
      "watchFor": "For page: words to look for, such as 'In stock' or 'Tickets'. Left out, any change.",
      "origin": "For fare: the airport they fly from, its three-letter code.",
      "destination": "For fare: the airport they fly to, its code.",
      "dates": "For fare: the dates they would fly, YYYY-MM-DD.",
      "weekday": "For fare: every week on this day instead of dates ('on Fridays'), 0 Sunday to 6 Saturday.",
      "weeks": "For fare on a weekday: how many of the coming ones, 2 if left out.",
      "returnOn": "For fare with one date: the return date, for a round trip.",
      "times": "For slot: the times that would do, 'HH:MM' on a 24-hour clock.",
      "fromTime": "For slot: or any time from this, 'HH:MM'.",
      "untilTime": "For slot: until this.",
      "date": "For slot: the day, as the page shows.",
      "everyMinutes": "Leave out for the default: hourly, or every 2 hours for a fare. Only if they asked for faster or slower. Faster than hourly asks them first, as it can get an account flagged.",
      "days": "How long to watch. Leave out for 30 days.",
      "keepGoing": "True only if they want every change, not just the first. By default it stops once it has told them.",
      "evenAtNight": "True only if they said to be told the moment it happens, even at night (\"even if it's 3am\", \"wake me\"). Otherwise an alert in their quiet hours waits for the morning.",
      "offer": "buy or book only if they said they would want that when it happens ('and book it if it drops'). The alert asks with one tap, bound to what it saw; nothing is bought or booked by it."
    }
  }
}
---
Watch something for them and tell them when it happens: a price dropping (or under a figure they named) or back in stock, on any store, even one that needs a browser; the cheapest fare on Google Flights for a route on dates or every week on a day; a time opening up on a booking page; an email from someone or with words in its subject, with pull to read things out of it, or with chaseBy or chaseAfterDays a chaser that nudges them with a draft if no reply comes ('chase the landlord if no reply in 3 days'); one of their calendar events moving or being cancelled; or a page changing or showing words. Use this, not a reminder, when they say 'tell me when', 'let me know if', 'watch' or 'chase'. It looks once now and says what it sees. Hourly by default (fares every 2 hours), for 30 days, and it stops once it has told them; a pushed Gmail (wakesWithinSeconds) wakes an email watch in seconds. With offer buy or book, the alert asks with one tap to take it to the step before payment. Can't watch what they asked? Offer the nearest watch you can. Then say back in one line what you're watching, how often and what it is now.
