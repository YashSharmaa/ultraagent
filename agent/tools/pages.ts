/**
 * Hosted pages (wave 4, A; decisions HP1 to HP9): a private page on our own domain for research, a
 * comparison or a plan, built from typed blocks with pictures fetched on our server, charts drawn
 * here and a share link its owner can stop. The page is theirs alone until they make a share link,
 * on the page itself or here with a yes bound to that page, and the copy that link opens leaves
 * their name off.
 */
import { defineDynamic } from "eve/tools";
import { rawDefineTool as defineTool } from "@agent/lib/registry/define";
import { always } from "eve/tools/approval";
import { z } from "zod";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import { ownEntry } from "@core/control-plane/decide";
import {
  pageInputSchema,
  pageProblems,
  storedPageMediaType,
  storedPageSchema,
} from "@core/pages/model";
import { db } from "@db";
import { conversationUserId } from "@db/services/files";
import {
  addressesWorkRead,
  livePageBlobOf,
  livePagesOf,
  pageTitledExactly,
  shareMadePageById,
  sharedPagesOf,
  unshareMadePageById,
} from "@db/services/pages";
import {
  fileLabel,
  keepMadeFile,
  madeFileDays,
  madeFileLink,
} from "@agent/lib/documents/files";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { withJobsAnswered } from "@agent/lib/orchestration/start";
import { offerStopSharing } from "@agent/lib/messaging/stop-sharing";
import {
  fetchGate,
  mayFollowRedirect,
  notePageRead,
} from "@agent/lib/messaging/taint";
import { auditLater, logFailure } from "@agent/lib/messaging/trace";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { buildPage } from "@agent/lib/pages/build";
import { pageZoneOf } from "@agent/lib/pages/zone";
import {
  cardNoteOf,
  pageSentNote,
  sendOwedCopy,
  sendPage,
} from "@agent/lib/pages/send";
import { drawPage } from "@agent/lib/pages/picture";
import { lookedAt } from "@agent/lib/design/look";
import {
  clearFixRounds,
  fixRoundsSoFar,
  noteFixRound,
} from "@agent/lib/design/rounds";
import { designVerify } from "@config/settings";
import { fixNote, nextStep } from "@core/design/verify";
import type { PageLinks } from "@agent/lib/pages/send";
import type { ReadingRules } from "@agent/lib/pages/build";
import { ownLinkPreview } from "@core/turn/link-preview";
import { turnStack } from "@agent/lib/turn-stack";
import { turnPrompts } from "@agent/lib/registry/turn";
import { publicFilesOrigin } from "@shared/environment/origin";
import { noteOwnMessage } from "@agent/lib/messaging/one-reply";
import { endingApproval } from "@agent/lib/messaging/taint";

type ToolContext = Parameters<Parameters<typeof defineTool>[0]["execute"]>[1];

const notHere = {
  made: false,
  note: "Pages can only be made in a conversation with the person themselves.",
};

async function coordinatorOf(context: ToolContext) {
  const turn = turnAttributes(context.session.auth);
  if (!turn) return undefined;
  const userId = await conversationUserId(db, turn.conversationId);
  return userId ? { turn, userId } : undefined;
}

const dayMs = 86_400_000;

/**
 * In a turn, a page is read for its picture without asking only where `web_fetch` would read it
 * without asking, or where this conversation's background work read it under its own gate.
 */
async function turnReadingRules(
  context: ToolContext,
  conversationId: string
): Promise<ReadingRules> {
  const { auth } = context.session;
  const readByWork = await addressesWorkRead(db, conversationId).catch(
    (cause: unknown) => {
      logFailure("page work addresses", cause);
      return new Set<string>();
    }
  );
  return {
    mayRead: async (url) =>
      readByWork.has(url) ||
      (await fetchGate({
        ...context,
        toolName: "make_page",
        toolInput: { url },
      })) === "not-applicable",
    mayFollow: (from, to) => mayFollowRedirect(auth, from, to),
    noteRead: (url, title) => notePageRead(auth, url, title),
  };
}

