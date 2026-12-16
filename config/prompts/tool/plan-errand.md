---
{
  "id": "tool/plan-errand",
  "kind": "tool",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/errands.ts",
    "person": "founders"
  },
  "promise": [
    "Steps, in order, each reading only steps before it by `from` (its place from 1): job (a worker: research, shopping, browser, flight, connector for their own mail and calendar, or code over their files on its own machine; legs up to 6 for long work; only new or moved to say only what changed), watch (a price, fare, slot, page, reply or calendar watch, as monitors-create takes it), wait (until, hours, or for paid), ask (one question; a no ends it), act (checkout for the store's or site's own page a price, page or slot watch reads; flight only for a Google Flights fare, after a fare watch or a flight job; calendar_add; reminder; mail_send with the exact words; crm_write with the record id a crm read handed over and each change, and crm when more than one CRM is connected; Affinity takes a note only), make (page, document, or draft for a turn to write) and tell (what a step found).",
    "repeat runs it every day or week at a time until a date, and needs a job with only and a tell.",
    "Code decides whether it can run and says it back with Start and No: nothing runs before their yes, which then covers checkout, fares, calendar entries and reminders within the total, the site and refundable only.",
    "Paying is always theirs.",
    "Use start_task for one job, monitors-create for one watch, and this only when steps chain."
  ],
  "tool": {
    "parameters": {}
  }
}
---
Carry one errand of several steps that depend on each other, or that wait on a time, a hit or their answer, as one chain with its own #n: 'when the Delhi to Sydney fare drops under ₹60k, take it to checkout and add it to my calendar', 'find 2BHKs in Indiranagar under ₹45k and send me new ones each evening for two weeks'. Steps, in order, each reading only steps before it by `from` (its place from 1): job (a worker: research, shopping, browser, flight, connector for their own mail and calendar, or code over their files on its own machine; legs up to 6 for long work; only new or moved to say only what changed), watch (a price, fare, slot, page, reply or calendar watch, as monitors-create takes it), wait (until, hours, or for paid), ask (one question; a no ends it), act (checkout for the store's or site's own page a price, page or slot watch reads; flight only for a Google Flights fare, after a fare watch or a flight job; calendar_add; reminder; mail_send with the exact words; crm_write with the record id a crm read handed over and each change, and crm when more than one CRM is connected; Affinity takes a note only), make (page, document, or draft for a turn to write) and tell (what a step found). Each label names the thing in a few words, no verb ('the Delhi to Sydney fare', not 'Watch the fare'). Times of day are HH:MM, 24-hour. repeat runs it every day or week at a time until a date, and needs a job with only and a tell. Code decides whether it can run and says it back with Start and No: nothing runs before their yes, which then covers checkout, fares, calendar entries and reminders within the total, the site and refundable only. A send or a CRM write still asks with its exact words, on its own yes. Paying is always theirs. Use start_task for one job, monitors-create for one watch, and this only when steps chain.
