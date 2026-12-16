---
{
  "id": "tool/automations-create",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/automations.ts",
    "person": "founders"
  },
  "promise": [
    "Or a countdown to something scarce opening (Tatkal, a ticket sale, a visa slot), which rings and never books.",
    "countdown: counts down to when something scarce opens (Tatkal, a ticket sale, a visa slot) and rings before it, and never books.",
    "What each run looks at, in code with no model: fare (the cheapest on Google Flights for a route), price (a product page), page (a page's words), slot (a booking page's open times), weather (today's, in a city), code (a recipe of theirs by name, run offline before the time they named; only at a time on their days), none.",
    "For above or below: their figure in that figure's own unit, only if they named one ('fees over 3%' is 3).",
    "When a run says anything, compiled to code: always; under (belowMinor); drop or moved (percent, since the last run); new (only what's new); appears or disappears (phrase); rain (chance); hotter or colder (celsius); above or below (value, a recipe's figure).",
    "For under: their figure in minor units (paise, cents), only if they named one.",
    "Leave out for tell only.",
    "Never for tickets, Tatkal or appointment slots.",
    "For countdown: the official page it opens on, only one they gave or the official site."
  ],
  "tool": {
    "parameters": {
      "kind": "standing: runs on its trigger and tells them when its condition holds. countdown: counts down to when something scarce opens (Tatkal, a ticket sale, a visa slot) and rings before it, and never books.",
      "label": "A few of their words, as its card shows it: 'Goa fares, Fridays'.",
      "days": "When it runs: the days, 0 Sunday to 6 Saturday, where they are, with at: 'every Friday' is [5], 'weekdays' [1,2,3,4,5].",
      "at": "The time on those days, where they are, 24-hour: '18:00'.",
      "placeName": "Instead of a time, a place of theirs it runs at: 'work', 'home'. With on, and here or latitude and longitude.",
      "here": "The place is where they are now: the location they just shared, or are sharing live.",
      "fallbackAt": "For a place: the time it goes anyway when they aren't sharing where they are: '18:00'.",
      "read": "What each run looks at, in code with no model: fare (the cheapest on Google Flights for a route), price (a product page), page (a page's words), slot (a booking page's open times), weather (today's, in a city), code (a recipe of theirs by name, run offline before the time they named; only at a time on their days), none.",
      "recipe": "For code: one of their recipes, as recipes-list names it.",
      "figure": "For code with above, below, drop or moved: which of the recipe's figures it compares, by its name or their word for it.",
      "value": "For above or below: their figure in that figure's own unit, only if they named one ('fees over 3%' is 3).",
      "origin": "For fare: the airport they fly from.",
      "fareDatesKind": "For fare: next_weekend (the first Friday at least three days ahead, back Sunday), weekday (the next few of one), or dates.",
      "url": "For price, page and slot: the page's full address.",
      "city": "For weather: the city.",
      "condition": "When a run says anything, compiled to code: always; under (belowMinor); drop or moved (percent, since the last run); new (only what's new); appears or disappears (phrase); rain (chance); hotter or colder (celsius); above or below (value, a recipe's figure).",
      "belowMinor": "For under: their figure in minor units (paise, cents), only if they named one.",
      "say": "Their own few words a run says when it holds: 'take an umbrella'.",
      "commit": "What a tap on a run's card then does, in order, each asking on its own: flight (a fare to the step before payment), checkout (a product to it), book (a booking page's time to the step before it books), calendar (on their calendar). Leave out for tell only. Never for tickets, Tatkal or appointment slots.",
      "what": "For countdown: what opens, in their words: 'Tatkal for the Rajdhani on 14 Nov'.",
      "opensAt": "For countdown: when it opens, where they are, 'YYYY-MM-DDTHH:MM'.",
      "link": "For countdown: the official page it opens on, only one they gave or the official site."
    }
  }
}
---
Set up an automation they describe: a trigger (a time on their days, or arriving at or leaving a place of theirs), what each run looks at (a fare, a price, a page, a booking page's times, the weather), when a run speaks (a condition compiled to code), and what a tap on its card then does (commit steps that each ask on its own; none pays). Or a countdown to something scarce opening (Tatkal, a ticket sale, a visa slot), which rings and never books. Its card goes in the chat with Run now, Pause, Edit and Delete. Use monitors-create for a plain 'tell me when', and schedules-create for a plain reminder at a time. Then say back in one line what it does and when it first runs.