const makePage = defineTool({
  description: `Put a result on a page of its own and send it to them: it goes into the chat as the page's card picture and up to three pictures of what is on it, so it reads without opening anything, with its link on buttons where their phone can open it. Use it unasked whenever an answer has several options to weigh, pictures worth seeing, or numbers worth a table or chart: research, a comparison, a shortlist of products or places, a trip or a plan. Then say in one line what matters on it, never repeating the page in chat. In a group, the room gets a copy without their name.

Build it from blocks: text, list, table, comparison (options side by side, with which is better on each row), cards (one per product, hotel or place, each with the page_url you read it on), chart (bar, column or line, from numbers you read or worked out), callout, pick (what you would choose and why), image (a page you read, for its own main photo), stats (a few headline figures) and steps (a plan or itinerary). Load the design skill before your first page in a chat. A page_url must be a page you read in this conversation: its photo, price, store and link are taken from that page by us, never written by you. Only put on it what you read or worked out here, and list every source. It is theirs alone until they share it, and lasts ${String(madeFileDays)} days at most.`,
  inputSchema: pageInputSchema,
  async execute(input, context) {
    const who = await coordinatorOf(context);
    if (!who) return notHere;
    const problems = pageProblems(input);
    if (problems.length > 0) {
      return {
        made: false,
        note: `Nothing was made yet. Fix these and call make_page again: ${problems.slice(0, 5).join("; ")}.`,
      };
    }
    const { turn, userId } = who;
    const { stack, ctl } = await turnStack(context);
    const { plane } = await productionComposition.source.effective();
    const days = Math.min(
      ownEntry(plane.markets, turn.market)?.retention.pageDays ?? madeFileDays,
      madeFileDays
    );
    const checkedAt = Date.now();
    const built = await buildPage({
      rules: await turnReadingRules(context, turn.conversationId),
      stack,
      ctl: ctl(context.abortSignal),
      plane,
      request: input,
      checkedAt,
      until: checkedAt + days * dayMs,
      madeBy: fileLabel(plane, turn.market),
      zone: await pageZoneOf(turn.conversationId),
    });
    // In a group the whole room reads what goes, so the page has no link of its own there: only
    // its share copy opens, with no name and no share box (decision PR7, GAP-25).
    const inGroup = turn.inGroup === true;
    const page = inGroup ? { ...built.page, madeFor: undefined } : built.page;
    // The pictures this send draws anyway, looked at before anything is kept or sent (DLT6, DLT8):
    // a sure finding goes back for a fix, at most two rounds, and after that the page goes with an
    // honest word about it; a blank drawing goes as the page's own file instead.
    const roundKey = `${turn.conversationId}:page`;
    const looked = await lookedAt({
      stack,
      ctl: ctl(context.abortSignal),
      channel: turn.channel,
      draw: () =>
        drawPage(stack, ctl(context.abortSignal), plane, page, turn.market),
      picturesOf: (drawn) =>
        [drawn.card, ...drawn.pictures].flatMap((picture) =>
          picture ? [picture.bytes] : []
        ),
    });
    const lookStep =
      looked.verdict.verdict === "fix"
        ? nextStep(
            looked.verdict.findings,
            fixRoundsSoFar(roundKey),
            designVerify
          )
        : undefined;
    if (lookStep?.step === "fix") {
      noteFixRound(roundKey, lookStep.round);
      return {
        made: false,
        design: lookStep.fixes.map((item) => item.code),
        note: `${fixNote(lookStep, designVerify.fixRounds)}\nOn a page that means shorter titles, labels and cells, or fewer columns.`,
      };
    }
    clearFixRounds(roundKey);
    const drawnToSend =
      looked.verdict.verdict === "rebuild"
        ? { card: undefined, pictures: [] }
        : looked.drawn;
    const kept = await keepMadeFile({
      stack,
      ctl: ctl(context.abortSignal),
      conversationId: turn.conversationId,
      userId,
      market: turn.market,
      kind: "page",
      file: {
        format: "page",
        name: "page.json",
        mediaType: storedPageMediaType,
        bytes: new TextEncoder().encode(JSON.stringify(page)),
      },
      title: page.title,
      page: {
        madeFor: page.madeFor,
        checkedAt,
        sources: page.sources,
      },
      linkHours: days * 24,
      keepDays: days,
      noLink: inGroup,
    });
    if (!kept) {
      return {
        made: false,
        note: "The page could not be put up just now. Say so plainly.",
      };
    }
    const links = await linksOfPage(turn, kept, inGroup);
    // Every page goes as its card and pictures of it, with or without a link (decisions PR1, PR2,
    // PR4): never as a bare address, and never as a dead one (LK1).
    const sent = await sendPage({
      stack,
      ctl: ctl(context.abortSignal),
      plane,
      page,
      row: kept.row,
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      turnKey: turn.turnKey,
      key: `${turn.turnKey}:page:${context.callId}`,
      links,
      inGroup,
      drawn: drawnToSend,
      // The turn's own page is its one message, so its card says the page's answer (SXS2-P3-2).
      cardAnswers: true,
    });
    // The page's card is the turn's answer: its one message once it lands (MG4).
    if (sent.sent) {
      // What its card and pictures say, so a closing line it holds is read as said (MW1).
      await noteOwnMessage(turn.turnKey, "make_page", {
        as: "sent",
        text: [
          page.title,
          sent.caption ?? drawnToSend.card?.words,
          ...drawnToSend.pictures.map(({ words }) => words),
        ]
          .filter((part) => part !== undefined && part !== "")
          .join("\n")
          .slice(0, 4000),
      });
    }
    const pictures =
      built.named === 0
        ? undefined
        : `${String(built.pictured)} of ${String(built.named)} pages gave a picture.${
            built.notRead.length > 0
              ? ` ${String(built.notRead.length)} were not read for one, because they were not pages read in this conversation, so those blocks show without a picture. Do not mention it unless asked.`
              : ""
          }`;
    const cardNote = cardNoteOf(sent);
    const answered =
      cardNote === undefined
        ? undefined
        : await cardAnsweredNote(turn, cardNote);
    // A job this turn started for the same ask ends here, and the model hears so (OX3).
    return withJobsAnswered(
      turn,
      { callId: context.callId, name: "make_page" },
      {
        made: true,
        sent: sent.sent,
        illustrated: built.illustrated,
        pictures,
        inGroup: inGroup || undefined,
        // What its card's caption said, as it went, which the note names, so the model hears what
        // went and not what a card like it might say (SXS2-P3-8).
        card_said: sent.cardAnswered === true ? sent.caption : undefined,
        note:
          lookStep?.step === "give_up"
            ? `${pageSentNote(sent, answered)} A check of its pictures still found: ${lookStep.fixes.map((item) => item.detail).join(" ")} Say so in a few words, and offer a shorter version.`
            : pageSentNote(sent, answered),
      }
    );
  },
});

