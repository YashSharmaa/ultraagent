/**
 * "Fill this with my details" on a PDF form they sent (decision FN9, GAP-36, D-05). Code reads the
 * form's fields and their saved contact and address from the vault, matches one to the other
 * (`core/documents/form-fill.ts`), and reads every field back to them in the question before
 * anything is filled: those values reach them, never a model. After their yes the same plan is
 * filled, the filled file is read back by a fresh parse and checked field by field, and it goes to
 * them with what it holds. A signature, a checkbox and anything it cannot match are left for them.
 */
import { createHash } from "node:crypto";
import { defineDynamic } from "eve/tools";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import { formPlan, readBackLines } from "@core/documents/form-fill";
import type { FormPlan, TheirDetails } from "@core/documents/form-fill";
import { sniffMedia } from "@core/media/sniff";
import { asUntrustedData } from "@core/safety/untrusted";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import { listVaultItems, readVaultSecret } from "@db/services/vault";
import {
  parseAddressVaultPayload,
  parseContactVaultPayload,
} from "@shared/vault/schema";
import { keepMadeFile, sendMadeFile } from "@agent/lib/documents/files";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { outsideReadShown } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { turnStack } from "@agent/lib/turn-stack";
import { attachmentPath } from "@agent/subagents/browser-agent/lib/their-files";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const fillPdfFormWords = toolWords("tool/fill-pdf-form");

const inputSchema = z.strictObject({
  path: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe(fillPdfFormWords.parameter("path")),
});
type FormInput = z.infer<typeof inputSchema>;
type ToolContext = Parameters<ApprovalPolicy<FormInput>>[0];

/**
 * What each call's question was built from, by the call it was asked for, so the yes fills exactly
 * that plan: its lines, its file's name and the plan's hash, in one entry. In this process only, as
 * `askedPayments` in `pay_mandates.ts` is: a yes whose entry is gone (the other container, a deploy,
 * or past `askedKeptMs`), or whose entry no question was shown from, is not shown to match, so
 * nothing is filled and they are asked again (SAF31, F4, A6).
 */
const asked = new Map<
  string,
  {
    readonly lines: readonly string[];
    readonly name: string;
    readonly hash: string;
    readonly at: number;
    /** The question was built from this entry, not only the policy's read before the yes. */
    readonly shown: boolean;
  }
>();
const askedKeptMs = 20 * 60_000;

/** Their saved contact and address, the newest of each, as the vault holds them. */
async function theirDetails(context: Pick<ToolContext, "session">) {
  const caller = context.session.auth.current ?? context.session.auth.initiator;
  if (!caller) return undefined;
  const scope = scopeFromPrincipal(caller);
  const items = await listVaultItems(scope);
  const contactItem = items.find(({ kind }) => kind === "contact");
  const addressItem = items.find(({ kind }) => kind === "address");
  const contact = contactItem
    ? parseContactVaultPayload(
        (await readVaultSecret(scope, contactItem.id)) ?? ""
      )
    : undefined;
  const address = addressItem
    ? parseAddressVaultPayload(
        (await readVaultSecret(scope, addressItem.id)) ?? ""
      )
    : undefined;
  const details: TheirDetails = {
    fullName: contact?.fullName ?? address?.recipientName,
    email: contact?.email,
    phone: contact?.phone,
    dateOfBirth: contact?.dateOfBirth,
    address: address
      ? {
          line1: address.line1,
          line2: address.line2,
          city: address.city,
          region: address.region,
          postalCode: address.postalCode,
          country: address.countryCode,
        }
      : undefined,
  };
  return details;
}

/** Their PDF, from this conversation's own sandbox, where the framework put what they sent. */
async function theirPdf(context: ToolContext, path: string) {
  const at = attachmentPath(path);
  if (!at) return undefined;
  const sandbox = await context.getSandbox();
  const bytes = await Promise.resolve(
    sandbox.readBinaryFile({ path: at.path })
  ).catch(() => null);
  if (!bytes || sniffMedia(bytes).family !== "pdf") return undefined;
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  return hash === at.hash
    ? { name: at.name, bytes: new Uint8Array(bytes) }
    : undefined;
}

async function planFor(context: ToolContext, path: string) {
  const file = await theirPdf(context, path);
  if (!file)
    return {
      refused:
        "That is not a PDF they sent here. Use its attached-file path exactly.",
    };
  const { stack, ctl } = await turnStack(context);
  if (!stack.document.readForm) {
    return { refused: "Forms cannot be read here." };
  }
  const fields = await stack.document.readForm(
    file.bytes,
    ctl(context.abortSignal)
  );
  if (fields.length === 0) {
    return {
      refused: "That PDF has no form fields to fill. Say so, in a line.",
    };
  }
  const details = await theirDetails(context);
  if (!details)
    return { refused: "This only works in a conversation with them." };
  const plan = formPlan(fields, details);
  if (plan.fill.length === 0) {
    return {
      refused:
        "None of the form's fields match the contact or address details they saved. Offer the vault's link to save them (request_vault_setup), and say which fields the form asks for.",
    };
  }
  return { file, plan, stack, ctl };
}

/**
 * The labels a form leaves for them, as the screen lets them out (SAF53): through the same screen
 * and mark as a connector's read, before the act. Words the screen changed past a list of labels say
 * only how many are left, never the form's own words unscreened.
 */
async function leftLabelsShown(
  context: Parameters<typeof outsideReadShown>[0],
  labels: readonly string[]
): Promise<readonly string[]> {
  if (labels.length === 0) return [];
  const shown = await outsideReadShown(context, [...labels], "document");
  if (shown === undefined) return labels;
  const parsed = z.array(z.string()).safeParse(shown);
  return parsed.success
    ? parsed.data
    : [`${String(labels.length)} field${labels.length === 1 ? "" : "s"}`];
}

