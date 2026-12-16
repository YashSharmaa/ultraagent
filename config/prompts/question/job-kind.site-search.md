---
{
  "id": "question/job-kind.site-search",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/orchestration/job-kind.ts jobKindQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "needs_a_sites_own_search",
    "whenTrue": "They want the live options themselves to choose or book from: hotels or stays on their dates, tickets to an event or a show, a table at a restaurant, a rental; or pressing, filling in, signing in, booking or signing up on a site.",
    "whenFalse": "It is answered by reading pages: facts, news, advice, reviews, a plan, an itinerary or a budget with typical prices, or comparing services, plans, banks or insurance, or a product to buy from shops.",
    "thresholds": {}
  }
}
---
Does the job in `job` need live options, prices or availability that only a website's own search or booking pages show, or something done on a site, given what the person said in `person_asked`?