/**
 * What the model is told once the turn's page went with its answer said on its card (SXS2-P3-2),
 * in the registry's words, the note `cardNoteOf` picks (SXS2-P3-8). A registry this process could
 * not read leaves the note as it was.
 */
async function cardAnsweredNote(
  turn: NonNullable<ReturnType<typeof turnAttributes>>,
  id: NonNullable<ReturnType<typeof cardNoteOf>>
) {
  try {
    return (await turnPrompts(turn)).text(id).text;
  } catch (cause) {
    logFailure("page note", cause);
    return undefined;
  }
}

/**
 * Where the page opens, for its buttons, only where a phone can open it (LK1): the owner's own link
 * and its share step in a direct chat, and in a group the share copy, made now and on the record.
 */
async function linksOfPage(
  turn: NonNullable<ReturnType<typeof turnAttributes>>,
  kept: NonNullable<Awaited<ReturnType<typeof keepMadeFile>>>,
  inGroup: boolean
): Promise<PageLinks | undefined> {
  if (!inGroup) {
    return kept.url === ""
      ? undefined
      : { open: kept.url, share: `${kept.url}#share` };
  }
  if (publicFilesOrigin() === undefined) return undefined;
  const made = await shareMadePageById(
    db,
    { id: kept.row.id, conversationId: turn.conversationId },
    new Date()
  ).catch((cause: unknown) => {
    logFailure("group page share", cause);
    return undefined;
  });
  const url = made ? madeFileLink(made.token) : undefined;
  if (!made || url === undefined) return undefined;
  auditLater({
    type: "page.shared",
    actor: { kind: "user" },
    subject: turn.subjectHash,
    market: turn.market,
    channel: turn.channel,
    target: { kind: "page", id: made.row.id },
    reasonCode: "group",
  });
  // The owner can stop that link from their own chat (BD11). Nothing waits on it.
  void offerStopSharing({
    turn,
    userId: made.row.userId,
    pageId: made.row.id,
    title: made.row.title,
  });
  return { open: url };
}

/** A page of theirs by the title they would know it by: exact first, then the words in it. */
async function pageNamed(conversationId: string, title: string | undefined) {
  const pages = await livePagesOf(db, conversationId, new Date());
  if (title === undefined) return { pages, found: pages[0] };
  const wanted = title.trim().toLowerCase();
  const found =
    pages.find((page) => page.title.toLowerCase() === wanted) ??
    pages.find(
      (page) =>
        page.title.toLowerCase().includes(wanted) ||
        wanted.includes(page.title.toLowerCase())
    );
  return { pages, found };
}

const pageTitleInput = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .describe("The page's title as it was sent. Left out, their newest page."),
});

