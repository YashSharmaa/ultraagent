/**
 * Browsing a person can see (decision VS1): at each milestone of a job, the search results, the
 * product or fare page, the cart or checkout, and the last step before payment, a picture of the
 * page goes to them by itself, captioned in our words with the site and what the page is
 * (`core/browser/milestone.ts`), its link whole as a button under it (SXS2-P3-3, C3). It does not
 * wait on the model asking for one, and the model writes none of it. One picture for each of
 * those a job, through the same allowance and gap as every line and picture (`lib/proof.ts`), so
 * a busy job is never a stream of pictures.
 *
 * The picture is taken at once, while the page is the one just read, phone-shaped at the page's
 * own layout (decision SW5), and masked by the browser as every capture is: secrets, what the
 * vault filled, every field of a personal kind that holds a value, and the person's details where
 * the page shows them as text (SW6), so the search box and a hotel's name stay readable and a
 * typed detail never shows. It is drawn again as a phone-sized JPEG, and sent in the background.
 * Where the job's screen shows in the chat (SW4), the picture is a frame of it instead, and is not
 * sent again by itself; every other step on a page asks the screen for a frame too.
 */
import { milestoneCaption, milestoneLinks } from "@core/browser/milestone";
import type { PageMilestone } from "@core/browser/milestone";
import { cardLimits } from "@core/cards/limits";
import type { BrowserPort } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import type { MediaPort } from "@core/ports/media";
import { pageMediaOf } from "@core/ports/page-media";
import type { SessionContext } from "eve/context";
import controlPlane from "@config/control-plane";
import { db } from "@db";
import { readTask } from "@db/services/tasks";
import { keepProof } from "@agent/lib/cards/album";
import { keepMadeFile } from "@agent/lib/documents/files";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { logFailure, traceMetric } from "@agent/lib/messaging/trace";
import type { turnStack } from "@agent/lib/turn-stack";
import { pictureGoesNow } from "./live-view";
import { sendPicture } from "./proof";
import { milestoneOfView } from "./reading";
import type { PageView } from "./reading";
import { noteScreen } from "./screen";
import { milestonesShownAnywhere, runOf, updateRun } from "./session";

type Stack = Awaited<ReturnType<typeof turnStack>>["stack"];

/**
 * What a milestone needs of the worker's browser and stack: a capture, drawing it again, and the
 * store it is kept in with the job (BR8).
 */
interface Browser {
  readonly port: Pick<BrowserPort, "capture" | "readMedia">;
  readonly stack: {
    readonly media: Pick<MediaPort, "normalizeImage">;
  } & Partial<Pick<Stack, "blob">>;
  readonly ctl: Ctl;
}

/**
 * The milestone's picture, kept with the job as well as sent, so one the job's end or a newer
 * picture overtook before it could go still goes with the result, before its words (decision
 * BR8). Marked sent once its own send is under way, so it never goes twice. Any failure keeps
 * nothing, and the picture still goes by itself as before.
 */
async function keepMilestone(
  context: Pick<SessionContext, "session">,
  browser: Browser,
  group: string,
  picture: { readonly bytes: Uint8Array; readonly mediaType: string },
  caption: string,
  /** Its page's link, kept as the button the result puts under it (SXS2-P3-3, C3, CD5). */
  links: ReturnType<typeof milestoneLinks>
) {
  const worker = taskWorkerIdentity(context.session.auth);
  const blob = browser.stack.blob;
  if (!worker || blob === undefined) return undefined;
  try {
    const task = await readTask(db, worker.taskId);
    if (!task) return undefined;
    const jpeg = picture.mediaType === "image/jpeg";
    const kept = await keepMadeFile({
      stack: { blob },
      ctl: browser.ctl,
      conversationId: task.conversationId,
      userId: task.userId,
      market: task.market,
      taskId: worker.rootId,
      kind: "image",
      file: {
        name: `milestone-${group}.${jpeg ? "jpg" : "png"}`,
        mediaType: jpeg ? "image/jpeg" : "image/png",
        bytes: picture.bytes,
        format: jpeg ? "jpg" : "png",
      },
      title: caption,
      page:
        links.length === 0
          ? undefined
          : {
              checkedAt: Date.now(),
              sources: links.map((link) => ({
                title: link.label,
                url: link.url,
              })),
            },
    });
    return kept?.row.id;
  } catch (cause) {
    logFailure("browser milestone kept", cause);
    return undefined;
  }
}

/** The capture as a phone-sized JPEG, or the PNG as it came when it cannot be drawn again. */
async function phoneSized(
  stack: Browser["stack"],
  ctl: Ctl,
  bytes: Uint8Array
) {
  try {
    const image = await stack.media.normalizeImage(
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
      ctl
    );
    return { bytes: image.bytes, mediaType: image.mediaType };
  } catch {
    return { bytes, mediaType: "image/png" as const };
  }
}

/**
 * The product's own name, as its page's markup states it (decision CT1), which reads better than
 * a shop's title with its search words. Nothing when the page says none or cannot be read.
 */
async function markupName(browser: Browser, sessionId: string) {
  try {
    const media = pageMediaOf(
      await browser.port.readMedia(sessionId, browser.ctl)
    );
    return media.kind === "page" ? undefined : media.name;
  } catch {
    return undefined;
  }
}

/**
 * Which milestone this reading is, if it is one this run has not shown yet. Marks it shown. Its
 * name is the view's (SCV-PV7): one the screen read, or none.
 */
