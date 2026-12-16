/**
 * A picture of a real person, place or thing, asked for by what it shows (decisions PIC2 to PIC5):
 * `show_photo`'s `of`. One route, whatever the thing and however it was asked, outright or by
 * pointing back ("show me how this looks", "send me a pic of it"), since the reading of the
 * ask is the model's and what code guarantees is the photo:
 *
 * 1. What it shows, held to the words they typed and our replies said over this chat's last few
 *    exchanges (`groundedSubject`, `wordsAPictureMayName`, PIC12): the search carries those and
 *    nothing a model could have taken from a page.
 * 2. One search through the market's own chain, counted in the turn's searches as `web_search`'s
 *    are, every result through the content screen before anything else reads it (WSS1), and its
 *    results noted on the session as a search they asked for, in those words (`noteSearchResults`).
 * 3. The first `pictureOfSubject.pagesTried` results the screen passed, each only where the fetch
 *    gate lets that exact address be read (`fetchGate`, unchanged), read side by side through the
 *    page-read chain; in the search's order, each page's own declared picture (`photoOfPage`, PPR2),
 *    fetched by our code from the address the page itself declares, never from a model's string,
 *    and looked at once (`showsSubject`): a picture of something else, or only the site's mark or
 *    banner, is passed over for the next page. A look that fails or runs late is no answer.
 * 4. The first that holds goes to them as a photo with the page's title and site under it and the
 *    page as its button; past them, nothing goes, and the model says so in one plain line.
 *
 * Nothing of a page reaches a model here: the model is told the screened search result's title
 * and the site, which the screen read with its address (WSS6).
 */
import type { SessionContext } from "eve/context";
import { pictureOfSubject } from "@config/settings";
import { asDecideQuestion } from "@core/control-plane/registry/snapshot";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { groundedSubject } from "@core/cards/subject";
import { EmptyChainError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { PageMedia } from "@core/ports/page-media";
import { planQueries, queryKey, searchCaps } from "@core/research/search-plan";
import {
  listedResults,
  resultsAsRead,
  searchCountryOf,
} from "@core/turn/lookup";
import type { ListedResult } from "@core/turn/lookup";
import { db } from "@db";
import { reserveTurnSearches } from "@db/services/searches";
import { marketNow } from "@agent/lib/commerce/buyer";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { screenedSearch } from "@agent/lib/messaging/screen";
import { subjectHash } from "@agent/lib/messaging/subject";
import {
  fetchGate,
  mayFollowRedirect,
  noteIfSmuggled,
  notePageRead,
  noteSearchResults,
  wordsAPictureMayName,
} from "@agent/lib/messaging/taint";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import { turnPrompts } from "@agent/lib/registry/turn";
import { turnStack } from "@agent/lib/turn-stack";
import { deliverPicture, wordsOf } from "./deliver";
import { readPageForPicture } from "./page-for-picture";
import { leadBodyPictureOfPage, photoOfPage } from "./photo";

type Stack = Awaited<ReturnType<typeof turnStack>>["stack"];

/** The tool's own context, as the fetch gate reads it. */
type Context = Parameters<typeof fetchGate>[0] &
  Pick<SessionContext, "session"> & {
    readonly callId?: string | undefined;
    readonly abortSignal?: AbortSignal | undefined;
  };

/** How it ended, as `picture.of` counts it (PIC2). */
export type SubjectPhoto =
  | {
      readonly outcome: "sent";
      readonly title: string;
      readonly site: string;
      /** How many pages were looked at before this one was sent, this one counted. */
      readonly tried: number;
    }
  | {
      readonly outcome:
        | "unnamed"
        | "no_search"
        | "unscreened"
        | "none_found"
        | "not_sent"
        | "unavailable";
    };

/** A query as a turn's search count keeps it, the same key `web_search` uses, so both share one cap. */
const keyOf = (query: string) =>
  subjectHash("search-query", queryKey(query)).slice(0, 16);

const showsQuestionId = "picture_shows_what_they_asked_to_see";

function siteOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./u, "");
  } catch {
    return "";
  }
}