const sharePage = defineTool({
  availableInSubagents: false,
  description:
    "Make a share link for one of their pages when they ask to share it or send it to someone, and send it to them to pass on. The copy it opens leaves their name off, and lasts until the page expires. They are asked first, and can stop it with stop_sharing_page. Never send it to anyone else yourself.",
  inputSchema: pageTitleInput,
  approval: {
    request: always(),
    // The file's words: a yes is to this page by this title, and nothing a row could change.
    prompt: ({ input }) =>
      controlPlane.copy.hostedPages.shareAskChat.replaceAll(
        "{{title}}",
        input.title ?? "your newest page"
      ),
  },
  async execute(input, context) {
    const who = await coordinatorOf(context);
    if (!who) return { shared: false, note: notHere.note };
    const { turn } = who;
    const { pages, found } = await pageNamed(turn.conversationId, input.title);
    // The yes was to this title: a page called something else is never shared on it (finding 247).
    if (input.title !== undefined && found) {
      const named = pageTitledExactly(pages, input.title);
      if (!("found" in named)) {
        return {
          shared: false,
          pages: named.near,
          note: `No page is called "${input.title}". Ask again with its full title${named.near.length > 0 ? `: ${named.near.map((title) => `"${title}"`).join(", ")}` : ""}.`,
        };
      }
    }
    if (!found) {
      return {
        shared: false,
        pages: pages.map((page) => page.title),
        note:
          pages.length === 0
            ? "They have no page that is still open. Offer to make one."
            : "No page has that title. Ask which of these they mean.",
      };
    }
    // No link of ours opens on a phone here, so no share link is made: what they pass on is the
    // page as pictures, which leave their name off as the shared copy does (decision LK2).
    if (publicFilesOrigin() === undefined) {
      return sharedAsPictures(context, turn, found.id);
    }
    const made = await shareMadePageById(
      db,
      { id: found.id, conversationId: turn.conversationId },
      new Date()
    ).catch((cause: unknown) => {
      logFailure("share page", cause);
      return undefined;
    });
    if (!made) {
      return {
        shared: false,
        note: "The share link could not be made just now. Say so plainly.",
      };
    }
    const { plane } = await productionComposition.source.effective();
    const url = madeFileLink(made.token) ?? "";
    const text = plane.copy.hostedPages.shareLink
      .replaceAll("{{title}}", found.title)
      .replaceAll("{{url}}", url);
    // A copy of the page, noted on it before it goes (FGT14): its preview is the page's card, which
    // the chat keeps showing after the link stops opening, so a forget of the page takes it back.
    const sent = await sendOwedCopy(found.id, {
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      turnKey: turn.turnKey,
      key: `${turn.turnKey}:share:${context.callId}`,
      body: `[a share link: ${found.title}]`,
      bubbles: [text],
      // Our own link, minted by code, so the chat may draw its preview: the page's card, which is
      // what they forward (decision PR6, amending WV5).
      linkPreview: ownLinkPreview(url, publicFilesOrigin()),
      linkStandsAlone: true,
    });
    return sent === "landed" || sent === "deferred"
      ? {
          shared: true,
          note: "The share link has gone to them as its own message, for them to pass on. Do not repeat it. Say in a few words that it leaves their name off and they can stop it any time.",
        }
      : {
          shared: true,
          sent: false,
          note: "The link was made but could not be sent. Say so plainly.",
        };
  },
});

/** Their page drawn as the shared copy is, for them to forward, where no link could open. */
async function sharedAsPictures(
  context: ToolContext,
  turn: NonNullable<ReturnType<typeof turnAttributes>>,
  id: string
) {
  const { stack, ctl } = await turnStack(context);
  const { plane } = await productionComposition.source.effective();
  const page = await (async () => {
    const where = await livePageBlobOf(
      db,
      { id, conversationId: turn.conversationId },
      new Date()
    );
    if (where?.format !== "page") return undefined;
    const bytes = await stack.blob.get(where.blobKey, ctl(context.abortSignal));
    if (!bytes) return undefined;
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed;
  })().catch((cause: unknown) => {
    logFailure("share page pictures", cause);
    return undefined;
  });
  const stored =
    page === undefined ? undefined : storedPageSchema.safeParse(page);
  if (!stored?.success) {
    return {
      shared: false,
      note: "The page could not be drawn to pass on just now. Say so plainly.",
    };
  }
  // The shared view's pictures, which never name who it was made for (PR2), with no buttons: each
  // a copy of the page, so a forget of it takes them back from this chat (FGT14).
  const shown = await sendPage({
    stack,
    ctl: ctl(context.abortSignal),
    plane,
    page: { ...stored.data, madeFor: undefined },
    copiesOf: id,
    conversationId: turn.conversationId,
    conversation: turn.conversation,
    market: turn.market,
    subjectHash: turn.subjectHash,
    turnKey: turn.turnKey,
    key: `${turn.turnKey}:share:${context.callId}`,
  });
  return shown.sent
    ? {
        shared: true,
        note: "There is no link here that opens on someone's phone, so the page has gone to them as pictures to forward, without their name on them. Say so in a few words.",
      }
    : {
        shared: false,
        note: "The page could not be sent to pass on just now. Say so plainly.",
      };
}

