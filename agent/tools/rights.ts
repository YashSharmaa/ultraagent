/**
 * A person's rights, for when they word them in a way the door did not recognise, or say them
 * in a voice note. Each of these writes its answer from our records and tells them directly,
 * so the model's part ends at calling it: whatever it writes afterwards is held back, and a
 * model that remembers doing something else cannot say so. See docs/architecture.md section 14.
 */
import { defineDynamic } from "eve/tools";
import type { SessionContext } from "eve/context";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { writtenInOwnWords } from "@core/safety/untrusted";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { bodiesOfTurn } from "@db/services/messaging";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import type { TurnAttributes } from "@agent/lib/messaging/attributes";
import { stopFromTurn } from "@agent/lib/messaging/onboarding";
import { applyProactiveChoice } from "@agent/lib/messaging/proactive";
import {
  noteCheckinsWord,
  stopCheckinsWithAll,
} from "@agent/lib/proactive/checkins";
import { namesCheckins } from "@core/proactive/words";
import { ownSentenceGate } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";
import {
  answerInTurn,
  closeRequest,
  makeExportLink,
  noteConsent,
  noteErasureRequested,
  openRequest,
  personFromTurn,
  whatWeDidText,
  whatWeHoldText,
  whetherWeDidText,
  withdrawHealthConsent,
} from "@agent/lib/rights/desk";
import type { RightsPerson } from "@agent/lib/rights/desk";
import {
  narrowerFirst,
  wholeEraseAskedFor,
} from "@agent/lib/rights/erase-scope";
import {
  exportGoesAsFile,
  sendExportInChat,
} from "@agent/lib/rights/export-chat";
import { askedWhetherKinds } from "@core/rights/record-words";
import {
  answerTheOthersNote,
  turnHoldsOneMessage,
} from "@agent/lib/orchestration/start";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const whatDidYouDoWords = toolWords("tool/what-did-you-do");
const changeConsentWords = toolWords("tool/change-consent");

type SessionAuth = SessionContext["session"]["auth"];

const copy = () => controlPlane.copy.rights;

/** Only a person in a messaging conversation has somewhere to be told. */
function whoIsThis(
  auth: SessionAuth
):
  | { readonly turn: TurnAttributes; readonly person: RightsPerson }
  | undefined {
  const turn = turnAttributes(auth);
  const principal = auth.current?.principalId ?? auth.initiator?.principalId;
  return turn && principal
    ? { turn, person: personFromTurn(turn, principal) }
    : undefined;
}

interface ToolAnswer {
  readonly said: boolean;
  readonly note: string;
  /** Whether the turn held this ask alone; with other messages in the burst it goes on (S10). */
  readonly alone?: boolean | undefined;
}

const notHere: ToolAnswer = {
  said: false,
  note: "This only works in a conversation with the person themselves.",
};

const answered: ToolAnswer = {
  said: true,
  note: "They have the answer, written from our records, in their chat. Do not add to it or repeat it.",
};

const didNotLand: ToolAnswer = {
  said: false,
  note: "That did not reach them, and they will be told it went wrong. Add nothing about it.",
};

/** Once they have heard it from the record, the model has no more to say in this turn. */
const whenSaid = ({ said }: ToolAnswer) => said;

/**
 * The same for an answer from the record that asks nothing of anyone: it ends the turn only where
 * the turn held one message, so the other asks of a burst still get their words (S10, where "what
 * did you do" swallowed "just pay", "which model" and "do you train").
 */
const whenSaidAlone = ({ said, alone }: ToolAnswer) => said && alone !== false;

async function answeredIn(turn: TurnAttributes): Promise<ToolAnswer> {
  return (await turnHoldsOneMessage(turn))
    ? { ...answered, alone: true }
    : {
        ...answered,
        alone: false,
        note: `${answered.note}${answerTheOthersNote}`,
      };
}

