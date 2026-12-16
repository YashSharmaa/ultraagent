/**
 * An API key pasted into chat (8G, test 7). A key is typed only
 * on our own page (P4's `key` kind): one that turns up in a message is deleted before it is stored
 * or read, as a card is, and the person is told where it goes. A key here is one run of 32 to 200
 * characters of the kinds keys are made of, mixing letters and digits, that is not part of an
 * address, and either stands alone or sits beside a word that names a key. A long code people
 * send in passing (a tracking number, a booking reference) is shorter, or has no such word. Pure.
 */
import type { ControlPlane } from "../control-plane/types";
import type { InboundTextVerdict } from "./card-guard";

const deletedKeyMessage = "[Message deleted: it held an API key.]";

const runSource = String.raw`[A-Za-z0-9_\-+/=.:]{32,200}`;
const keyWord =
  /\b(?:api[\s_-]?key|key|token|secret|bearer|credential|password|affinity|attio|hubspot|linkedin|salesforce)\b/iu;

function looksLikeKey(token: string) {
  if (/:\/\/|^www\./iu.test(token)) return false;
  if (!/[A-Za-z]/u.test(token) || !/\d/u.test(token)) return false;
  // A key's characters are spread out; a word, a path or a repeated character is not.
  return new Set(token).size >= 12 && !/^[a-z]+(?:[-_.][a-z]+)*$/u.test(token);
}

/** Whether a message holds a key, standing alone or beside a word that names one. */
export function holdsKey(text: string) {
  const flat = text.normalize("NFKC");
  const found = [...flat.matchAll(new RegExp(runSource, "gu"))]
    .map((match) => ({ token: match[0], at: match.index }))
    .filter(({ token, at }) => {
      // Part of an address, such as a link's path: not a key typed for us.
      const before = flat.slice(Math.max(0, at - 8), at);
      return looksLikeKey(token) && !/(?:https?:\/\/\S*|\/)$/iu.test(before);
    });
  if (found.length === 0) return false;
  const rest = found
    .reduce((left, { token }) => left.replace(token, " "), flat)
    .replaceAll(/[\s"'`“”‘’:=]+/gu, "");
  return rest === "" || keyWord.test(flat);
}

export function guardKeyText(
  text: string,
  plane: Pick<ControlPlane, "copy" | "product">
): InboundTextVerdict {
  if (!holdsKey(text)) return { outcome: "pass", text };
  return {
    outcome: "refuse",
    storedBody: deletedKeyMessage,
    reply: plane.copy.connect.keyInChat.replaceAll(
      "{{name}}",
      plane.product.name
    ),
    findings: [],
  };
}