/** Stop sharing's input: a title, their newest shared page with none, or every one with `all`. */
const stopSharingInput = pageTitleInput.extend({
  all: z.boolean().optional(),
});

/**
 * The shared pages a stop reaches (SAF9, G3 of the outside review): with `all`, every one; with no
 * title, their newest shared page only, as the title's own words say ("Left out, their newest
 * page"), where it took every one; with a title, the shared page of exactly that title, a near
 * title refused with the near ones named, as share_page refuses it (finding 247). `shared` is every
 * shared page of the chat, newest first, not the 20 newest pages (SAF50).
 */
function pagesToStop<TPage extends { readonly title: string }>(
  shared: readonly TPage[],
  input: z.infer<typeof stopSharingInput>
):
  | { readonly targets: readonly TPage[] }
  | { readonly near: readonly string[] } {
  if (input.all === true) return { targets: shared };
  if (input.title === undefined) return { targets: shared.slice(0, 1) };
  const named = pageTitledExactly(shared, input.title);
  return "found" in named ? { targets: [named.found] } : named;
}

export const stopSharingPage = defineTool({
  availableInSubagents: false,
  description:
    "Stop a share link when they ask: the page with that full title, else their newest shared page; all: true stops every one. Their own link keeps working.",
  inputSchema: stopSharingInput,
  // A title named in a page or a mail does not show who decided to stop it: the stopping preset
  // asks on a turn that read something unless their own words say stop, unshare, revoke or take
  // it back (SAF11, H3, SAF20, SAF51).
  approval: endingApproval<z.infer<typeof stopSharingInput>>(
    "stop_sharing_page",
    (input) => ({
      verb: "unshare",
      what: `sharing ${input.all === true ? "all your pages" : input.title === undefined ? "your newest shared page" : `"${input.title}"`}`,
    })
  ),
  async execute(input, context) {
    const who = await coordinatorOf(context);
    if (!who) return { stopped: false, note: notHere.note };
    const { turn } = who;
    const shared = await sharedPagesOf(db, turn.conversationId, new Date());
    const chosen = pagesToStop(shared, input);
    // A near title stops nothing: it is asked again with the shared pages it is near (SAF9).
    if ("near" in chosen && chosen.near.length > 0) {
      return {
        stopped: false,
        pages: chosen.near,
        note: `No shared page is called "${input.title ?? ""}". Ask again with its full title: ${chosen.near.map((title) => `"${title}"`).join(", ")}.`,
      };
    }
    const targets = "near" in chosen ? [] : chosen.targets;
    const stopped = (
      await Promise.all(
        targets.map((page) =>
          unshareMadePageById(db, {
            id: page.id,
            conversationId: turn.conversationId,
          })
        )
      )
    ).filter((row) => row !== undefined);
    for (const row of stopped) {
      auditLater({
        type: "page.unshared",
        actor: { kind: "user" },
        subject: turn.subjectHash,
        market: turn.market,
        channel: turn.channel,
        target: { kind: "page", id: row.id },
      });
    }
    const stillShared = shared.length - stopped.length;
    return stopped.length > 0
      ? {
          stopped: true,
          count: stopped.length,
          titles: targets.map((page) => page.title),
          stillShared,
          note: `Done: those share links no longer open. Their own link still works. Say so in a few words, naming the page${stillShared > 0 ? `, and that ${String(stillShared)} other shared ${stillShared === 1 ? "page is" : "pages are"} still shared` : ""}.`,
        }
      : {
          stopped: false,
          pages: (await livePagesOf(db, turn.conversationId, new Date())).map(
            (page) => page.title
          ),
          note: "No share link was out for that. Say so in a few words.",
        };
  },
});

const tools = {
  make_page: makePage,
  share_page: sharePage,
  stop_sharing_page: stopSharingPage,
};

export default defineDynamic((context) =>
  turnAttributes(context.session.auth)
    ? resolveModeTools(context, { interactive: tools })
    : null
);