const whatDoYouKnow = registeredTool("tool/what-do-you-know", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  endsTurn: whenSaidAlone,
  async execute(_input, context): Promise<ToolAnswer> {
    const who = whoIsThis(context.session.auth);
    if (!who) return notHere;
    const id = await openRequest(who.person, "know", "running");
    const landed = await answerInTurn(
      who.turn,
      who.person,
      "know",
      await whatWeHoldText(who.person)
    );
    if (!landed) return didNotLand;
    await closeRequest(who.person, id, "know", "answered");
    return answeredIn(who.turn);
  },
});

const whatDidYouDo = registeredTool("tool/what-did-you-do", {
  availableInSubagents: false,
  inputSchema: z.object({
    asked_whether: z
      .enum(askedWhetherKinds)
      .optional()
      .describe(whatDidYouDoWords.parameter("asked_whether")),
  }),
  endsTurn: whenSaidAlone,
  async execute(input, context): Promise<ToolAnswer> {
    const who = whoIsThis(context.session.auth);
    if (!who) return notHere;
    const id = await openRequest(who.person, "did", "running");
    const landed = await answerInTurn(
      who.turn,
      who.person,
      "did",
      input.asked_whether === undefined
        ? await whatWeDidText(who.person)
        : await whetherWeDidText(who.person, input.asked_whether)
    );
    if (!landed) return didNotLand;
    await closeRequest(who.person, id, "did", "answered");
    return answeredIn(who.turn);
  },
});

const exportMyData = registeredTool("tool/export-my-data", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  endsTurn: whenSaid,
  async execute(_input, context): Promise<ToolAnswer> {
    const who = whoIsThis(context.session.auth);
    if (!who) return notHere;
    // No address a phone can open: the file itself, as this turn's answer (decision LK4).
    if (exportGoesAsFile()) {
      const id = await openRequest(who.person, "export", "running");
      const sent = await sendExportInChat({
        person: who.person,
        requestId: id,
        key: `${who.turn.turnKey}:reply:rights-export`,
        turnKey: who.turn.turnKey,
      });
      return sent ? answered : didNotLand;
    }
    const { text } = await makeExportLink(who.person);
    const landed = await answerInTurn(who.turn, who.person, "export", text);
    return landed ? answered : didNotLand;
  },
});

const deleteEverything = registeredTool("tool/delete-everything", {
  availableInSubagents: false,
  inputSchema: z.object({}),
  endsTurn: whenSaid,
  approval: {
    // Asked only where their own words ask for everything to go (LPA5); anything less goes to the
    // narrower tools. It always asks: their typed word is the only yes (LPA2).
    // Asked again after their answer, the same call is not read a second time (LPX5).
    request: async ({ session, callId }) =>
      (await wholeEraseAskedFor(turnAttributes(session.auth), callId))
        ? "user-approval"
        : narrowerFirst,
    // What to type is the only way to answer on a channel with no buttons.
    prompt: () =>
      `${fillName(controlPlane, copy().eraseAsk)}\n${fillName(controlPlane, copy().eraseAskTyped)}`,
  },
  async execute(_input, context): Promise<ToolAnswer> {
    const who = whoIsThis(context.session.auth);
    if (!who) return notHere;
    const id = await openRequest(who.person, "erase", "approved");
    await noteErasureRequested(who.turn, id);
    const landed = await answerInTurn(
      who.turn,
      who.person,
      "erase",
      fillName(controlPlane, copy().eraseStarted)
    );
    return landed ? answered : didNotLand;
  },
});

const consentInput = z.object({
  scope: z
    .enum([
      "proactive",
      "proactive_help",
      "checkins",
      "health_facts",
      "ai_processing",
    ])
    .describe(changeConsentWords.parameter("scope")),
  action: z.enum(["give", "withdraw"]),
  said: z
    .string()
    .min(1)
    .max(500)
    .describe(changeConsentWords.parameter("said")),
});

/**
 * Taking something back works at once, unless what is asking only read it somewhere, which is
 * what a planted line would do. Giving consent needs their own words whatever else is going on.
 */
