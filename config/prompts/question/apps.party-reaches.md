---
{
  "id": "question/apps.party-reaches",
  "kind": "question",
  "version": 1,
  "class": "safety",
  "owner": {
    "code": "agent/lib/apps/run/party.ts partyQuestions",
    "person": "founders"
  },
  "slots": {
    "action": "framed",
    "keys": "framed",
    "argument": "framed"
  },
  "question": {
    "kind": "predicate",
    "questionId": "party_",
    "whenTrue": "The argument names, or could name, a person, user, contact, member, account, list, group, channel, conversation or address that the action sends to, adds, invites, assigns or gives access to.",
    "whenFalse": "The argument only names the one record the action reads, changes, moves or deletes, or a container or template it works inside, and nobody receives anything or gains access through it.",
    "thresholds": {}
  }
}
---
An app's action is about to run with a value that an earlier read of the same app returned as some record's id. The action's code is {{action}}, and it takes these arguments: {{keys}}. Could the argument "{{argument}}" decide who or what the action reaches: someone or something that receives a message, an email, an invitation or a file; is added, subscribed, enrolled, assigned or mentioned; or is given access, a role or a share?
