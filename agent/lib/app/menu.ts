/**
 * Each private chat's menu button (wave 9, 9D; decision AP2). On Telegram the button beside the
 * message box opens the app inside the chat, set per chat with `setChatMenuButton` so it appears
 * only where the app may open: a market with `miniApp` on, a public https address (a Mini App
 * needs one, LK6), and a person the gate serves. Where the app goes off, the button goes back to
 * Telegram's own. A sweep keeps every chat right, and `/app` sets its own chat at once. Telegram
 * still checks who opens it: the menu button says nothing about who may.
 */
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import type { Outcome } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  chatsWantingMenu,
  chatsWithMenuOff,
  menuButtonOf,
  saveMenuButton,
} from "@db/services/app";
import { publicOrigin } from "@shared/environment/origin";
import { subjectHash } from "../messaging/subject";
import { logFailure } from "../messaging/trace";
import { appOn, planeNow } from "./session";

/** A sweep's share of chats, so a big deployment is caught up over a few runs. */
const sweepChats = 50;

interface MenuChat {
  readonly id: string;
  readonly providerConversationId: string;
  readonly deliveryHint: string | null;
  readonly userId: string;
  readonly market: string;
}

/** Where the button opens: the app's own page, which reads nothing until Telegram's opening. */
function appAddress(origin: string) {
  return `${origin}/app`;
}

function landed(outcome: Outcome) {
  return outcome.mode === "native" || outcome.mode === "degraded";
}

async function setOne(
  plane: ControlPlane,
  chat: MenuChat,
  origin: string | undefined
) {
  const conversation = {
    channel: "telegram" as const,
    conversationId: chat.providerConversationId,
    deliveryHint: chat.deliveryHint ?? undefined,
  };
  const port = productionComposition.stackFor(chat.market).channel;
  if (!port.setMenuButton) return false;
  const outcome = await port.setMenuButton(
    conversation,
    origin === undefined
      ? undefined
      : {
          label: fillName(plane, plane.copy.app.menuButton),
          url: appAddress(origin),
        },
    {
      market: chat.market,
      signal: AbortSignal.timeout(10_000),
      correlationHash: subjectHash("telegram", chat.providerConversationId),
    }
  );
  await saveMenuButton(db, {
    conversationId: chat.id,
    userId: chat.userId,
    market: chat.market,
    origin,
    state: origin === undefined ? "reset" : landed(outcome) ? "set" : "refused",
    now: new Date(),
  });
  return landed(outcome);
}

/** Markets whose app is on now, from the effective plane (FD1 included). */
function marketsWithApp(plane: ControlPlane) {
  return Object.keys(plane.markets).filter((market) => appOn(plane, market));
}

/**
 * Every chat right: the button set where the app may open at this address, and put back where it
 * went off. Never throws: a chat that could not be reached is tried again next time.
 */
export async function sweepMenuButtons() {
  const origin = publicOrigin();
  const plane = await planeNow();
  const markets = marketsWithApp(plane);
  let set = 0;
  let reset = 0;
  const off = await chatsWithMenuOff(db, { markets, limit: sweepChats });
  /* oxlint-disable eslint/no-await-in-loop -- Telegram paces each chat; one at a time is kind to it. */
  for (const chat of off) {
    try {
      await setOne(plane, chat, undefined);
      reset += 1;
    } catch (cause) {
      logFailure("app menu", cause);
    }
  }
  if (origin !== undefined) {
    const wanting = await chatsWantingMenu(db, {
      origin,
      markets,
      limit: sweepChats,
    });
    for (const chat of wanting) {
      try {
        if (await setOne(plane, chat, origin)) set += 1;
      } catch (cause) {
        logFailure("app menu", cause);
      }
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { set, reset };
}

/** One chat's button now, as `/app` asks: set where the app may open, and left alone otherwise. */
export async function ensureMenuButton(chat: MenuChat) {
  const origin = publicOrigin();
  if (origin === undefined) return false;
  const plane = await planeNow();
  if (!appOn(plane, chat.market)) return false;
  if (ownEntry(plane.markets, chat.market) === undefined) return false;
  const held = await menuButtonOf(db, chat.id);
  if (held?.state === "set" && held.origin === origin) return true;
  try {
    return await setOne(plane, chat, origin);
  } catch (cause) {
    logFailure("app menu", cause);
    return false;
  }
}
