/**
 * Which of this wave's ways in a burst is (decisions AC5 and AC7): a forward and nothing else, a
 * photo and nothing else, or voice notes and nothing else. Each goes to its own module, which either
 * answers it with a card in code or leaves it to a model as before.
 */
import { forwardedMarker } from "@core/safety/untrusted";
import { isForwardedBody } from "@core/turn/inbound-body";
import { answerTicketForward } from "../trips/forward";
import { answerTripReceipt } from "../trips/receipts";
import { answerWithActionCard, onlyANod } from "./action-cards";
import type { CardBurst } from "./action-cards";
import { answerWithChecklist } from "./voice-checklist";
import { answerForMoneyDesk } from "../money/inbound";

interface BurstRow {
  readonly body: string;
  readonly attachments?: readonly { readonly kind: string }[] | null;
}

export async function answerAnythingIn(
  input: Omit<CardBurst, "forwarded" | "photo" | "shared"> & {
    readonly ordered: readonly BurstRow[];
    readonly media:
      | {
          readonly heard: string;
          readonly photo?:
            | { readonly bytes: Uint8Array; readonly mediaType: string }
            | undefined;
          readonly tags: Readonly<Record<string, string>>;
        }
      | undefined;
  }
): Promise<"answered" | "not_mine"> {
  const { ordered, media, ...burst } = input;
  const attachments = ordered.flatMap((row) => row.attachments ?? []);
  // A forward and nothing else: its words, with the mark that says whose they are taken off.
  if (
    media === undefined &&
    attachments.length === 0 &&
    ordered.length > 0 &&
    ordered.every((row) => isForwardedBody(row.body))
  ) {
    const forwarded = ordered
      .map((row) => row.body.slice(forwardedMarker.length).trim())
      .filter((words) => words !== "")
      .join("\n");
    // A ticket becomes a trip with its itinerary pinned (9C, TR2); anything else is a card.
    if (
      onlyANod(burst.ownWords) &&
      (await answerTicketForward({ ...burst, forwarded })) === "answered"
    ) {
      return "answered";
    }
    // A bank alert, bill or price notice, with their money desk on, goes on their card (9B, MO2).
    if ((await answerForMoneyDesk({ ...burst, forwarded })) === "answered") {
      return "answered";
    }
    return answerWithActionCard({ ...burst, forwarded });
  }
  // A link of theirs and nothing else, as a share sheet sends one (bet 30, S-32). A video link
  // was read already, and comes with what it read.
  const shared = /^https?:\/\/\S+$/u.exec(burst.ownWords.trim())?.[0];
  if (
    media === undefined &&
    attachments.length === 0 &&
    ordered.length === 1 &&
    shared !== undefined
  ) {
    return answerWithActionCard({ ...burst, ownWords: "", shared });
  }
  // A photo and nothing else, theirs or forwarded.
  if (
    media?.photo !== undefined &&
    attachments.length === 1 &&
    attachments[0]?.kind === "image"
  ) {
    // A receipt while a trip is under way is the trip's (9C, TR8); any other photo is a card.
    if (
      onlyANod(burst.ownWords) &&
      (await answerTripReceipt({ ...burst, photo: media.photo })) === "answered"
    ) {
      return "answered";
    }
    if (
      (await answerForMoneyDesk({ ...burst, photo: media.photo })) ===
      "answered"
    ) {
      return "answered";
    }
    return answerWithActionCard({ ...burst, photo: media.photo });
  }
  // Voice notes and nothing else, heard.
  if (
    media !== undefined &&
    media.heard.trim() !== "" &&
    attachments.length > 0 &&
    attachments.every(({ kind }) => kind === "voice" || kind === "audio")
  ) {
    return answerWithChecklist({
      ...burst,
      heard: media.heard,
      unsure: (media.tags.media_problems ?? "")
        .split(",")
        .includes("transcript_unsure"),
    });
  }
  return "not_mine";
}
