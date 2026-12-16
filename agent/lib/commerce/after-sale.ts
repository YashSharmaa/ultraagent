/**
 * The after-sale desk's world for one person (field round 2, C3; decisions AST2, AST5 and AST6):
 * their own connected mailbox through the existing mail port (Google first, then Outlook), one
 * typed question per order mail through the market's gated model, the market's parcel chain and
 * store interfaces (`afterSalePortsFor`), and their book of followed orders. A store's own buyer
 * sign-in (eBay's, PU-6) is not connected yet, so no store interface acts for anyone: a cancel or a
 * return goes to the store's own page until then. Used by the chat tools in a turn and by the look
 * schedule with nobody's turn running.
 */
import { turnPrompts } from "@agent/lib/registry/turn";
import { orderMailArtifact } from "@core/commerce/after-sale/order-mail";
import { afterSalePortsFor, productionComposition } from "@compose/production";
import { followedOrders as pacing } from "@config/settings";
import type {
  AfterSaleWorld,
  OrderMailbox,
} from "@core/commerce/after-sale/desk";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAccess } from "@core/ports/connector";
import type { MailPort } from "@core/ports/mail";
import { db } from "@db";
import { followedOrdersBook } from "@db/services/after-sale";
import {
  connectionOwner,
  onConnectedAccount,
  withConnectedAccount,
} from "@agent/lib/google-workspace/client";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { turnStack } from "@agent/lib/turn-stack";

type Stack = ReturnType<typeof productionComposition.stackFor>;
type MailProvider = "google" | "microsoft";
const mailProviders: readonly MailProvider[] = ["google", "microsoft"];

/** The prefix one question set shares, never per person. */
const orderMailCacheKey = "order-mail-kind-v1";

function mailboxOf(
  mail: Pick<MailPort, "search" | "readThread">,
  access: ConnectorAccess,
  ctl: Ctl
): OrderMailbox {
  return {
    search: (text, most) =>
      mail.search({ access, text, maxResults: most }, ctl),
    async read(summary) {
      const thread = await mail.readThread(
        { access, threadId: summary.threadId },
        ctl
      );
      return thread.messages.find((message) => message.id === summary.id);
    },
  };
}

function worldOf(input: {
  readonly stack: Stack;
  readonly market: string;
  readonly userId: string;
  readonly conversationId?: string | undefined;
  readonly ctl: Ctl;
  readonly mailbox?: OrderMailbox | undefined;
  readonly mailProvider?: MailProvider | undefined;
}): AfterSaleWorld {
  const ports = afterSalePortsFor(input.market);
  return {
    book: followedOrdersBook(db, {
      userId: input.userId,
      market: input.market,
      conversationId: input.conversationId,
      mailProvider: input.mailProvider,
    }),
    mailbox: input.mailbox,
    decide: async (questionsOf, state) => {
      const prompts = await turnPrompts({
        turnKey: input.ctl.trace?.turnKey,
        market: input.market,
      });
      const questions = questionsOf(prompts);
      const answered = await input.stack.llm.decide(
        {
          route: "triage",
          family: "message",
          input: [
            {
              role: "user",
              content: [{ type: "text", text: state.mail ?? "" }],
            },
          ],
          questions,
          oneJudgment: questions,
          promptCacheKey: prompts.cacheKeyOf(orderMailCacheKey, [
            orderMailArtifact,
          ]),
        },
        {
          ...input.ctl,
          signal: AbortSignal.any([
            input.ctl.signal,
            AbortSignal.timeout(pacing.decideTimeoutMs),
          ]),
        }
      );
      return answered.answers;
    },
    parcels: ports.parcels,
    storeOrders: ports.storeOrders,
    // eBay's buyer sign-in (PU-6) waits on the founders' eBay keyset: no grant, so the page.
    storeAccess: () => Promise.resolve(undefined),
    ctl: input.ctl,
    now: Date.now,
    pacing,
  };
}

/** Whether a mailbox call failed before it ran: not connected, so try the next one. */
async function onFirstMailbox<T>(
  attempt: (provider: MailProvider, mark: () => void) => Promise<T>,
  without: () => Promise<T>
) {
  /* oxlint-disable eslint/no-await-in-loop -- Their mailboxes in order, the first connected one. */
  for (const provider of mailProviders) {
    const state = { started: false };
    try {
      return await attempt(provider, () => {
        state.started = true;
      });
    } catch (cause) {
      if (state.started) throw cause;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return without();
}

type ToolCtx = Parameters<typeof withConnectedAccount>[0];

/** Run one desk call in a turn: their own mailbox where one is connected, else without one. */
export async function withAfterSaleDesk<T>(
  ctx: ToolCtx,
  run: (world: AfterSaleWorld) => Promise<T>
): Promise<T> {
  const userId = connectionOwner(ctx.session.auth);
  if (!userId) throw new Error("This only works for the person themselves.");
  const conversationId = turnAttributes(ctx.session.auth)?.conversationId;
  const { routing, stack, ctl } = await turnStack(ctx);
  const base = {
    stack,
    market: routing.market,
    userId,
    conversationId,
    ctl: ctl(ctx.abortSignal),
  };
  return onFirstMailbox(
    (provider, mark) =>
      withConnectedAccount(
        ctx,
        provider,
        "mail",
        "mail.read",
        (gated, access, callCtl) => {
          mark();
          return run(
            worldOf({
              ...base,
              stack: gated,
              ctl: callCtl,
              mailbox: mailboxOf(gated.mail, access, callCtl),
              mailProvider: provider,
            })
          );
        }
      ),
    () => run(worldOf(base))
  );
}

/** The same with nobody's turn running: the look schedule, for one person in their market. */
export function onAfterSaleDesk<T>(
  owner: {
    readonly userId: string;
    readonly market: string;
    readonly ctl: () => Ctl;
  },
  run: (world: AfterSaleWorld) => Promise<T>
) {
  const stack = productionComposition.stackFor(owner.market);
  const base = {
    stack,
    market: owner.market,
    userId: owner.userId,
    ctl: owner.ctl(),
  };
  return onFirstMailbox(
    (provider, mark) =>
      onConnectedAccount({
        userId: owner.userId,
        provider,
        stack,
        ability: "mail.read",
        ctl: owner.ctl,
        execute: (gated, access, callCtl) => {
          mark();
          return run(
            worldOf({
              ...base,
              stack: gated,
              ctl: callCtl,
              mailbox: mailboxOf(gated.mail, access, callCtl),
              mailProvider: provider,
            })
          );
        },
      }),
    () => run(worldOf(base))
  );
}
