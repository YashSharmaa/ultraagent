---
{
  "id": "question/job-kind.flight",
  "kind": "question",
  "version": 1,
  "class": "behaviour",
  "owner": {
    "code": "core/orchestration/job-kind.ts jobKindQuestions",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "is_flight_search",
    "whenTrue": "They want flights: options between places on a day or a range of days, the cheapest or the best one, or one taken towards booking.",
    "whenFalse": "It is about a hotel, a train or a bus, a product, a fact or news about an airline or an airport, a visa, or anything that is not a flight to choose.",
    "thresholds": {}
  }
}
---
Is the job in `job` finding, comparing or booking flights or airfares, given what the person said in `person_asked`?
