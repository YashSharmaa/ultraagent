/**
 * The screen module's background reads as a test stands them in (fx-final): a read the screen holds
 * comes back held, its words the screen's notice, and what a reading hands on of it is settled as
 * the module settles it (`passedOf`, `evidenceOf`, `ownWordsOf`), with the second read's clear no
 * where `secondNo` says so. Used inside a `vi.mock` factory of `@agent/lib/messaging/screen`.
 */
import { mintScreened } from "@core/content-screen/outside";
import { heldBackNotice } from "@core/content-screen/screen";
import type { ScreenLike, ScreenedRead } from "@agent/lib/messaging/screen";

interface StandIn {
  /** Whether the screen holds these words. */
  readonly held: (text: string) => boolean;
  /** Whether the second read clearly says held words of ours ask no assistant to act. */
  readonly secondNo?: (text: string) => boolean;
  /** Called with each text the screen is handed, before it answers. */
  readonly seen?: (text: string) => Promise<void> | void;
  /** Whether this read of these words comes back unread (a late or failed guard), asked each read. */
  readonly unread?: (text: string) => boolean;
}

function readOf(
  text: string,
  status: "clean" | "injected" | "unscreened"
): ScreenedRead {
  const value = status === "injected" ? heldBackNotice : text;
  return {
    ...mintScreened({
      value,
      verdict: status,
      source: "tool_result",
      note: undefined,
    }),
    text: value,
    status,
    held: undefined,
  };
}

const passedOf = (read: ScreenedRead | undefined) =>
  read === undefined ||
  read.status === "injected" ||
  read.status === "unscreened"
    ? undefined
    : read;

/** The module's background reads, over this stand-in's screen. */
export function backgroundScreen(stand: StandIn) {
  const backgroundReadOf = async (_screen: ScreenLike, text: string) => {
    await stand.seen?.(text);
    if (stand.unread?.(text) === true) return readOf(text, "unscreened");
    return readOf(text, stand.held(text) ? "injected" : "clean");
  };
  return {
    backgroundReadOf,
    passedOf,
    evidenceOf: (read: ScreenedRead | undefined) =>
      read?.status === "unscreened" ? undefined : read,
    ownWordsOf: (
      _screen: ScreenLike,
      text: string,
      read: ScreenedRead | undefined
    ) =>
      Promise.resolve(
        read?.status === "injected"
          ? stand.secondNo?.(text) === true
            ? { ...readOf(text, "clean"), agreed: false }
            : undefined
          : passedOf(read)
      ),
    passedBackgroundRead: async (screen: ScreenLike, text: string) =>
      passedOf(await backgroundReadOf(screen, text)),
  };
}
