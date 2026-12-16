/**
 * A reply watch's read-out (round 7, R7-13; acceptance run 20), a subject watch's or one from the
 * person they named: on its hit, the one mail that set it
 * off is read once, in the mailbox it watches, card numbers out, and its subject and words go
 * through the content screen as a background read (`backgroundReadOf`, SCV-PV20), read once more
 * inside its own time where the guard did not answer (TKC13): a mail the screen held or could not
 * read reaches no model, and one it could not read is said as not checked (`unchecked`). One call
 * on the memory route then proposes from what the screen passed the things they asked for in their
 * own words, and only a value those words hold word for word is told (`groundedPull`, inbox
 * filing's grounding, AM6). The mail is read only because it is the one they asked to hear about,
 * and nothing of it is kept but what the alert says. Where it is held, gone, or the mailbox's read
 * or the model fails, nothing is read out, and the alert says it could not find them. The canary suite probes this module (`canaryPipelines`).
 */
import { productionComposition } from "@compose/production";
import { subjectWatch } from "@config/settings";
import { groundedPull, parsePull, pullMessages } from "@core/monitors/pull";
import type { Pulled } from "@core/monitors/pull";
import type { Ctl } from "@core/ports/common";
import { scanForCards } from "@core/safety/card-guard";
import { promptsFor } from "@agent/lib/registry/call";
import { onConnectedAccount } from "../google-workspace/client";
import { backgroundReadOf, passedOf } from "../messaging/screen";
import { logFailure, traceMetric } from "../messaging/trace";

/** What it came to, as a code. */
function outcomeOf(pulled: readonly Pulled[]) {
  const found = pulled.filter(({ value }) => value !== undefined).length;
  if (found === 0) return "none";
  return found === pulled.length ? "all" : "some";
}

/**
 * The things a reply watch was asked to read out, from the mail that set it off: each with the
 * mail's own words for it, or none. Never throws.
 */
export async function pullFromMail(input: {
  readonly market: string;
  /** Whose mailbox, as the connection row holds them. */
  readonly userId: string;
  readonly mailbox: "google" | "microsoft";
  readonly fields: readonly string[];
  readonly message: { readonly id: string; readonly threadId: string };
  /** The person's keyed hash, for the calls' own records. */
  readonly correlationHash: string;
}): Promise<readonly Pulled[]> {
  const { market } = input;
  const none = input.fields.map((field) => ({ field, value: undefined }));
  const count = (outcome: string) => {
    traceMetric("monitor.pull", 1, { market, outcome });
  };
  const stack = productionComposition.stackFor(market);
  const ctl = (ms: number) => (): Ctl => ({
    market,
    signal: AbortSignal.timeout(ms),
    correlationHash: input.correlationHash,
    // The watch's own read of the one mail it was set for (R7-7).
    consumer: "reply",
  });
  try {
    const thread = await onConnectedAccount({
      userId: input.userId,
      provider: input.mailbox,
      stack,
      ability: "mail.read",
      ctl: ctl(subjectWatch.readTimeoutMs),
      execute: (gated, access, callCtl) =>
        gated.mail.readThread(
          { access, threadId: input.message.threadId },
          callCtl
        ),
    });
    const full = thread.messages.find(({ id }) => id === input.message.id);
    // Its subject and words, card numbers out before any screen or model reads them.
    const words =
      full === undefined
        ? ""
        : scanForCards(
            `Subject: ${full.subject ?? ""}\n\n${full.body}`
          ).scrubbed.slice(0, subjectWatch.bodyChars);
    // Inside its own time, read once more where the guard did not answer (TKC13).
    const read =
      words.trim() === ""
        ? undefined
        : await backgroundReadOf(
            stack.contentScreen,
            words,
            "email",
            ctl(subjectWatch.readTimeoutMs)(),
            true
          );
    // Still unread, the alert says it could not be checked, never that the mail does not say it.
    if (read?.status === "unscreened") {
      count("unread");
      return input.fields.map((field) => ({
        field,
        value: undefined,
        unchecked: true,
      }));
    }
    const screened = passedOf(read);
    if (screened === undefined) {
      count("unread");
      return none;
    }
    const prompts = await promptsFor({ market });
    const { text } = await stack.llm.complete(
      {
        route: "memory",
        // A mail in their own mailbox, never a group chat's words (BV1, MFV3).
        inGroup: false,
        messages: pullMessages(prompts, {
          fields: input.fields,
          text: screened,
        }),
        maxOutputTokens: subjectWatch.pullTokens,
      },
      ctl(subjectWatch.pullTimeoutMs)()
    );
    const pulled = groundedPull({
      fields: input.fields,
      values: parsePull(text),
      text: screened.value,
    });
    count(outcomeOf(pulled));
    return pulled;
  } catch (cause) {
    logFailure("monitor pull", cause);
    count("failed");
    return none;
  }
}
