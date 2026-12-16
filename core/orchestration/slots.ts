/**
 * A template's slot left with no value, in words a worker or a composer wrote (decision OWN45, the
 * cofounder's test of 2026-11-30, where "Saw you lead client delivery at [agency]" reached him): a
 * name in square brackets that is no link's label, in curly brackets, single or double, or in
 * angle brackets, or a run of underscores left to be filled in. None ever reaches a person: the
 * sentence that holds one is dropped whole, since code cannot know the value, and the worker is
 * told to write the value it read or to say it in plain words. A link written as markup
 * ("[label](address)") and a source's number ("[1]") are no slot. Read by its form alone, never by
 * a list of words. Pure.
 */

/** Each form a slot is left in. A bracket holds a letter, so "[1]" and "[2024]" are none. */
const slotForms: readonly RegExp[] = [
  /\[(?=[^[\]\n]{0,59}\p{L})[^[\]\n]{1,60}\](?!\()/u,
  /\{\{[^{}\n]{1,60}\}\}/u,
  /\{\p{L}[^{}\n]{0,59}\}/u,
  /<\p{L}[^<>\n]{0,59}>/u,
  /_{3,}/u,
];

/** Whether these words hold a slot nobody filled. */
export function holdsOpenSlot(text: string) {
  return slotForms.some((form) => form.test(text));
}

/** These words with each sentence that holds a slot dropped whole; empty where none is left. */
export function withoutOpenSlots(text: string) {
  if (!holdsOpenSlot(text)) return text;
  return text
    .split(/(?<=[.!?])\s+|\n+/u)
    .filter((sentence) => sentence.trim() !== "" && !holdsOpenSlot(sentence))
    .join(" ")
    .trim();
}
