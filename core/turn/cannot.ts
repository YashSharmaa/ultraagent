/**
 * A reply written with its tools off that says it cannot make, send or do something (PSC3). On the
 * reply route the model is given no tools, so it can believe the product cannot do what it does:
 * "I can't send a GIF directly" went to a founder who asked for one, from a turn triage read as
 * chat (2026-11-17). The route model holds a tools-off reply until it is whole, so one that says
 * this goes the way the work sentinel does, once, to a run with tools on (`core/ports/llm-route`).
 *
 * This reads our own model's words and never a person's, and it only ever costs one tools-route
 * call: a reply caught here wrongly is written again with tools, and one missed goes out as it
 * would have. So it is a pattern, in English, Hinglish and a little Hindi, and it needs an action
 * the product does beside the inability: "I can't imagine how hard that is" and "I can't wait to
 * hear" are kindness, not a claim about what it can do, and stay as they are, as does "I can't make
 * this better".
 */

/** What the product does, as a reply would say it cannot: make, send, set, pass on, look up. */
const actions =
  "send|share|make(?!\\s+(?:it|this|that|things|any\\s+of\\s+(?:it|this))\\s+(?:any\\s+)?(?:better|easier|worse|right|okay|ok|go\\s+away|hurt\\s+less|less))|create|generate|draw|design|produce|attach|record|film|play|post|set(?:\\s+up)?|schedule|book|order|remind|email|e-mail|text|message|ping|forward|pass(?:\\s+(?:it|that|this))?\\s+on|deliver|reply\\s+(?:with|as|in)|respond\\s+(?:with|as|in)|turn\\s+(?:it|this|that)\\s+into|look\\s+(?:it|that|this)\\s+up|look\\s+up|search|browse|access|open|save|keep|note\\s+down|add|upload|download|edit|animate|do\\s+(?:that|this|it|gifs?|images?|pictures?|videos?|voice)";

/** Someone other than us, so "you can't send" or "they cannot book" is not our claim. */
const notUs = "(?<!\\b(?:you|u|they|we|he|she|it|who|that)\\s)";

const cannotClaims: readonly RegExp[] = [
  // "I can't send a GIF directly", "can't actually make images", "cannot set that up from here".
  new RegExp(
    `${notUs}\\b(?:can(?:'|’)?t|cannot|can not|could(?:n(?:'|’)?t| not))\\s+(?:(?:actually|really|directly|currently|personally|just)\\s+)?(?:${actions})\\b`,
    "iu"
  ),
  // "I'm not able to send", "I am unable to create", "I won't be able to set".
  new RegExp(
    `\\bi(?:'|’)?m\\s+(?:not\\s+able|unable)\\s+to\\s+(?:(?:actually|really|directly)\\s+)?(?:${actions})\\b|\\bi\\s+am\\s+(?:not\\s+able|unable)\\s+to\\s+(?:(?:actually|really|directly)\\s+)?(?:${actions})\\b|\\bi\\s+won(?:'|’)?t\\s+be\\s+able\\s+to\\s+(?:${actions})\\b`,
    "iu"
  ),
  // "I don't have the ability to send", "I have no way to make", "there's no way for me to send".
  new RegExp(
    `\\bi\\s+(?:don(?:'|’)?t|do\\s+not)\\s+have\\s+(?:the\\s+)?(?:ability|a\\s+way|any\\s+way|access|the\\s+tools?|tools?)\\s+to\\s+(?:${actions})\\b|\\b(?:i\\s+have\\s+)?no\\s+way\\s+(?:for\\s+me\\s+)?to\\s+(?:${actions})\\b`,
    "iu"
  ),
  // "that isn't something I can do", "beyond what I can do here".
  /\b(?:not|isn(?:'|’)?t|aren(?:'|’)?t)\s+something\s+i\s+can\s+(?:do|send|make|create|set)\b/iu,
  // "I don't do GIFs", "GIFs are beyond me" (the verifier's probe, PSV5): a made thing named.
  /\bi\s+(?:don(?:'|’)?t|do\s+not)\s+(?:do|send|make|create)\s+(?:gifs?|images?|pictures?|photos?|videos?|stickers?|voice\s+notes?|audio)\b/iu,
  /\b(?:gifs?|images?|pictures?|photos?|videos?|stickers?|voice\s+notes?)\s+(?:are|is)\s+(?:beyond|outside)\s+(?:me|what\s+i\s+can\s+do)\b/iu,
  /\b(?:beyond|outside)\s+what\s+i\s+can\s+(?:do|send|make)\b/iu,
  // "I can only reply in text", "I'm text-only here".
  /\bi\s+can\s+only\s+(?:reply|respond|answer|send|chat|talk|write|do)\s+(?:\w+\s+)?(?:in|with|by)\s+(?:text|words|writing)\b/iu,
  /\btext[-\s]only\b/iu,
  // Hinglish: "main gif nahi bhej sakta", "bana nahi paungi".
  /\b(?:nahi|nahin|nhi|nai)\s+(?:\w+\s+)?(?:kar|bhej|bana|banaa|set\s+kar|record\s+kar|daal|dal)\s*(?:sakta|sakti|sakte|paunga|paungi|paaunga|paaungi|paoonga)\b/iu,
  /\b(?:kar|bhej|bana|banaa|daal|dal)\s+(?:nahi|nahin|nhi|nai)\s+(?:sakta|sakti|sakte|paunga|paungi|paaunga|paaungi|paoonga)\b/iu,
  // Hindi: "मैं GIF नहीं भेज सकता", "भेज नहीं सकती".
  /नहीं\s*(?:कर|भेज|बना|सेट\s*कर)\s*(?:सकता|सकती|सकते|पाऊँगा|पाऊंगा|पाऊँगी|पाऊंगी)/u,
  /(?:कर|भेज|बना)\s*नहीं\s*(?:सकता|सकती|सकते|पाऊँगा|पाऊंगा|पाऊँगी|पाऊंगी)/u,
];

export function claimsItCannot(reply: string) {
  return cannotClaims.some((pattern) => pattern.test(reply));
}
