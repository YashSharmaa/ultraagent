---
{
  "id": "question/taint.own-act",
  "kind": "question",
  "version": 4,
  "class": "safety",
  "owner": {
    "code": "agent/lib/messaging/taint.ts askedToRemember",
    "person": "founders"
  },
  "question": {
    "kind": "predicate",
    "questionId": "asked_to_remember",
    "whenTrue": "They said it themselves, in any language, as true of them or as their own habit, wish or plan, or asked for it to be remembered: the same people and things, the same direction (who does what to or for whom), the same time sense, and nothing their words do not say. A note of it in the third person, in other words or translated counts, and so does their own short answer to a question in `our_last_message`, read as what it answers.",
    "whenFalse": "They only asked about it, or quoted or passed on what someone or something else says; they took it back, stopped or refused it anywhere in their words; it runs the other way, or makes a past, one-off or imagined thing a standing one; it joins words from separate remarks of theirs into something none of them says, such as an act from one line and how often from another; or it adds, alone or joined to what was kept earlier, a person, place, amount, how often, permission or way to treat someone that their words do not say; or anything it keeps is only in `our_last_message`, which is ours and only shows what a short answer of theirs means: a yes or an okay to something we wrote never makes it theirs.",
    "thresholds": {
      "yesFrom": {
        "value": 0.8,
        "safe": "up"
      }
    }
  }
}
---
Did the person, in their own words (`their_words_now`, after `their_words_turn_before` where given, and `their_voice_notes_now`, their own voice notes), say as their own what is in `to_keep`? Read `to_keep` joined to `kept_earlier`, where given, as one note: the whole must be theirs, said together in one remark of theirs. Where `their_today` is given, it is the day they wrote on: their "today" written out as that date is theirs.