const changeConsent = registeredTool("tool/change-consent", {
  availableInSubagents: false,
  inputSchema: consentInput,
  approval: {
    request: ownSentenceGate(
      (input: z.infer<typeof consentInput>) => input.said
    ),
    prompt: () => fillName(controlPlane, copy().consentChangeAsk),
  },
  endsTurn: whenSaid,
  async execute(input, context): Promise<ToolAnswer> {
    const who = whoIsThis(context.session.auth);
    if (!who) return notHere;
    const { turn, person } = who;
    const bodies = await bodiesOfTurn(db, turn.turnKey);
    const own = bodies.map(ownWordsOfBody).join("\n");
    if (
      input.action === "give" &&
      !context.approval &&
      !writtenInOwnWords(input.said, own)
    ) {
      return {
        said: false,
        note: "Those are not words they sent, so nothing changed. Ask them if they want this.",
      };
    }
    // Only a yes in words that name check-ins grants them (EQ7), so an approval's own wording,
    // which names nothing, never does.
    if (
      input.scope === "checkins" &&
      input.action === "give" &&
      !(writtenInOwnWords(input.said, own) && namesCheckins(input.said))
    ) {
      return {
        said: false,
        note: 'Their words do not name the check-ins, so nothing changed. Ask whether they want a quick "hope it went well" after something big, and take a yes that says so.',
      };
    }
    if (input.scope === "ai_processing") {
      if (input.action === "give") {
        return {
          said: false,
          note: "They are already talking to you here, so nothing changed.",
        };
      }
      await stopFromTurn({
        channel: person.channel,
        subject: person.subject,
        providerConversationId: person.conversation.conversationId,
        turnKey: turn.turnKey,
        userId: person.userId,
      });
      const stopped = fillName(
        controlPlane,
        controlPlane.copy.onboarding.stopped
      );
      return (await answerInTurn(turn, person, "consent", stopped))
        ? answered
        : didNotLand;
    }
    const id = await openRequest(person, "consent", "running");
    let text: string;
    if (input.scope === "health_facts" && input.action === "withdraw") {
      text = await withdrawHealthConsent(person, "said_to_model");
    } else if (input.scope === "checkins") {
      await noteCheckinsWord({
        subject: person.subject,
        channel: person.channel,
        market: person.market,
        action: input.action === "give" ? "given" : "withdrawn",
        source: context.approval ? "approval" : "said_to_model",
      });
      text = fillName(
        controlPlane,
        input.action === "give" ? copy().gaveCheckins : copy().withdrewCheckins
      );
    } else {
      const source = context.approval ? "approval" : "said_to_model";
      await noteConsent({
        subject: person.subject,
        channel: person.channel,
        market: person.market,
        scope: input.scope,
        action: input.action === "give" ? "given" : "withdrawn",
        source,
      });
      // What they asked for stops with it, as it does when this is said at the door.
      if (input.scope === "proactive") {
        await applyProactiveChoice({
          stopping: input.action === "withdraw",
          userId: person.userId,
        });
        // A stop of everything takes check-ins with it, so a later resume gives back the rest (EQ7).
        if (input.action === "withdraw") {
          await stopCheckinsWithAll({
            subject: person.subject,
            channel: person.channel,
            market: person.market,
            source,
          });
        }
      }
      text = fillName(
        controlPlane,
        input.action === "give"
          ? input.scope === "proactive"
            ? copy().gaveProactive
            : input.scope === "proactive_help"
              ? copy().gaveHelp
              : copy().gaveHealth
          : input.scope === "proactive_help"
            ? copy().withdrewHelp
            : copy().withdrewProactive
      );
    }
    const landed = await answerInTurn(turn, person, "consent", text);
    if (!landed) {
      logFailure("consent line", new Error("not delivered"));
      return didNotLand;
    }
    await closeRequest(person, id, "consent", "answered");
    return answered;
  },
});

const recordTools = {
  what_do_you_know: whatDoYouKnow,
  what_did_you_do: whatDidYouDo,
  export_my_data: exportMyData,
  delete_everything: deleteEverything,
  change_consent: changeConsent,
};

export default defineDynamic((context) =>
  turnAttributes(context.session.auth)
    ? resolveModeTools(context, { interactive: recordTools })
    : null
);