async function claimMilestone(
  sessionId: string,
  view: PageView,
  browser: Browser
) {
  const seen = view.milestone;
  if (seen === undefined) return undefined;
  if (milestonesShownAnywhere().has(seen.group)) return undefined;
  // Marked before anything is awaited, so a reading right behind it cannot take it twice.
  updateRun(sessionId, (run) => ({
    ...run,
    milestones: [...(run.milestones ?? []), seen.group],
    milestonePages: [...(run.milestonePages ?? []), view.fingerprint],
  }));
  if (seen.group !== "item") return seen;
  const own = await markupName(browser, sessionId);
  return own === undefined ? seen : (milestoneOfView(view, own) ?? seen);
}

/**
 * A milestone this run claimed and did not show (no picture taken, or one held): taken back, so it
 * is never recorded as shown, and the next page of its kind may still show it.
 */
function unclaimMilestone(sessionId: string, group: string, page: string) {
  updateRun(sessionId, (run) => ({
    ...run,
    milestones: (run.milestones ?? []).filter((one) => one !== group),
    milestonePages: (run.milestonePages ?? []).filter((one) => one !== page),
  }));
}

/** Whether a picture of this very reading already went as a milestone. */
export function shownAsMilestone(sessionId: string, fingerprint: string) {
  return runOf(sessionId).milestonePages?.includes(fingerprint) === true;
}

/**
 * Show them where the browser is, if this page is a milestone. Never throws: a picture that
 * cannot be taken is no picture, and the job goes on.
 */
export async function showMilestone(
  context: Pick<SessionContext, "session">,
  sessionId: string,
  view: PageView,
  browser: Browser
): Promise<PageMilestone | undefined> {
  // Only a job has someone watching it; nothing is taken for a session that is not one.
  if (!taskWorkerIdentity(context.session.auth)) return undefined;
  try {
    const milestone = await claimMilestone(sessionId, view, browser);
    if (milestone === undefined) {
      // Not a milestone: the job's screen, where it shows, takes a frame of it (SW4).
      void noteScreen(context, sessionId, view);
      return undefined;
    }
    // A picture of where the browser is goes while the job works only in a booking flow, as code
    // holds it (PCM5): a choose question's results or hotel page is no milestone of theirs, and
    // its answer is one message. A cart is a step of a booking, so it is kept as proof below.
    if (
      milestone.group !== "cart" &&
      !(await pictureGoesNow(context, sessionId, view.stage?.stage))
    ) {
      // Held, and recorded as held, never as shown (PCM17): `capture_browser_image` told the worker
      // "A picture of this page already went to them" of a page whose picture was held, and the
      // group was spent, so a booking flow that followed could never show it.
      const counted =
        runOf(sessionId).milestonesHeld?.includes(view.fingerprint) === true;
      unclaimMilestone(sessionId, milestone.group, view.fingerprint);
      if (!counted) {
        updateRun(sessionId, (run) => ({
          ...run,
          milestonesHeld: [...(run.milestonesHeld ?? []), view.fingerprint],
        }));
        traceMetric("cards.sent", 1, {
          kind: "milestone",
          outcome: "held_working",
        });
      }
      return milestone;
    }
    // A cart or a checkout is proof: read for the part that matters as it is captured (CD3).
    const proof =
      milestone.group === "cart"
        ? await browser.port
            .readMedia(sessionId, browser.ctl)
            .catch(() => undefined)
        : undefined;
    const raw = await browser.port
      .capture(sessionId, { kind: "viewport", frame: "phone" }, browser.ctl)
      .catch((cause: unknown) => {
        // No picture was taken, so the next page of the same kind may still show it.
        unclaimMilestone(sessionId, milestone.group, view.fingerprint);
        throw cause;
      });
    const caption = milestoneCaption(
      milestone,
      runOf(sessionId).pressed.length > 0
    );
    // Its page's link as a button under the picture, never as its words (SXS2-P3-3), whole and
    // never cut (C3), and kept with the picture for the result (CD5).
    const links = milestoneLinks(milestone, controlPlane.copy.tasks.pickOpen);
    if (milestone.group === "cart") {
      // Kept, framed, for the result, where a job's carts go together as one album (CD3).
      void keepProof(context, {
        bytes: raw,
        site: milestone.site,
        stage: milestone.kind === "checkout" ? "checkout" : "cart",
        line: caption,
        focus: proof?.focus,
        icon: proof === undefined ? undefined : pageMediaOf(proof).icon,
      });
      void noteScreen(context, sessionId, view, {
        milestone,
        taken: { bytes: raw, mediaType: "image/png" },
      });
      return milestone;
    }
    void (async () => {
      const picture = await phoneSized(browser.stack, browser.ctl, raw);
      const kept = await keepMilestone(
        context,
        browser,
        milestone.group,
        picture,
        caption,
        links
      );
      // Where the job's screen shows, this picture is its next frame, and goes no other way.
      if (
        await noteScreen(context, sessionId, view, {
          milestone,
          taken: { ...picture, keptId: kept },
        })
      ) {
        return;
      }
      sendPicture(
        context.session.auth,
        { ...picture, caption, links: links.length === 0 ? undefined : links },
        // Keyed by the task, not the browser: a worker that starts again, with a fresh browser
        // and no memory of this one, cannot send the same milestone twice.
        `milestone:${milestone.group}`,
        milestone.kind,
        kept
      );
    })();
    return milestone;
  } catch (cause) {
    logFailure("browser milestone", cause);
    return undefined;
  }
}