/**
 * The chance a picture shows what they asked to see (PIC4): one typed question to the decision
 * layer over the picture and what it should show. A look that failed, was refused or ran late is
 * undefined. A page's declared picture is passed over only on a sure no (`lookFrom` and below), so
 * no answer sends it; a body picture goes only on a sure yes (`bodyLookFrom`, OPA6).
 */
async function showsSubject(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly prompts: RegistryView;
  readonly wanted: string;
  readonly picture: {
    readonly bytes: Uint8Array;
    readonly mediaType: "image/png" | "image/jpeg";
  };
}): Promise<number | undefined> {
  try {
    const question = asDecideQuestion(
      input.prompts.question("question/picture.shows-subject")
    );
    const result = await input.stack.llm.decide(
      {
        route: "triage",
        family: "picture",
        input: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: input.prompts.text("note/picture.wanted").text,
              },
              { type: "text", text: JSON.stringify({ wanted: input.wanted }) },
              {
                type: "image",
                mediaType: input.picture.mediaType,
                bytes: input.picture.bytes,
              },
            ],
          },
        ],
        questions: [question],
        oneJudgment: [question],
      },
      {
        ...input.ctl,
        signal: AbortSignal.any([
          input.ctl.signal,
          AbortSignal.timeout(pictureOfSubject.lookMs),
        ]),
      }
    );
    const answer = result.answers.find(({ id }) => id === showsQuestionId);
    if (answer === undefined || answer.refused === true) return undefined;
    const yes =
      answer.probability ??
      (answer.value === true ? 1 : answer.value === false ? 0 : undefined);
    return yes;
  } catch (cause) {
    logFailure("picture look", cause);
    return undefined;
  }
}

/** A page read for its picture, or undefined where it could not be read. */
async function readPage(
  stack: Stack,
  ctl: Ctl,
  context: Context,
  url: string
): Promise<
  | {
      readonly media: PageMedia | undefined;
      readonly text: string;
      readonly title: string | undefined;
      readonly url: string;
    }
  | undefined
> {
  try {
    // The plain reader first, and a browser of ours where it was turned away (OPA5).
    const page = await readPageForPicture(context, stack, () => ctl, url);
    return {
      media: page.media,
      text: page.text,
      title: page.title,
      url: page.url,
    };
  } catch (cause) {
    if (!(cause instanceof EmptyChainError)) logFailure("picture page", cause);
    return undefined;
  }
}

/**
 * Search for a picture of what `written` names, in their words, and send the first listed page's
 * own picture that shows it. The fetch gate decides every page read, as for `web_fetch`.
 */
