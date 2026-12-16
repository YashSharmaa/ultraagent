---
{
  "id": "tool/finish-task",
  "kind": "tool",
  "version": 9,
  "class": "behaviour",
  "owner": {
    "code": "agent/tools/tasks.ts finishTask",
    "person": "founders"
  },
  "promise": [
    "Never restate a row's counts or dates in a claim of your own.",
    "Write each name and value you read; where you do not know one, say it in plain words, never as a slot in brackets to fill in.",
    "Every figure, name or link in it is one their own words or your claims give; never a slot in brackets to fill in.",
    "Write each claim as the fact itself, with no label of yours in front of it.",
    "Where you read a document of theirs, a claim says what one clause or row says, as it says it; what you would change goes in plan or a part's detail, and wording you propose is never in quote marks.",
    "The one thing you could not see that would change the order, in a sentence, as they would care about it: never how you searched or what a search did not find, and never the subject of a mail they did not ask about.",
    "What they asked you to write (a draft, a message, rewritten lines, objections or an argument) goes whole in written, never as a claim or a part, and every fact in it is one your claims give.",
    "It goes to them as written by us, first, and never as a claim or a part.",
    "Every figure, name, price, quote or link in it is one their own words or your claims give, word for word; never a slot in brackets, and never a figure of your own such as a meeting length."
  ],
  "tool": {
    "parameters": {
      "grid": "When your job lists numbered items for one option of a comparison: a row for each item you found, in the list's order. item is its number; cells is its short answer for each of its headings in order, or one where it has none, in the words of what you read; rests_on is the claims that state them.",
      "parts.advice": "Set true for a part that asks what they should do, ask or plan rather than what is so. Its answer is then your own suggestion in your own words, in whole sentences, and any figure, name or link in it is one their own words or your claims give.",
      "ranking": "When they ask which, who, where to focus, what first or for the best: your order, best first, up to 10. Each item is an option your claims name, resting on them, or a row of their records by its row id, with one reason in your own words. The order and the reasons go to them as yours; every figure, name or link in them is one a claim or a row states.",
      "ranking.items.row": "A row id tally handed you (such as m1.7), for an item that is one of their own records' rows: our code says its line, so give no option and no rests_on.",
      "ranking.items.option": "The option, as the claims it rests on name it, for an item that is not a row; or, for a choice they set (a yes or a no, one of their own alternatives), in their own words exactly.",
      "ranking.skip": "One option to skip and why, where one stands out, resting on the claims that show it.",
      "ranking.caveat": "The one thing you could not see that would change the order, in a sentence, as they would care about it: never how you searched or what a search did not find, and never the subject of a mail they did not ask about.",
      "ranking.next": "The one next step to offer: draft_mail for short notes to the top few in their own mailbox, calendar, find_time, target_list, deeper for what to look into next, or other; detail says it in a few words.",
      "rows": "Row ids tally handed you, for a list they asked for (such as everyone at a bank): each is said as found by our code's own line for it, in your order. Never restate a row's counts or dates in a claim of your own.",
      "parts.detail": "For a suggestion: your fuller answer to that part, in whole sentences, for the document they get: the reasoning and the specifics, built on what they told you of their own work and on your claims. Write each name and value you read; where you do not know one, say it in plain words, never as a slot in brackets to fill in.",
      "parts.rests_on": "Claims it rests on, by place from 0. A suggestion may rest on none, when it stands on what they told you alone.",
      "plan": "When they ask for a strategy, a plan or what to do about their own product or work: the one recommendation, then the steps in order. It goes to them as yours, said once. Every figure, name or link in it is one their own words or your claims give; never a slot in brackets to fill in.",
      "plan.recommendation": "Your one recommendation, first, in two to four whole sentences.",
      "plan.steps": "The steps in order, each one whole sentence they can act on.",
      "written": "When they ask you to write something for them (a draft email, a message to paste, rewritten headlines, the objections a reader would raise, an argument or an opinion): the work itself, apart from your claims, each piece in the form they asked for. It goes to them as written by us, first, and never as a claim or a part.",
      "written.asked": "The form they asked for, in their words, as its heading: Cold email, Three new headlines, Objections a CFO would raise.",
      "written.text": "The piece itself, whole, one line to each line of it, in sentence case. An objection or an argument names the fact it rests on. Every figure, name, price, quote or link in it is one their own words or your claims give, word for word; never a slot in brackets, and never a figure of your own such as a meeting length.",
      "written.rests_on": "The claims whose facts it uses, by place from 0, or none where it stands on their words alone."
    }
  }
}
---
Hand back what you found, each claim one checkable fact citing what backs it. Write each claim as the fact itself, with no label of yours in front of it. Where you read a document of theirs, a claim says what one clause or row says, as it says it; what you would change goes in plan or a part's detail, and wording you propose is never in quote marks. Something you looked for and did not find is no claim: say it in could_not_check. A judgment is no gap and no claim: where they asked which, who or what first, rank it in ranking; where they asked what to do or to decide, give your own read in plan, said as yours. What they asked you to write (a draft, a message, rewritten lines, objections or an argument) goes whole in written, never as a claim or a part, and every fact in it is one your claims give. This ends your work.
