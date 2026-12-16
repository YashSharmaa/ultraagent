/**
 * What a group and its owner read about polls, splits, reminders and pauses, in fixed words a model
 * never writes (decisions GR7 to GR16). Sentence case, short and warm (WV1). `{{owner}}` is the
 * first name of the person the agent works for, as a label; `{{group}}` the group's name;
 * `{{name}}` in a line about a share is the name the owner gave that person. Wording changes here
 * or in `copy.groups` in the config.
 */
import { z } from "zod";

const copyText = z.string().min(1);

export const groupCopySchema = z.strictObject({
  // Polls (GR8, GR12). The question of a poll asked for them from their own chat starts with this.
  pollAskedFor: copyText.default("{{owner}} is asking: {{question}}"),
  pollAbout: copyText.default(
    "Votes are anonymous, and the result shows when it closes, {{when}}."
  ),
  pollAboutNamed: copyText.default(
    "Votes show names here, as {{owner}} asked. It closes {{when}}."
  ),
  pollAboutAsked: copyText.default(
    "Asked for {{owner}} by their AI assistant. Votes are anonymous, and {{owner}} hears the result {{when}}."
  ),
  pollEndButton: copyText.default("End it now"),
  pollWinner: copyText.default(
    "{{question}}: {{winner}} won, {{votes}} of {{voters}} votes."
  ),
  pollTie: copyText.default(
    "{{question}}: a tie between {{options}}, {{votes}} votes each."
  ),
  pollNobody: copyText.default("{{question}}: nobody voted."),
  /** In their own chat, for a poll they asked from there. `{{tally}}` is each answer's count. */
  pollReport: copyText.default(
    '{{group}} answered "{{question}}": {{tally}}. {{voters}} voted.'
  ),
  pollReportNobody: copyText.default(
    'Nobody in {{group}} voted on "{{question}}" before it closed.'
  ),
  /** A poll whose winner has a next step, offered to the owner in their own chat only. */
  pollFollowAsk: copyText.default(
    "{{group}} picked {{winner}}, {{votes}} of {{voters}} votes. Shall I {{next}}?"
  ),
  pollFollowButton: copyText.default("Go ahead"),
  pollSkipButton: copyText.default("Not now"),
  /** What a tap on [Go ahead] says for them, as their own words to the turn that does it. */
  pollFollowWords: copyText.default("{{next}}: {{winner}}, {{group}}'s pick"),
  pollSkipped: copyText.default("Okay, I'll leave it there."),
  pollGone: copyText.default("That poll has finished already."),
  // Splits (GR11). Every figure is code's.
  splitHeading: copyText.default("{{label}}: {{total}}, split {{count}} ways"),
  splitOwes: copyText.default("{{name}} owes {{payer}} {{amount}}"),
  splitPayerShare: copyText.default(
    "{{name}} paid, and their share is {{amount}}"
  ),
  splitShare: copyText.default("{{name}} {{amount}}"),
  splitClaimed: copyText.default("{{line}}, marked paid by {{who}}"),
  splitConfirmed: copyText.default("{{line}}, paid"),
  splitCharges: copyText.default(
    "Tax, service and tip are shared by what each person had."
  ),
  splitPayUpi: copyText.default(
    "Tap your button to pay {{payer}}: it opens your UPI app with the amount filled in, and you approve it there."
  ),
  splitPayPayId: copyText.default(
    "Pay {{payer}} from your bank's app: copy the PayID and your amount."
  ),
  splitPayOwn: copyText.default(
    "Pay {{payer}} the way you usually do, then tap your button."
  ),
  splitHeld: copyText.default(
    "{{payer}}'s pay details are off for now, since someone new joined."
  ),
  splitSettled: copyText.default("All settled."),
  splitCancelled: copyText.default(
    "{{label}}: {{owner}} cancelled this split."
  ),
  splitClaimButton: copyText.default("{{name}}: I've paid"),
  splitPayButton: copyText.default("{{name}}: pay {{amount}}"),
  splitCopyPayId: copyText.default("Copy PayID"),
  splitCopyReference: copyText.default("Copy reference"),
  splitCopyAmount: copyText.default("{{name}}: copy {{amount}}"),
  splitManageButton: copyText.default("Who's paid?"),
  splitCancelButton: copyText.default("Cancel split"),
  /** The owner's own view of a split, only they see it (GR10). */
  splitManage: copyText.default("Only you see this. {{label}}:"),
  splitManageInChat: copyText.default("About {{label}} in {{group}}:"),
  splitStateOpen: copyText.default("{{name}} {{amount}}: not marked yet"),
  splitStateClaimed: copyText.default(
    "{{name}} {{amount}}: marked paid by {{who}}"
  ),
  splitStatePaid: copyText.default("{{name}} {{amount}}: paid"),
  splitConfirmButton: copyText.default("{{name}} paid"),
  splitNudgeButton: copyText.default("Remind {{name}}"),
  splitNudge: copyText.default(
    "{{name}}, a reminder from {{owner}}: your share of {{label}} is {{amount}}."
  ),
  splitNudgedOnce: copyText.default("I've reminded {{name}} once already."),
  splitGone: copyText.default("That split has ended already."),
  splitNeedsUpi: copyText.default(
    "Want a pay button on {{label}} for everyone? Tell me your UPI ID here, in our chat, and I'll add them."
  ),
  splitNeedsPayId: copyText.default(
    "Want your PayID on {{label}} for everyone? Tell me your PayID here, in our chat, and I'll add it."
  ),
  // When the room changes (GR14).
  roomJoined: copyText.default(
    "Someone new joined {{group}}. Your split there carried your {{kind}}, so I've taken it off for now. Put it back?"
  ),
  roomShowButton: copyText.default("Put it back"),
  roomHideButton: copyText.default("Keep it off"),
  roomShown: copyText.default("Done, it's back on in {{group}}."),
  roomHidden: copyText.default("Okay, it stays off in {{group}}."),
  upiKind: copyText.default("UPI ID"),
  payIdKind: copyText.default("PayID"),
  // Pausing when they leave, or when the agent is taken out (GR13).
  pausedRemoved: copyText.default(
    "I was taken out of {{group}}, so I've paused {{list}}. Add me back and it carries on."
  ),
  pausedOwnerLeft: copyText.default(
    "You left {{group}}, so I've paused {{list}} there."
  ),
  resumed: copyText.default("Back in {{group}}, so {{list}} carries on."),
  dropButton: copyText.default("Drop it"),
  carryButton: copyText.default("Carry on there"),
  leaveButton: copyText.default("Leave it too"),
  dropped: copyText.default("Dropped what I had going in {{group}}."),
  carried: copyText.default("Okay, it carries on in {{group}}."),
  leftToo: copyText.default(
    "Okay, I've left {{group}} and deleted what I held there."
  ),
  droppedForOther: copyText.default(
    "I'm no longer in {{group}} for you, so I dropped {{list}}."
  ),
  listPoll: copyText.default('the poll "{{question}}"'),
  listReminder: copyText.default("the reminder for {{when}}"),
  listSplit: copyText.default("the split for {{label}}"),
  listAnd: copyText.default(" and "),
  // Reminders posted in the group (GR9).
  reminder: copyText.default("Reminder from {{owner}}: {{words}}"),
  unnamedGroup: copyText.default("your group"),
  someone: copyText.default("someone"),
});

export type GroupCopy = z.infer<typeof groupCopySchema>;
