/**
 * The note a turn resumes on once an account came in by a code from their own chat (decision RH5;
 * registry batch 5, PRG163): the turn that was waiting runs again, told what the account now
 * allows, that their message was the code, and to go back to what they asked. The words are the
 * seeds' (`config/prompts/note/resume.*`), byte for byte as `agent/lib/messaging/link-codes.ts`
 * and the apps catalogue wrote them before, with v0.33.19's Outlook and not-yet words (OLK8, OLK17)
 * moved in at the registry release's merge (PRG297); code only picks which seeds stand. Pure.
 */
import { joinRegistered } from "../control-plane/registry/join";
import type { SlotText } from "../control-plane/registry/slot-text";
import type { RegistryView } from "../control-plane/registry/snapshot";

/**
 * What came in, as the code that confirmed it read it: an account at a provider, or an app. An
 * account's provider and abilities are slot text the code that confirmed it made where each was
 * read (`link-codes.ts`, the registry release's fix, decision PRG214), handed on whole.
 */
export type ResumeAfterCode =
  | {
      readonly kind: "account";
      /** The provider as the person reads it: the control plane's copy's name for it. */
      readonly account: SlotText;
      /** What it now allows, by the closed codes of `connectorAbilities`, joined. */
      readonly abilities: SlotText;
      /** Their own name for it (`accountNameOf`), or `primary` for one they did not name (WA3). */
      readonly name: string;
    }
  | {
      readonly kind: "app";
      /** The app's name as the catalogue gives it. */
      readonly app: string;
      /**
       * An Outlook the connection service holds, which our own Outlook tools read and change
       * through the relay, so the turn is told those tools by name and never searches (OLK8).
       */
      readonly outlook?: boolean | undefined;
      /**
       * What nothing here can do through this connection yet, where the catalogue withholds a
       * stand-in's main use (OLK17): the control plane's copy for it, as slot text made where it
       * was read (`agent/lib/apps/connection/connect.ts`).
       */
      readonly notYet?: SlotText | undefined;
    };

/** The name a first account at a provider goes by, which the note does not say (WA3). */
const primaryAccount = "primary";

export function resumeNote(prompts: RegistryView, resume: ResumeAfterCode) {
  if (resume.kind === "app") {
    // An Outlook through the relay goes back with our own Outlook tools, named (OLK8).
    if (resume.outlook === true) return prompts.text("note/resume.outlook");
    const { notYet } = resume;
    return joinRegistered(
      [
        prompts.text("note/resume.app", { app: resume.app }),
        prompts.text("note/resume.app-go-back"),
        // After it, for a stand-in whose main use the catalogue withholds (OLK17).
        ...(notYet === undefined
          ? []
          : [prompts.text("note/resume.app-not-yet", { what: notYet })]),
      ],
      " "
    );
  }
  const { account, abilities } = resume;
  return joinRegistered(
    [
      resume.name === primaryAccount
        ? prompts.text("note/resume.connected", {
            account,
            abilities,
          })
        : prompts.text("note/resume.connected-named", {
            account,
            name: resume.name,
            abilities,
          }),
      prompts.text("note/resume.go-back"),
    ],
    " "
  );
}
