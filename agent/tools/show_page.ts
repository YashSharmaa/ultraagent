/**
 * "Show me this page" in about 3 seconds (decision SW7, the plan's bet 4, I-14): a public address
 * opened in a browser of our own at a phone's size, under the same rules as every browser of ours
 * (the market's gated port: its egress, real sites only where the market has them, every address
 * checked), 1 to 3 pictures of it taken one screen at a time, masked as every capture is, and the
 * browser closed again. The pictures go to them with code's own words and the page's link on
 * [Open page]. A page that turned the browser away or broke is said as that, never named as the
 * page. No job, no worker, no model reads the page: what it says reaches nobody's instructions.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import { hostOfAddress, siteOf } from "@core/browser/domains";
import { pageVerdict } from "@core/browser/stage";
import { shownLink } from "@core/cards/caption";
import { cardLimits } from "@core/cards/limits";
import { buttonIsValid } from "@core/ports/channel";
import type { Button } from "@core/ports/channel";
import { fillName } from "@core/turn/entry";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { fetchGate, fetchPrompt } from "@agent/lib/messaging/taint";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { registeredTool } from "@agent/lib/registry/define";

/** A phone's screen, in CSS pixels, so the page lays itself out for one. */
const phone = { width: 390, height: 844 } as const;
/**
 * The screens asked for are taken within the turn's own time, each step under the browser port's
 * own limits, never cut at a shorter timer of this tool's (C9): a 6 s look once sent one screen of
 * the three they asked for and said nothing of the rest.
 */
const mostScreens = 3;

const inputSchema = z.object({
  /** A public http or https address, as the person gave it or a search listed it. */
  url: z.url().max(2000),
  /** How many screens of it, from the top: 1 unless they asked to see more. */
  screens: z.number().int().min(1).max(mostScreens).optional(),
});

/** Code's own words under the first picture: whose page it is, or that it turned us away. */
function captionOf(
  words: { readonly shown: string; readonly refused: string },
  site: string,
  refused: boolean
) {
  return (refused ? words.refused : words.shown).replaceAll("{{site}}", site);
}

export const showPage = registeredTool("tool/show-page", {
  inputSchema,
  approval: {
    request: (context) => fetchGate(context),
    prompt: fetchPrompt,
  },
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    const principal =
      context.session.auth.current?.principalId ??
      context.session.auth.initiator?.principalId;
    if (!turn || !principal) {
      return {
        shown: false,
        note: "This only works in a conversation with the person themselves.",
      };
    }
    const host = hostOfAddress(input.url);
    if (!host || !/^https?:$/u.test(new URL(input.url).protocol)) {
      return { shown: false, note: "That is not a web page's address." };
    }
    const site = siteOf(host);
    const { stack, ctl } = await turnStack(context);
    const control = ctl(context.abortSignal);
    const { plane } = await productionComposition.source.effective();
    let id: string | undefined;
    const pictures: Uint8Array[] = [];
    let verdict: ReturnType<typeof pageVerdict>["verdict"] = "ok";
    let address = input.url;
    let wanted = 1;
    /** The page stopped moving: it has no more screens, so fewer is all there is. */
    let ended = false;
    try {
      const browser = await stack.browser.create(
        {
          workspaceId: accessScopeForUser(principal).workspaceId,
          persistProfile: false,
          startUrl: input.url,
          viewport: phone,
          idleTimeoutSec: 60,
        },
        control
      );
      id = browser.id;
      const page = await stack.browser.observe(browser.id, control);
      address = page.url;
      verdict = pageVerdict(page).verdict;
      wanted = verdict === "ok" ? (input.screens ?? 1) : 1;
      /* oxlint-disable eslint/no-await-in-loop -- One screen, then the next one down. */
      for (let screen = 0; screen < wanted; screen += 1) {
        if (screen > 0) {
          const moved = await stack.browser.act(
            browser.id,
            { type: "scroll", pages: 1 },
            control
          );
          if (moved.moved === false) {
            ended = true;
            break;
          }
        }
        pictures.push(
          await stack.browser.capture(browser.id, { kind: "viewport" }, control)
        );
      }
      /* oxlint-enable eslint/no-await-in-loop */
    } catch (cause) {
      logFailure("show page", cause);
    } finally {
      if (id !== undefined) {
        await stack.browser.destroy(id, control).catch(() => undefined);
      }
    }
    if (pictures.length === 0) {
      return {
        shown: false,
        met: verdict,
        // Another path of ours reads the same page (ONP6): they hear "it did not open" only where
        // that fails too.
        note: `${site} did not open in my browser this time. Read the page with web_fetch at its address and tell them what it says, with its address; only if that fails too, say in one line that it did not open, with its address.`,
      };
    }
    const link = shownLink(address);
    const open: Button | undefined =
      link === undefined || verdict !== "ok"
        ? undefined
        : {
            kind: "url",
            label: plane.copy.liveView.screen.openPage,
            value: link,
          };
    const caption = fillName(
      plane,
      captionOf(plane.copy.liveView.screen, site, verdict !== "ok")
    );
    let sent = 0;
    /* oxlint-disable eslint/no-await-in-loop -- In order, the top of the page first. */
    for (const [at, bytes] of pictures.entries()) {
      const shrunk = await stack.media
        .normalizeImage(
          {
            bytes,
            format: "png",
            limits: {
              maxPixels: cardLimits.photo.maxPixels,
              maxBytes: cardLimits.photo.maxBytes,
              maxSidePx: cardLimits.photo.maxSidePx,
              maxMs: cardLimits.photo.normalizeMs,
            },
          },
          control
        )
        .catch(() => ({ bytes, mediaType: "image/png" as const }));
      const landed = await sendOwed({
        conversationId: turn.conversationId,
        conversation: turn.conversation,
        market: turn.market,
        subjectHash: turn.subjectHash,
        key: `${turn.turnKey}:page-shown:${context.callId}:${String(at)}`,
        turnKey: turn.turnKey,
        inboundId: turn.inboundId,
        body: `[page picture] ${caption}`,
        bubbles: [],
        file: {
          name: shrunk.mediaType === "image/jpeg" ? "page.jpg" : "page.png",
          mediaType: shrunk.mediaType,
          bytes: shrunk.bytes,
          caption: at === 0 ? caption : undefined,
          buttons:
            at === 0 && open !== undefined && buttonIsValid(open)
              ? [[open]]
              : undefined,
        },
      });
      if (landed === "landed") sent += 1;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    traceMetric("cards.sent", sent, {
      market: turn.market,
      kind: "page_shown",
      outcome: sent > 0 ? "sent" : "not_sent",
    });
    // Fewer than they asked for, where the page had more: said, never left for them to notice (C9).
    const short = verdict === "ok" && !ended && sent < wanted;
    return {
      shown: sent > 0,
      pictures: sent,
      met: verdict,
      note:
        verdict !== "ok"
          ? `${site} turned my browser away or broke (${verdict}): the picture shows what it met. Say that in one line, and offer its address.`
          : short
            ? `Only ${String(sent)} of the ${String(wanted)} screens they asked for came through, with the page's link. Say in one short line that the rest did not come through this time and that the link opens the whole page, and describe nothing in them.`
            : "The pictures and the page's link are with them. Say one short line, and describe nothing in them.",
    };
  },
});

export default defineDynamic((context) =>
  turnAttributes(context.session.auth)
    ? resolveModeTools(context, { interactive: { show_page: showPage } })
    : null
);