function planHash(plan: FormPlan) {
  return createHash("sha256")
    .update(JSON.stringify(plan.fill.map(({ name, value }) => [name, value])))
    .digest("hex");
}

const formGate: ApprovalPolicy<FormInput> = async (context) => {
  const input = context.toolInput;
  if (!input?.path) return "user-approval";
  try {
    const made = await planFor(context, input.path);
    if ("refused" in made) return { type: "denied", reason: made.refused };
    const now = Date.now();
    // Bounded by age, a whole entry at a time (A6): a question is answered or forgotten long before.
    for (const [id, kept] of asked) {
      if (now - kept.at > askedKeptMs) asked.delete(id);
    }
    // What was shown stays what was asked: the read just before the yes does not replace it.
    if (asked.get(context.callId)?.shown !== true) {
      asked.set(context.callId, {
        lines: readBackLines(made.plan),
        name: made.file.name,
        hash: planHash(made.plan),
        at: now,
        shown: false,
      });
    }
  } catch (cause) {
    logFailure("form read", cause);
    return {
      type: "denied",
      reason: "That form could not be read. Say so, in a line.",
    };
  }
  return "user-approval";
};

export const fillPdfForm = registeredTool("tool/fill-pdf-form", {
  availableInSubagents: false,
  inputSchema,
  approval: {
    request: formGate,
    prompt: ({ callId }) => {
      const shown = asked.get(callId);
      // Nothing to show from: a yes to this cannot be matched to a plan, and fills nothing (SAF31).
      if (!shown) return "Okay to fill this form with your saved details?";
      asked.set(callId, { ...shown, shown: true });
      return `Okay to fill "${shown.name}" with these, and send it back to you?\n${shown.lines.join("\n")}`;
    },
  },
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn)
      return {
        filled: false,
        message: "This only works in a conversation with them.",
      };
    const userId = await conversationUserId(db, turn.conversationId);
    if (!userId)
      return {
        filled: false,
        message: "This only works in a conversation with them.",
      };
    const made = await planFor(context, input.path);
    if ("refused" in made) return { filled: false, message: made.refused };
    // The yes was to the plan the question showed. One that changed since is asked again, and so is
    // one whose question this process cannot show it was (SAF31, F4): refused, never filled.
    const shown = asked.get(context.callId);
    asked.delete(context.callId);
    if (shown?.shown !== true) {
      return {
        filled: false,
        message:
          "What they were shown for this form could not be checked here, so nothing was filled. Ask again.",
      };
    }
    if (shown.hash !== planHash(made.plan)) {
      return {
        filled: false,
        message:
          "Their saved details changed since they were asked. Ask again.",
      };
    }
    const { stack, ctl, plan, file } = made;
    if (!stack.document.fillForm) {
      return { filled: false, message: "Forms cannot be filled here." };
    }
    // The form's own words that go out with it (the labels left for them, in its caption) are
    // someone else's: screened, and the turn marked, before anything is filled, kept or sent, so a
    // mark that cannot be written holds the act (SAF53, the cold check of SAF26).
    const left = await leftLabelsShown(
      context,
      plan.left.map(({ label }) => label)
    );
    const filled = await stack.document.fillForm(
      file.bytes,
      new Map(plan.fill.map(({ name, value }) => [name, value])),
      ctl(context.abortSignal)
    );
    // Every field is read back from the filled file itself, and one that does not hold its value
    // stops the file going out at all.
    const wrong = plan.fill.filter(
      ({ name, value }) => filled.holds.get(name) !== value
    );
    if (wrong.length > 0) {
      return {
        filled: false,
        message: `The filled file did not read back as planned in ${String(wrong.length)} field(s), so it was not sent. Say it didn't work.`,
      };
    }
    const name = file.name.replace(/\.pdf$/iu, "") + "-filled.pdf";
    const out = { name, mediaType: "application/pdf", bytes: filled.bytes };
    const kept = await keepMadeFile({
      stack,
      ctl: ctl(context.abortSignal),
      conversationId: turn.conversationId,
      userId,
      market: turn.market,
      kind: "document",
      file: { ...out, format: "pdf" },
      title: name,
    });
    const outcome = await sendMadeFile({
      stack,
      ctl: ctl(context.abortSignal),
      conversation: turn.conversation,
      file: out,
      kept,
      caption:
        `Filled ${String(plan.fill.length)} field${plan.fill.length === 1 ? "" : "s"} from your saved details, each read back from the file.${left.length > 0 ? ` Left for you: ${left.join(", ")}.` : ""}`.slice(
          0,
          1000
        ),
      idempotencyKey: `${turn.turnKey}:form:${context.callId}`,
      // The turn's answer: its one message once it lands (MG4).
      answers: { turnKey: turn.turnKey, tool: "pdf_form" },
      // The filled form goes to their store as it is, where one is connected (F2Y7a).
      toStore: true,
    });
    return {
      filled: true,
      sent: outcome.mode === "native" || outcome.mode === "degraded",
      fields_filled: plan.fill.length,
      filled_kinds: [...new Set(plan.fill.map(({ detail }) => detail))],
      left_for_them: left.map((label) => asUntrustedData(label)),
      say: "The filled form is with them, with what is left for them in its caption, as the whole message: add nothing unless you ask them something.",
    };
  },
});

export default defineDynamic((context) =>
  turnAttributes(context.session.auth)
    ? resolveModeTools(context, { interactive: { fill_pdf_form: fillPdfForm } })
    : null
);