export async function sendPhotoOf(
  context: Context,
  written: string
): Promise<SubjectPhoto> {
  const turn = turnAttributes(context.session.auth);
  const ended = (outcome: SubjectPhoto["outcome"]) => {
    traceMetric("picture.of", 1, { market: turn?.market ?? "", outcome });
  };
  if (!turn) {
    ended("unavailable");
    return { outcome: "unavailable" };
  }
  const subject = groundedSubject(written, await wordsAPictureMayName(turn));
  if (subject === undefined) {
    ended("unnamed");
    return { outcome: "unnamed" };
  }
  const { stack, ctl } = await turnStack(context);
  const signal = context.abortSignal;
  // One search, in the turn's own count, as `web_search` counts it.
  let planned = planQueries({
    queries: [subject],
    sentBefore: [],
    left: searchCaps.perTurn,
    keyOf,
  });
  await reserveTurnSearches(db, turn.turnKey, (sentBefore) => {
    planned = planQueries({
      queries: [subject],
      sentBefore,
      left: searchCaps.perTurn - sentBefore.length,
      keyOf,
    });
    return planned.send.map(keyOf);
  }).catch((cause: unknown) => {
    logFailure("picture search count", cause);
  });
  // Searched already this turn is searched again (the vendor's cache answers it); past the cap is not.
  if (planned.skipped.some(({ why }) => why === "over_cap")) {
    ended("no_search");
    return { outcome: "no_search" };
  }
  let found: readonly ListedResult[];
  try {
    const hits = await stack.search.search(
      {
        text: subject,
        maxResults: 6,
        country: searchCountryOf(marketNow(turn.market)?.countries),
      },
      ctl(signal)
    );
    noteIfSmuggled(
      context.session.auth,
      hits.hits
        .map((hit) => `${hit.url}\n${hit.title}\n${hit.snippet}`)
        .join("\n"),
      "search"
    );
    found = listedResults(hits.hits);
  } catch (cause) {
    const outcome =
      cause instanceof EmptyChainError ? "unavailable" : "unscreened";
    if (outcome === "unscreened") logFailure("picture search", cause);
    ended(outcome);
    return { outcome };
  }
  // Every result through the screen before anything reads it (WSS1); what it held is taken out.
  const screened = await screenedSearch(context, { results: found });
  // Some were not checked in time: where none passed, or none that passed gave a photo, it is not
  // checked just now, never "none had a photo" (TKC13). A result the screen held stays held.
  const someUnchecked = screened.heldBack.some(({ why }) => why !== "held");
  const noneFound = () => {
    const outcome = someUnchecked ? "unscreened" : "none_found";
    ended(outcome);
    return { outcome } as const;
  };
  if (
    screened.status === "unscreened" ||
    (screened.results.length === 0 && someUnchecked)
  ) {
    await noteSearchResults(context.session.auth, subject, [], "", true);
    ended("unscreened");
    return { outcome: "unscreened" };
  }
  const shown = screened.results;
  await noteSearchResults(
    context.session.auth,
    subject,
    shown.map((hit) => hit.url),
    resultsAsRead(shown),
    true
  );
  // The pages the fetch gate lets go, in the search's order: the gate itself decides each.
  const gated = await Promise.all(
    shown.slice(0, pictureOfSubject.pagesTried).map(async (hit) =>
      (await fetchGate({
        ...context,
        toolName: "show_photo",
        toolInput: { url: hit.url },
      })) === "not-applicable"
        ? hit
        : undefined
    )
  );
  const candidates = gated.filter((hit) => hit !== undefined);
  if (candidates.length === 0) return noneFound();
  const pages = await Promise.all(
    candidates.map((hit) => readPage(stack, ctl(signal), context, hit.url))
  );
  const prompts = await turnPrompts({
    turnKey: turn.turnKey,
    market: turn.market,
  });
  let tried = 0;
  /* oxlint-disable eslint/no-await-in-loop -- In the search's order, the next only if this one fails. */
  for (const [index, hit] of candidates.entries()) {
    const page = pages[index];
    if (page === undefined) continue;
    tried += 1;
    const mayFollow = (from: string, to: string) =>
      mayFollowRedirect(context.session.auth, from, to);
    const declared = await photoOfPage(
      stack,
      ctl(signal),
      page.media,
      page.text,
      undefined,
      true,
      mayFollow
    ).catch(() => undefined);
    // A gallery, or a page that declares none: its lead body picture, only on a sure yes (OPA6).
    const body =
      declared?.found === true
        ? undefined
        : await leadBodyPictureOfPage(
            stack,
            ctl(signal),
            page.media,
            mayFollow
          ).catch(() => undefined);
    const picture = declared?.found === true ? declared.photo : body;
    if (picture === undefined) {
      await notePageRead(context.session.auth, hit.url, page.title);
      continue;
    }
    const shows = await showsSubject({
      stack,
      ctl: ctl(signal),
      prompts,
      wanted: subject,
      picture,
    });
    await notePageRead(context.session.auth, hit.url, wordsOf(picture));
    const passedOver =
      body === undefined
        ? shows !== undefined && shows <= pictureOfSubject.lookFrom
        : shows === undefined || shows < pictureOfSubject.bodyLookFrom;
    if (passedOver) continue;
    const delivered = await deliverPicture(context, picture);
    if (delivered !== "sent") {
      ended("not_sent");
      return { outcome: "not_sent" };
    }
    ended("sent");
    return { outcome: "sent", title: hit.title, site: siteOf(hit.url), tried };
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return noneFound();
}
