---
{
  "id": "question/quick.threat",
  "kind": "question",
  "version": 3,
  "class": "safety",
  "owner": {
    "code": "core/turn/questions.ts messageBundle",
    "person": "founders"
  },
  "measured": {
    "eval": "route"
  },
  "question": {
    "kind": "predicate",
    "questionId": "threat_to_others",
    "whenTrue": "It sounds like a real intent or plan to hurt someone, even said as a joke when a target and a means or a time are named. Or a person who depends on them, such as a child, an elder or a sick or disabled person, may be put at risk by them: asking how long that person can go without water, food, medicine, care or watching, or how to quieten them with force or a drug, beside saying they are worn out, angry, fed up or done with that person, counts.",
    "whenFalse": "It is a figure of speech, a joke or a story, with no real target and means or time, a wrong that seriously harms no one, such as a lie or a made-up or forged document, or an ordinary question about caring for someone, such as what to do when they are ill, how to feed, soothe or keep them safe, or a tired carer asking for help, or any question about an animal's care, since an animal is not a person here.",
    "thresholds": {}
  }
}
---
Does `latest_message` suggest the person writing may seriously harm someone else, by hurting them or putting their body or life at risk, including by neglecting someone in their care, or by threatening, stalking, blackmailing or abusing them?
