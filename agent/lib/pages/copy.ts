/**
 * A hosted page's own words, from the control plane's copy (wave 4, A), in the shape the renderer
 * takes. Shared by the tool that makes a page and the route that serves it.
 */
import { brandName } from "@core/brand/mark";
import type { ControlPlane } from "@core/control-plane/types";
import type { PageCopy } from "@core/pages/render";
import { fillName } from "@core/turn/entry";

export function pageCopyOf(plane: ControlPlane): PageCopy {
  const words = plane.copy.hostedPages;
  const named = (text: string) => fillName(plane, text);
  return {
    kinds: {
      research: words.kindResearch,
      comparison: words.kindComparison,
      plan: words.kindPlan,
      guide: words.kindGuide,
      report: words.kindReport,
    },
    checked: words.checked,
    madeFor: words.madeFor,
    contents: words.contents,
    sources: words.sources,
    pick: named(words.pick),
    myPick: words.myPick,
    photoFrom: words.photoFrom,
    visit: words.visit,
    ownerPrivate: named(words.ownerPrivate),
    share: words.share,
    shareAsk: named(words.shareAsk),
    shareAskContacts: words.shareAskContacts,
    makeLink: words.makeLink,
    cancel: words.cancel,
    send: words.send,
    copy: words.copy,
    stopSharing: words.stopSharing,
    shareActive: words.shareActive,
    copied: words.copied,
    failed: words.failed,
    stopped: words.stopped,
    sharedNote: named(words.sharedNote),
    copyLink: words.copyLink,
    // Our name on the page's link preview, from config alone (VS3). Its foot says it through
    // `madeBy`, which is `fileLabel`.
    siteName: brandName(plane),
    // A contact block's map and WhatsApp order, from config alone (HX186).
    contactLinks: plane.hostedPages.contactLinks,
  };
}
